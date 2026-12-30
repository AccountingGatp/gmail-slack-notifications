import { OAuth2Client } from 'google-auth-library';
import { simpleParser } from 'mailparser';
import { timingSafeEqual } from 'node:crypto';
import { normalize, senders, matchesSender, validSenders, forwardingStart, gmailQuery, shouldForward, FORWARDED_LABEL, formatSlack } from './core.js';

const required = ['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','GMAIL_REFRESH_TOKEN','GMAIL_EMAIL','ALLOWED_SENDERS','SLACK_WEBHOOK_URL','GMAIL_TOPIC','PUBSUB_SUBSCRIPTION','PUBSUB_SERVICE_ACCOUNT','PUBSUB_AUDIENCE','FORWARD_FROM','ADMIN_SECRET','CRON_SECRET'];
export const missing = () => required.filter(k => !process.env[k]);
const env = key => process.env[key];
function error(message, status = 500) { return Object.assign(new Error(message), { status }); }
export function checkConfig() {
  if (missing().length) throw error('Missing environment variables: ' + missing().join(', '), 503);
  if (env('ADMIN_SECRET').length < 32 || env('CRON_SECRET').length < 32) throw error('Admin and cron secrets must be at least 32 characters', 503);
  if (!validSenders(senders(env('ALLOWED_SENDERS')))) throw error('Configure valid comma-separated allowed sender addresses', 503);
  if (!Number.isFinite(forwardingStart(env('FORWARD_FROM')))) throw error('FORWARD_FROM must be an ISO timestamp with time zone', 503);
  const slack = new URL(env('SLACK_WEBHOOK_URL'));
  if (slack.protocol !== 'https:' || slack.hostname !== 'hooks.slack.com' || !slack.pathname.startsWith('/services/')) throw error('Invalid Slack webhook URL', 503);
}
export function tokenMatches(req, name) {
  const expected = env(name);
  const received = String(req.headers.authorization || '').replace(/^Bearer /, '');
  if (!expected || expected.length < 32) return false;
  const a = Buffer.from(expected), b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function reply(res, status, data) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(data);
}
export function fail(res, e) {
  // Never include remote response bodies, secrets or email content in logs or replies.
  const status = Number(e.status) || 500;
  const message = e.status ? e.message : 'Unexpected integration error; check configuration and provider availability.';
  console.error('Integration failed:', status, e.status ? e.message : 'unexpected');
  return reply(res, status, { error: message });
}
async function request(url, options, provider) {
  const result = await fetch(url, {...options, signal: AbortSignal.timeout(12000)});
  if (!result.ok) throw error(provider + ' returned HTTP ' + result.status, result.status === 404 ? 404 : result.status === 409 ? 409 : 503);
  return result;
}
async function gmailClient() {
  const oauth = new OAuth2Client(env('GOOGLE_CLIENT_ID'), env('GOOGLE_CLIENT_SECRET'));
  oauth.setCredentials({refresh_token:env('GMAIL_REFRESH_TOKEN')});
  let token;
  try { token = (await oauth.getAccessToken()).token; } catch { throw error('Gmail authorization failed; verify OAuth credentials and refresh token',503); }
  if (!token) throw error('Gmail access token unavailable',503);
  const call = async (path, params, body) => {
    const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/' + path);
    for (const [k,v] of Object.entries(params || {})) url.searchParams.set(k,v);
    return (await request(url, {
      method: body ? 'POST' : 'GET',
      headers: {authorization:'Bearer ' + token, 'content-type':'application/json'},
      ...(body ? {body:JSON.stringify(body)} : {})
    }, 'Gmail')).json();
  };
  const profile = await call('profile');
  if (normalize(profile.emailAddress) !== normalize(env('GMAIL_EMAIL'))) throw error('Authorized mailbox does not match GMAIL_EMAIL',503);
  return call;
}
async function findLabel(gmail) {
  const result=await gmail('labels');
  return (result.labels || []).find(label=>label.name===FORWARDED_LABEL && label.type==='user');
}
async function ensureLabel(gmail) {
  const existing=await findLabel(gmail);
  if(existing) return existing.id;
  try {
    const label=await gmail('labels',null,{name:FORWARDED_LABEL,labelListVisibility:'labelShow',messageListVisibility:'show'});
    return label.id;
  } catch(e) {
    if(e.status!==409) throw e;
    const label=await findLabel(gmail);
    if(!label) throw e;
    return label.id;
  }
}
export async function getStatus() {
  checkConfig();
  const gmail=await gmailClient();
  const label=await findLabel(gmail);
  return {connected:true,labelReady:!!label,forwardFrom:env('FORWARD_FROM')};
}
async function forward(gmail, id, labelId, cutoff) {
  let metadata;
  try { metadata = await gmail('messages/'+encodeURIComponent(id), {format:'metadata',metadataHeaders:'From'}); }
  catch (e) { if (e.status === 404) return false; throw e; }
  // Check current labels and full-precision receipt timestamp, not just search results.
  if (!shouldForward(metadata,cutoff,labelId)) return false;
  const fromHeader = metadata.payload?.headers?.find(h => normalize(h.name) === 'from')?.value || '';
  const parsedHeader = await simpleParser('From: ' + fromHeader.replace(/[\r\n]/g,' ') + '\r\n\r\n');
  if (!matchesSender(parsedHeader.from?.value || [], senders(env('ALLOWED_SENDERS')))) return false;
  let msg;
  try { msg = await gmail('messages/'+encodeURIComponent(id), {format:'raw'}); }
  catch (e) { if (e.status === 404) return false; throw e; }
  if (!shouldForward(msg,cutoff,labelId)) return false;
  const parsed = await simpleParser(Buffer.from(msg.raw,'base64url'));
  if (!matchesSender(parsed.from?.value || [], senders(env('ALLOWED_SENDERS')))) return false;
  const text = formatSlack({
    from:parsed.from?.text, subject:parsed.subject, date:parsed.date?.toISOString(),
    text:parsed.text, id, attachments:parsed.attachments
  });
  await request(env('SLACK_WEBHOOK_URL'), {
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({text, mrkdwn:false, unfurl_links:false, unfurl_media:false})
  },'Slack');
  // Mark only after Slack reports success. Failed messages stay eligible for retry.
  await gmail('messages/'+encodeURIComponent(id)+'/modify',null,{addLabelIds:[labelId]});
  return true;
}
async function sync(gmail, labelId) {
  const cutoff=forwardingStart(env('FORWARD_FROM'));
  const q=gmailQuery(senders(env('ALLOWED_SENDERS')),cutoff);
  let pageToken, count=0, ids=new Set();
  const deadline=Date.now()+40000;
  // Collect IDs before changing labels so mutation cannot shift the search pagination.
  do {
    if(Date.now()>deadline) throw error('Search time limit reached; retry',503);
    const page=await gmail('messages',{q,maxResults:'100',...(pageToken?{pageToken}:{})});
    for(const item of page.messages || []) if(item.id) ids.add(item.id);
    pageToken=page.nextPageToken;
  } while(pageToken && ids.size<1000);
  for(const id of ids) {
    if(Date.now()>deadline) throw error('Synchronization time limit reached; retry',503);
    if(await forward(gmail,id,labelId,cutoff)) count++;
  }
  if(pageToken) throw error('More messages remain in the backlog; retry',503);
  return {count,checked:ids.size,label:FORWARDED_LABEL,lastSync:new Date().toISOString()};
}
export async function run(action) {
  checkConfig();
  const gmail=await gmailClient();
  // Do not create the tracking label during an automatic push or cron before manual activation.
  const labelId=action==='start'?await ensureLabel(gmail):(await findLabel(gmail))?.id;
  if(!labelId) throw error('Tracking label not created; activate the watch from the dashboard first',503);
  let watch;
  if(action==='start'||action==='renew') {
    watch=await gmail('watch',null,{topicName:env('GMAIL_TOPIC')});
  }
  const result=await sync(gmail,labelId);
  return {...result,...(watch?{expiresAt:Number(watch.expiration),message:'Gmail watch registered or renewed; '+result.count+' message(s) forwarded.'}:{})};
}
export async function verifyPush(req) {
  const token=String(req.headers.authorization || '').match(/^Bearer (.+)$/i)?.[1];
  if (!token || !env('PUBSUB_AUDIENCE') || !env('PUBSUB_SERVICE_ACCOUNT')) return false;
  try {
    const ticket=await new OAuth2Client().verifyIdToken({idToken:token,audience:env('PUBSUB_AUDIENCE')});
    const payload=ticket.getPayload();
    return payload?.email_verified===true && normalize(payload.email)===normalize(env('PUBSUB_SERVICE_ACCOUNT'));
  } catch { return false; }
}
export function pushData(body) {
  try {
    const value=typeof body==='string'?JSON.parse(body):body;
    if(value?.subscription !== env('PUBSUB_SUBSCRIPTION')) return null;
    const data=JSON.parse(Buffer.from(value.message.data,'base64').toString('utf8'));
    if(typeof data.historyId!=='string'||normalize(data.emailAddress)!==normalize(env('GMAIL_EMAIL'))) return null;
    return data;
  } catch { return null; }
}

import { OAuth2Client } from 'google-auth-library';
import { simpleParser } from 'mailparser';
import { timingSafeEqual } from 'node:crypto';
import { normalize, matchesSender, forwardingStart, gmailQuery, shouldForward, FORWARDED_LABEL, validChannelId, formatSlack } from './core.js';
import {loadSenders,persistSenders,parseSenderInput} from './sender-config.js';

const required = ['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','GMAIL_REFRESH_TOKEN','GMAIL_EMAIL','SLACK_BOT_TOKEN','GMAIL_TOPIC','PUBSUB_SUBSCRIPTION','PUBSUB_SERVICE_ACCOUNT','PUBSUB_AUDIENCE','FORWARD_FROM','CRON_SECRET'];
export const missing = () => required.filter(k => !process.env[k]);
const env = key => process.env[key];
function error(message, status = 500) { return Object.assign(new Error(message), { status }); }
export function checkConfig() {
  if (missing().length) throw error('Missing environment variables: ' + missing().join(', '), 503);
  if (env('CRON_SECRET').length < 32) throw error('CRON_SECRET must be at least 32 characters', 503);
  if (!Number.isFinite(forwardingStart(env('FORWARD_FROM')))) throw error('FORWARD_FROM must be an ISO timestamp with time zone', 503);
  if (!env('SLACK_BOT_TOKEN').startsWith('xoxb-')) throw error('SLACK_BOT_TOKEN must be a Slack bot token', 503);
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
  const call = async (path, params, body, method) => {
    const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/' + path);
    for (const [k,v] of Object.entries(params || {})) url.searchParams.set(k,v);
    const response=await request(url, {
      method: method || (body ? 'POST' : 'GET'),
      headers: {authorization:'Bearer ' + token, 'content-type':'application/json'},
      ...(body ? {body:JSON.stringify(body)} : {})
    }, 'Gmail');
    return response.status===204||method==='DELETE'?null:response.json();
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
const destinationPrefix='SLACK_DESTINATION_';
async function destination(gmail) {
  const result=await gmail('labels');
  const matches=(result.labels||[]).filter(l=>l.type==='user' && l.name.startsWith(destinationPrefix));
  if(matches.length>1) throw error('Multiple Slack destination labels found in Gmail; keep only the intended destination label',503);
  const label=matches[0];
  if(!label) return null;
  const channel=label.name.slice(destinationPrefix.length);
  if(!validChannelId(channel)) throw error('Invalid stored Slack channel ID',503);
  return {...label,channel};
}
async function slackCall(method, body) {
  const response=await request('https://slack.com/api/'+method,{
    method:'POST',headers:{authorization:'Bearer '+env('SLACK_BOT_TOKEN'),'content-type':'application/json; charset=utf-8'},
    body:JSON.stringify(body)
  },'Slack');
  const data=await response.json();
  if(!data.ok) {
    const reason=['not_in_channel','channel_not_found','invalid_auth','missing_scope','is_archived','token_revoked','account_inactive'].includes(data.error)?data.error:'api_error';
    throw error('Slack rejected request: '+reason+'; check bot permissions and channel membership',503);
  }
  return data;
}
export async function saveChannel(channel) {
  checkConfig();
  channel=String(channel||'').trim().toUpperCase();
  if(!validChannelId(channel)) throw error('Enter a valid Slack Channel ID starting with C or G',400);
  // Confirm token works; posting permissions are checked by Slack when forwarding.
  await slackCall('auth.test',{});
  const gmail=await gmailClient();
  const old=await destination(gmail);
  if(old?.channel===channel) return {channel};
  const body={name:destinationPrefix+channel,labelListVisibility:'labelHide',messageListVisibility:'hide'};
  if(old) await gmail('labels/'+encodeURIComponent(old.id),null,body,'PATCH');
  else await gmail('labels',null,body);
  return {channel};
}
export async function saveSenders(value) {
  checkConfig();
  parseSenderInput(value);
  const gmail=await gmailClient();
  return {senders:await persistSenders(gmail,value)};
}
export async function getStatus() {
  checkConfig();
  const gmail=await gmailClient();
  const label=await findLabel(gmail);
  const dest=await destination(gmail);
  return {connected:true,labelReady:!!label,forwardFrom:env('FORWARD_FROM'),channel:dest?.channel||'',senders:[...await loadSenders(gmail)].sort()};
}
async function forward(gmail, id, labelId, cutoff, channel, allowed) {
  let metadata;
  try { metadata = await gmail('messages/'+encodeURIComponent(id), {format:'metadata',metadataHeaders:'From'}); }
  catch (e) { if (e.status === 404) return false; throw e; }
  // Check current labels and full-precision receipt timestamp, not just search results.
  if (!shouldForward(metadata,cutoff,labelId)) return false;
  const fromHeader = metadata.payload?.headers?.find(h => normalize(h.name) === 'from')?.value || '';
  const parsedHeader = await simpleParser('From: ' + fromHeader.replace(/[\r\n]/g,' ') + '\r\n\r\n');
  if (!matchesSender(parsedHeader.from?.value || [], allowed)) return false;
  let msg;
  try { msg = await gmail('messages/'+encodeURIComponent(id), {format:'raw'}); }
  catch (e) { if (e.status === 404) return false; throw e; }
  if (!shouldForward(msg,cutoff,labelId)) return false;
  const parsed = await simpleParser(Buffer.from(msg.raw,'base64url'));
  if (!matchesSender(parsed.from?.value || [], allowed)) return false;
  const text = formatSlack({
    from:parsed.from?.text, subject:parsed.subject, date:parsed.date?.toISOString(),
    text:parsed.text, id, attachments:parsed.attachments
  });
  await slackCall('chat.postMessage',{channel,text,mrkdwn:false,unfurl_links:false,unfurl_media:false});
  // Mark only after Slack reports success. Failed messages stay eligible for retry.
  await gmail('messages/'+encodeURIComponent(id)+'/modify',null,{addLabelIds:[labelId]});
  return true;
}
async function sync(gmail, labelId, channel, allowed) {
  const cutoff=forwardingStart(env('FORWARD_FROM'));
  if(!allowed.size)return {count:0,checked:0,label:FORWARDED_LABEL,lastSync:new Date().toISOString()};
  const q=gmailQuery(allowed,cutoff);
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
    if(await forward(gmail,id,labelId,cutoff,channel,allowed)) count++;
  }
  if(pageToken) throw error('More messages remain in the backlog; retry',503);
  return {count,checked:ids.size,label:FORWARDED_LABEL,lastSync:new Date().toISOString()};
}
export async function run(action) {
  checkConfig();
  const gmail=await gmailClient();
  const dest=await destination(gmail);
  if(!dest) throw error('Set and save the Slack Channel ID in the dashboard first',503);
  const allowed=await loadSenders(gmail);
  if(action==='start'&&!allowed.size)throw error('Add and save at least one sender email address first',400);
  // Do not create the tracking label during an automatic push or cron before manual activation.
  const labelId=action==='start'?await ensureLabel(gmail):(await findLabel(gmail))?.id;
  if(!labelId) throw error('Tracking label not created; activate the watch from the dashboard first',503);
  let watch;
  if(action==='start'||action==='renew') {
    watch=await gmail('watch',null,{topicName:env('GMAIL_TOPIC')});
  }
  const result=await sync(gmail,labelId,dest.channel,allowed);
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

import { OAuth2Client } from 'google-auth-library';
import { simpleParser } from 'mailparser';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { normalize, senders, matchesSender, historyIds, formatSlack } from './core.js';

const required = ['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','GMAIL_REFRESH_TOKEN','GMAIL_EMAIL','ALLOWED_SENDERS','SLACK_WEBHOOK_URL','GMAIL_TOPIC','PUBSUB_SUBSCRIPTION','PUBSUB_SERVICE_ACCOUNT','PUBSUB_AUDIENCE','UPSTASH_REDIS_REST_URL','UPSTASH_REDIS_REST_TOKEN','ADMIN_SECRET','CRON_SECRET'];
export const missing = () => required.filter(k => !process.env[k]);
const env = key => process.env[key];
const key = suffix => 'gmail-slack:v1:' + normalize(env('GMAIL_EMAIL')) + ':' + suffix;
function error(message, status = 500) { return Object.assign(new Error(message), { status }); }
export function checkConfig() {
  if (missing().length) throw error('Missing environment variables: ' + missing().join(', '), 503);
  if (env('ADMIN_SECRET').length < 32 || env('CRON_SECRET').length < 32) throw error('Admin and cron secrets must be at least 32 characters', 503);
  if (!senders(env('ALLOWED_SENDERS')).size) throw error('Configure at least one allowed sender', 503);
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
  if (!result.ok) throw error(provider + ' returned HTTP ' + result.status, result.status === 404 ? 404 : 503);
  return result;
}
async function redis(...command) {
  const response = await request(env('UPSTASH_REDIS_REST_URL'), {
    method:'POST', headers: {authorization:'Bearer ' + env('UPSTASH_REDIS_REST_TOKEN'), 'content-type':'application/json'},
    body: JSON.stringify(command)
  }, 'Redis');
  const json = await response.json();
  if (json.error) throw error('Redis command failed', 503);
  return json.result;
}
export async function getStatus() {
  const state = await redis('GET', key('state'));
  return state ? JSON.parse(state) : null;
}
async function setStatus(state) { await redis('SET', key('state'), JSON.stringify(state)); }
async function lock(fn) {
  const token = randomUUID();
  const acquired = await redis('SET', key('lock'), token, 'NX', 'EX', 90);
  if (acquired !== 'OK') throw error('Synchronization already in progress; retry shortly', 503);
  try { return await fn(); }
  finally {
    await redis('EVAL', "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end", '1', key('lock'), token).catch(() => {});
  }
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
async function forward(gmail, id) {
  if (await redis('EXISTS', key('sent:'+id))) return false;
  let metadata;
  try { metadata = await gmail('messages/'+encodeURIComponent(id), {format:'metadata',metadataHeaders:'From'}); }
  catch (e) { if (e.status === 404) return false; throw e; }
  if ((metadata.labelIds || []).some(label => ['SENT','DRAFT','SPAM','TRASH'].includes(label))) return false;
  const fromHeader = metadata.payload?.headers?.find(h => normalize(h.name) === 'from')?.value || '';
  // Parse the actual address rather than trusting the display name or substring matches.
  const parsedHeader = await simpleParser('From: ' + fromHeader.replace(/[\r\n]/g,' ') + '\r\n\r\n');
  if (!matchesSender(parsedHeader.from?.value || [], senders(env('ALLOWED_SENDERS')))) return false;
  let msg;
  try { msg = await gmail('messages/'+encodeURIComponent(id), {format:'raw'}); }
  catch (e) { if (e.status === 404) return false; throw e; }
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
  await redis('SET', key('sent:'+id), '1', 'EX', 60*60*24*30);
  return true;
}
async function sync(gmail, state) {
  // Checkpoint per history page, never use notification IDs as the new cursor.
  // A timeout leaves the last completed checkpoint intact, allowing Pub/Sub retry.
  let pageToken, count=0, records=0, latest=state.historyId;
  const start = state.historyId;
  const deadline = Date.now()+42000;
  do {
    if (Date.now() > deadline) throw error('Synchronization time limit reached; retry',503);
    let page;
    try { page = await gmail('history', {startHistoryId:start, historyTypes:'messageAdded', maxResults:'50', ...(pageToken?{pageToken}:{})}); }
    catch(e) { if (e.status===404) throw error('Gmail history expired; review missed email manually before resetting the watch',503); throw e; }
    for (const record of page.history || []) {
      for (const id of historyIds([record])) {
        if (Date.now() > deadline) throw error('Synchronization time limit reached; retry',503);
        if (await forward(gmail,id)) count++;
      }
      latest=record.id;
      records++;
      await setStatus({...state,historyId:latest,lastSync:new Date().toISOString()});
    }
    pageToken=page.nextPageToken;
    if (!pageToken) latest=page.historyId || latest;
  } while(pageToken);
  state={...state,historyId:latest,lastSync:new Date().toISOString(),lastForwardedCount:count};
  await setStatus(state);
  return {state,count,records};
}
export async function run(action) {
  checkConfig();
  return lock(async () => {
    const gmail=await gmailClient();
    let state=await getStatus();
    if(action==='start' && state) return {state,message:'Already initialized. Use Renew or Sync.'};
    if(action==='start' || action==='reset') {
      const watch=await gmail('watch',null,{topicName:env('GMAIL_TOPIC')});
      state={historyId:watch.historyId,expiresAt:Number(watch.expiration),startedAt:new Date().toISOString()};
      await setStatus(state);
      return {state,message:'Watch activated; processing future mail only.'};
    }
    if(!state) throw error('Watch not initialized; activate it from the dashboard first',503);
    // Renew BEFORE sync, keeping the durable cursor; a temporary history failure must not stop renewal.
    if(action==='renew') {
      const watch=await gmail('watch',null,{topicName:env('GMAIL_TOPIC')});
      state={...state,expiresAt:Number(watch.expiration)};
      await setStatus(state);
    }
    return sync(gmail,state);
  });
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

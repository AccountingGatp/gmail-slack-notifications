import {createHmac,timingSafeEqual,randomBytes,createHash} from 'node:crypto';
export const origin=()=>new URL(process.env.PUBSUB_AUDIENCE).origin;
export const authorizedEmail=()=>String(process.env.ADMIN_EMAIL||process.env.GMAIL_EMAIL||'').trim().toLowerCase();
export const random=()=>randomBytes(32).toString('base64url');
export const challenge=value=>createHash('sha256').update(value).digest('base64url');
function secret() {
  const key=process.env.CRON_SECRET;
  if(!key||key.length<32) throw Error('CRON_SECRET missing or too short');
  return key;
}
export function sign(kind,data,ttl) {
  const body=Buffer.from(JSON.stringify({...data,exp:Date.now()+ttl*1000})).toString('base64url');
  const sig=createHmac('sha256',secret()).update(kind+'.'+body).digest('base64url');
  return body+'.'+sig;
}
export function verify(kind,value) {
  try {
    const [body,sig,...other]=String(value||'').split('.');
    if(other.length||!body||!sig)return null;
    const expected=createHmac('sha256',secret()).update(kind+'.'+body).digest();
    const actual=Buffer.from(sig,'base64url');
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return null;
    const data=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));
    return typeof data.exp==='number'&&data.exp>Date.now()?data:null;
  } catch {return null;}
}
export function readCookie(req,name) {
  const entry=String(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='));
  return entry?.slice(name.length+1);
}
export function cookie(name,value,maxAge) {
  return name+'='+value+'; Max-Age='+maxAge+'; Path=/; Secure; HttpOnly; SameSite=Lax';
}
export function session(req) {
  const data=verify('session',readCookie(req,'__Host-gatp_session'));
  return data?.email&&data.email===authorizedEmail()?data:null;
}
export function sameOrigin(req) {
  try {return req.headers.origin===origin();} catch{return false;}
}

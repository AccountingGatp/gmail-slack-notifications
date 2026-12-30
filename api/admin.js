import {tokenMatches,missing,getStatus,run,reply,fail} from '../lib/service.js';
export default async function handler(req,res) {
  if(!tokenMatches(req,'ADMIN_SECRET')) return reply(res,401,{error:'Invalid admin token'});
  try {
    if(req.method==='GET') {
      const absent=missing();
      return reply(res,200,{missing:absent,mailbox:process.env.GMAIL_EMAIL||'',senders:process.env.ALLOWED_SENDERS||'',endpoint:process.env.PUBSUB_AUDIENCE||'',state:absent.length?null:await getStatus()});
    }
    if(req.method!=='POST') return reply(res,405,{error:'GET or POST required'});
    const {action,confirm}=req.body||{};
    if(!['start','renew','sync','reset'].includes(action)) return reply(res,400,{error:'Unknown action'});
    if(action==='reset' && confirm!=='SKIP MISSED EMAIL') return reply(res,400,{error:'Reset requires explicit confirmation'});
    return reply(res,200,await run(action));
  } catch(e) { return fail(res,e); }
}

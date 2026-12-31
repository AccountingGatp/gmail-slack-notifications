import {missing,getStatus,run,saveChannel,saveSenders,reply,fail} from '../lib/service.js';
import {session,sameOrigin} from '../lib/session.js';
export default async function handler(req,res) {
  if(!session(req)) return reply(res,401,{error:'Sign in with your authorized Google account'});
  try {
    if(req.method==='GET') {
      const absent=missing();
      return reply(res,200,{missing:absent,mailbox:process.env.GMAIL_EMAIL||'',endpoint:process.env.PUBSUB_AUDIENCE||'',forwardFrom:process.env.FORWARD_FROM||'',state:absent.length?null:await getStatus()});
    }
    if(req.method!=='POST')return reply(res,405,{error:'GET or POST required'});
    if(!sameOrigin(req))return reply(res,403,{error:'Invalid origin'});
    const {action,channel,senders}=req.body||{};
    if(action==='saveSenders')return reply(res,200,await saveSenders(senders));
    if(action==='saveChannel')return reply(res,200,await saveChannel(channel));
    if(!['start','renew','sync'].includes(action))return reply(res,400,{error:'Unknown action'});
    return reply(res,200,await run(action));
  } catch(e){return fail(res,e);}
}

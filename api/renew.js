import {tokenMatches,run,reply,fail} from '../lib/service.js';
export default async function handler(req,res) {
  if(req.method!=='GET') return reply(res,405,{error:'GET required'});
  if(!tokenMatches(req,'CRON_SECRET')) return reply(res,401,{error:'Invalid cron authorization'});
  try { return reply(res,200,await run('renew')); }
  catch(e) { return fail(res,e); }
}

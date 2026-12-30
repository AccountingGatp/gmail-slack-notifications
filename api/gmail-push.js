import {verifyPush,pushData,run,reply,fail} from '../lib/service.js';
export default async function handler(req,res) {
  if (req.method !== 'POST') return reply(res,405,{error:'POST required'});
  if (!(await verifyPush(req))) return reply(res,401,{error:'Invalid Pub/Sub identity token'});
  if (!pushData(req.body)) return reply(res,400,{error:'Unexpected subscription or mailbox'});
  try {
    await run('sync');
    return res.status(204).end();
  } catch(e) { return fail(res,e); }
}

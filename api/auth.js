import {OAuth2Client} from 'google-auth-library';
import {origin,authorizedEmail,random,challenge,sign,verify,readCookie,cookie,sameOrigin} from '../lib/session.js';
const redirect=res=>res.status(303).setHeader('Location','/').end();
export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  try {
    if(req.method==='POST'){
      if(!sameOrigin(req))return res.status(403).json({error:'Invalid origin'});
      res.setHeader('Set-Cookie',cookie('__Host-gatp_session','',0));
      return res.status(200).json({signedOut:true});
    }
    if(req.method!=='GET')return res.status(405).end();
    const client=new OAuth2Client(process.env.GOOGLE_CLIENT_ID,process.env.GOOGLE_CLIENT_SECRET,origin()+'/api/auth');
    if(req.query?.code||req.query?.error) {
      const pending=verify('oauth',readCookie(req,'__Host-gatp_oauth'));
      if(!pending||!req.query.code||pending.state!==req.query.state) throw Error('Invalid OAuth session');
      const {tokens}=await client.getToken({code:req.query.code,codeVerifier:pending.verifier});
      const ticket=await client.verifyIdToken({idToken:tokens.id_token,audience:process.env.GOOGLE_CLIENT_ID});
      const payload=ticket.getPayload();
      const email=String(payload?.email||'').toLowerCase();
      if(!email||payload.email_verified!==true||email!==authorizedEmail()||payload.nonce!==pending.nonce)throw Error('Account not authorized');
      res.setHeader('Set-Cookie',[cookie('__Host-gatp_oauth','',0),cookie('__Host-gatp_session',sign('session',{email},28800),28800)]);
      return redirect(res);
    }
    const state=random(),verifier=random(),nonce=random();
    const signed=sign('oauth',{state,verifier,nonce},600);
    const url=client.generateAuthUrl({scope:['openid','email'],state,nonce,code_challenge:challenge(verifier),code_challenge_method:'S256',prompt:'select_account'});
    res.setHeader('Set-Cookie',cookie('__Host-gatp_oauth',signed,600));
    return res.status(303).setHeader('Location',url).end();
  } catch {
    res.setHeader('Set-Cookie',cookie('__Host-gatp_oauth','',0));
    return res.status(403).send('Google sign-in failed. Verify the OAuth redirect URI, CRON_SECRET and authorized account. Return to the dashboard to try again.');
  }
}

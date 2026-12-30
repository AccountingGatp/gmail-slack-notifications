import { OAuth2Client } from 'google-auth-library';
import { createServer } from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
const redirect='http://localhost:8765/oauth/callback';
const client=new OAuth2Client(process.env.GOOGLE_CLIENT_ID,process.env.GOOGLE_CLIENT_SECRET,redirect);
if(!process.env.GOOGLE_CLIENT_ID||!process.env.GOOGLE_CLIENT_SECRET) throw Error('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.local');
const state=randomBytes(32).toString('base64url');
const verifier=randomBytes(48).toString('base64url');
const challenge=createHash('sha256').update(verifier).digest('base64url');
const url=client.generateAuthUrl({access_type:'offline',prompt:'consent',scope:['https://www.googleapis.com/auth/gmail.readonly'],state,code_challenge:challenge,code_challenge_method:'S256'});
const server=createServer(async (req,res)=>{
  const target=new URL(req.url,redirect);
  if(target.pathname!=='/oauth/callback') {res.writeHead(404).end();return;}
  if(target.searchParams.get('state')!==state||!target.searchParams.get('code')) {res.writeHead(400).end('Invalid OAuth callback');return;}
  try {
    const {tokens}=await client.getToken({code:target.searchParams.get('code'),codeVerifier:verifier});
    if(!tokens.refresh_token) throw Error('No refresh token issued');
    client.setCredentials(tokens);
    const profile=await client.request({url:'https://gmail.googleapis.com/gmail/v1/users/me/profile'});
    if(process.env.GMAIL_EMAIL && profile.data.emailAddress.toLowerCase()!==process.env.GMAIL_EMAIL.toLowerCase()) throw Error('Wrong mailbox');
    await writeFile('.gmail-token',tokens.refresh_token+'\n',{mode:0o600,flag:'wx'});
    res.end('Authorized. Return to the terminal.'); console.log('Refresh token saved to .gmail-token (git-ignored). Copy only to Vercel GMAIL_REFRESH_TOKEN.'); server.close();
  } catch {res.writeHead(500).end('Authorization failed. See terminal.'); console.error('Authorization failed: verify OAuth settings, mailbox, and that .gmail-token does not already exist.');server.close();process.exitCode=1;}
});
server.listen(8765,'localhost',()=>console.log('Open this authorization URL in your browser:\n'+url));
setTimeout(()=>{server.close();},600000).unref();

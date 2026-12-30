import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sign,verify,session,sameOrigin} from '../lib/session.js';
test('signed session must be authentic, unexpired and for the configured user',()=>{
 process.env.CRON_SECRET='x'.repeat(48);
 process.env.GMAIL_EMAIL='owner@example.com';
 delete process.env.ADMIN_EMAIL;
 const token=sign('session',{email:'owner@example.com'},60);
 assert.equal(session({headers:{cookie:'__Host-gatp_session='+token}}).email,'owner@example.com');
 assert.equal(verify('oauth',token),null);
 assert.equal(verify('session',token+'x'),null);
 assert.equal(verify('session',sign('session',{email:'owner@example.com'},-1)),null);
 assert.equal(session({headers:{cookie:'__Host-gatp_session='+sign('session',{email:'other@example.com'},60)}}),null);
});
test('change requests require trusted production origin',()=>{
 process.env.PUBSUB_AUDIENCE='https://example.vercel.app/api/gmail-push';
 assert.equal(sameOrigin({headers:{origin:'https://example.vercel.app'}}),true);
 assert.equal(sameOrigin({headers:{origin:'https://unexpected.example'}}),false);
});

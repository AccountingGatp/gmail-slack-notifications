import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseSenderInput,senderLabels,loadSenders,persistSenders} from '../lib/sender-config.js';
test('normalize and validate comma, semicolon or newline-separated senders',()=>{
  assert.deepEqual([...parseSenderInput(' A@example.com, a@example.com\nb@example.com; c@example.net')],['a@example.com','b@example.com','c@example.net']);
  assert.equal(parseSenderInput('').size,0);
  assert.throws(()=>parseSenderInput('foo@example.com} -label:bar'));
  assert.throws(()=>parseSenderInput(Array.from({length:26},(_,i)=>'a'+i+'@example.com').join(',')));
});
test('only read valid app-created sender labels',()=>{
  assert.deepEqual(senderLabels([
    {id:'1',name:'SLACK_SENDER_A@example.com',type:'user'},
    {id:'2',name:'SLACK_FORWARDED',type:'user'},
    {id:'3',name:'SLACK_DESTINATION_C12345678',type:'user'},
    {id:'4',name:'SLACK_SENDER_bad',type:'user'},
    {id:'5',name:'SLACK_SENDER_a@example.com',type:'system'}
  ]).map(l=>l.address),['a@example.com']);
});
test('persistent allowlist adds, removes, reloads and clears without affecting unrelated labels',async()=>{
 let labels=[{id:'old',name:'SLACK_SENDER_old@example.com',type:'user'},{id:'keep',name:'SLACK_SENDER_keep@example.com',type:'user'},{id:'tracking',name:'SLACK_FORWARDED',type:'user'},{id:'other',name:'Personal',type:'user'}];
 const calls=[];
 const gmail=async(path,params,body,method)=>{
  calls.push({path,body,method});
  if(method==='DELETE'){labels=labels.filter(l=>l.id!==path.split('/')[1]);return null;}
  if(body){labels.push({id:'new'+labels.length,...body,type:'user'});return labels.at(-1);}
  return {labels:[...labels]};
 };
 assert.deepEqual(await persistSenders(gmail,'keep@example.com,new@example.com'),['keep@example.com','new@example.com']);
 assert.deepEqual([...await loadSenders(gmail)],['keep@example.com','new@example.com']);
 assert.equal(calls.find(c=>c.body?.name==='SLACK_SENDER_new@example.com').body.labelListVisibility,'labelHide');
 assert.deepEqual(await persistSenders(gmail,''),[]);
 assert.deepEqual(labels.map(l=>l.name),['SLACK_FORWARDED','Personal']);
});

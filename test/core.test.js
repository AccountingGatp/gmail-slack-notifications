import {test} from 'node:test';
import assert from 'node:assert/strict';
import {senders,matchesSender,validSenders,forwardingStart,gmailQuery,shouldForward,formatSlack} from '../lib/core.js';
test('allowlist matches exact normalized sender and rejects lookalikes',()=>{
  const allow=senders(' Allowed@Example.com, another@example.com ');
  assert.equal(matchesSender([{address:'allowed@example.com'}],allow),true);
  assert.equal(matchesSender([{address:'allowed@example.com.evil.com'}],allow),false);
  assert.equal(matchesSender([{address:'allowed@example.com'},{address:'evil@example.com'}],allow),false);
  assert.equal(matchesSender([],allow),false);
  assert.equal(validSenders(senders('foo@example.com} -label:bar')),false);
});
test('search includes sender, precise start and excludes forwarded label',()=>{
  const cutoff=forwardingStart('2026-12-30T12:00:00+05:30');
  assert.equal(cutoff,Date.parse('2026-12-30T06:30:00Z'));
  assert.ok(Number.isNaN(forwardingStart('2026-12-30')));
  assert.equal(gmailQuery(senders('a@example.com, b@example.com'),cutoff),
    '{from:a@example.com from:b@example.com} after:'+(cutoff/1000-1)+' -label:SLACK_FORWARDED -in:sent -in:drafts');
});
test('forward only received, unlabeled messages at or after exact time',()=>{
  const cutoff=1700000000000;
  assert.equal(shouldForward({internalDate:String(cutoff),labelIds:['INBOX']},cutoff,'Label_1'),true);
  assert.equal(shouldForward({internalDate:String(cutoff-1),labelIds:['INBOX']},cutoff,'Label_1'),false);
  for(const label of ['Label_1','SENT','DRAFT','TRASH','SPAM']) assert.equal(shouldForward({internalDate:String(cutoff),labelIds:[label]},cutoff,'Label_1'),false);
});
test('Slack formatting escapes mentions and truncates oversized body',()=>{
  const text=formatSlack({from:'a',subject:'<!channel>',text:'x'.repeat(40000),id:'a/b',attachments:[{filename:'report.pdf'}]});
  assert.match(text,/&lt;!channel&gt;/);
  assert.match(text,/Body truncated/);
  assert.match(text,/report.pdf/);
  assert.match(text,/a%2Fb/);
  assert.ok(text.length<40000);
});

test('Slack destination supports channel IDs, not direct messages or URLs',async()=>{
  const {validChannelId}=await import('../lib/core.js');
  assert.equal(validChannelId('C0123456789'),true);
  assert.equal(validChannelId('G0123456789'),true);
  assert.equal(validChannelId('D0123456789'),false);
  assert.equal(validChannelId('https://slack.com/channel'),false);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {senders,matchesSender,historyIds,formatSlack} from '../lib/core.js';
test('allowlist matches exact normalized sender and rejects lookalikes',()=>{
  const allow=senders(' Allowed@Example.com, another@example.com ');
  assert.equal(matchesSender([{address:'allowed@example.com'}],allow),true);
  assert.equal(matchesSender([{address:'allowed@example.com.evil.com'}],allow),false);
  assert.equal(matchesSender([{address:'allowed@example.com'},{address:'evil@example.com'}],allow),false);
  assert.equal(matchesSender([],allow),false);
});
test('only newly added messages; duplicate history IDs collapse',()=>{
  assert.deepEqual(historyIds([{messagesAdded:[{message:{id:'1'}},{message:{id:'1'}}],labelsAdded:[{message:{id:'2'}}]}]),['1']);
});
test('Slack formatting escapes mentions and truncates oversized body',()=>{
  const text=formatSlack({from:'a',subject:'<!channel>',text:'x'.repeat(40000),id:'a/b',attachments:[{filename:'report.pdf'}]});
  assert.match(text,/&lt;!channel&gt;/);
  assert.match(text,/Body truncated/);
  assert.match(text,/report.pdf/);
  assert.match(text,/a%2Fb/);
  assert.ok(text.length<40000);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptsPlan, acceptedVoicePlan } from '../lib/agreement.ts';
import { prepareSessionSave } from '../lib/session-record.ts';
import { agreedActionsFromSession } from '../lib/action-record.ts';
const proposal = 'Here is a three-step plan to get you ready for March. First, you will draft an outline of your talk by the end of this month. Second, you will practice delivering this draft to a trusted colleague by mid-February to get feedback. Third, you will do a full run-through to build your confidence by March first. Does this work for you?';
const approval = 'Yeah, that would be really good. Thank you.';
const messages = [{role:'assistant',content:proposal},{role:'user',content:approval}];
test('natural spoken assent accepts all three actions and preserves timing', () => {
  assert.equal(acceptsPlan(approval), true);
  const plan = acceptedVoicePlan(messages, '2026-12-17');
  assert.equal(plan.length,3);
  assert.equal(plan[0].dueDate,'2026-12-31');
  assert.equal(plan[1].dueDate,null);
  assert.match(plan[1].activity,/mid-February/);
  assert.equal(plan[2].dueDate,'2027-03-01');
});
test('save recovers accepted actions without needing a transcript upload or populated client state', () => {
  const result = prepareSessionSave({messages:[...messages,{role:'assistant',content:'Would you like to end the coaching session now?'},{role:'user',content:'Yes, please.'}], style:'voice'}, '2026-12-17');
  assert.equal(result.ok,true);
  assert.equal(result.payload.planConfirmed,true);
  assert.equal(agreedActionsFromSession(result.payload).length,3);
});
test('declined, conditional and unrelated replies do not authorize a transfer', () => {
  for (const reply of ['Yeah, that would be really good, but change the dates.', 'That would be great if I had time', 'No, that would be really good for someone else.', 'Maybe', 'Thank you.']) {
    assert.equal(acceptsPlan(reply),false,reply);
    assert.deepEqual(acceptedVoicePlan([messages[0],{role:'user',content:reply}], '2026-12-17'),[]);
  }
});
test('a later yes to ending the session does not approve an unaccepted plan', () => {
  assert.deepEqual(acceptedVoicePlan([messages[0],{role:'assistant',content:'Would you like to end the coaching session now?'},{role:'user',content:'Yes, please.'}], '2026-12-17'),[]);
});

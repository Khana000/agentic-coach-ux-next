import { test } from "node:test";
import assert from "node:assert/strict";
import { spokenProposal, acceptsPlan, statedCommitments } from "../lib/agreement.ts";
import { dueReminder, londonClock, agreedActionsFromSession } from "../lib/action-record.ts";
import { londonStart, londonToday } from "../lib/action-plan.ts";

test("agreement excludes ambiguous, negative and conditional answers", () => {
  for (const reply of ["Yes.", "Okay", "Yes, that works", "I agree", "I'll do it."])
    assert.ok(acceptsPlan(reply), reply);
  for (const reply of ["I don't agree", "Yes but change it", "maybe", "Yes, if possible", "not okay", "yesterday"])
    assert.ok(!acceptsPlan(reply), reply);
  assert.deepEqual(
    statedCommitments([
      { role: "assistant", content: "I'll send the agenda." },
      { role: "user", content: "I'll call Sam tomorrow. I will not send the email. I might book a meeting." },
    ]),
    ["Call Sam tomorrow"],
  );
});

test("confirmed plan time survives, with UK daylight saving and completion respected", () => {
  const plan = [{ activity: "Call Sam", dueDate: "2027-07-01", time: "10:15" }];
  assert.deepEqual(agreedActionsFromSession({ plan }), []);
  const [item] = agreedActionsFromSession({ planConfirmed: true, plan });
  assert.equal(item.dueTime, "10:15");
  const at = new Date("2027-07-01T09:15:00Z");
  assert.equal(londonClock(at), "10:15");
  assert.equal(dueReminder({ ...item, status: "open" }, londonToday(at), "10:14"), false);
  assert.equal(dueReminder({ ...item, status: "open" }, londonToday(at), londonClock(at)), true);
  assert.equal(dueReminder({ ...item, status: "done" }, londonToday(at), londonClock(at)), false);
});

test("spoken action and London calendar time", () => {
  assert.deepEqual(spokenProposal("Will you call Sam tomorrow at 3pm?"), ["Call Sam tomorrow at 3pm"]);
  assert.deepEqual(spokenProposal("Would you like to end the session?"), []);
  assert.deepEqual(spokenProposal("Will you call Sam or send an email?"), []);
  assert.equal(londonStart("2027-07-01", "10:15").toISOString(), "2027-07-01T09:15:00.000Z");
  assert.equal(londonStart("2027-03-28", "01:30"), null);
});

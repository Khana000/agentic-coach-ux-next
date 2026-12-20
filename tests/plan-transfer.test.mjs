import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptsDiscussedPlan,
  acceptsPlan,
  acceptedVoicePlan,
  displayedDiscussedPlan,
  rejectsPlan
} from "../lib/agreement.ts";

const today = "2026-12-17";

const focusPlan = [
  "## Reflection",
  "You want a calmer way to prepare for the March presentation.",
  "",
  "## Focus Plan",
  "- Draft an outline of your talk, due: end of this month",
  "- Practice the draft with a trusted colleague, due: mid-February",
  "- Do a full run-through to build confidence, due: 1 March",
  "",
  "## First Step",
  "In the next 24 hours, block 30 minutes to start the outline.",
  "",
  "Does this action plan work for you? Check the dates, and if you're happy I'll move it to the Action Hub."
].join("\n");

const spokenParts = [
  "Here is your focus plan.",
  "First, book a 20-minute conversation with your manager by Friday.",
  "Second, write down three priorities before that meeting.",
  "Does this action plan work for you?"
];

test("natural agreement accepts a discussed plan and conditionals still do not", () => {
  for (const reply of [
    "I'm happy with that.",
    "Yes, I'm happy with that.",
    "Yes, I'm happy with the plan. Thank you.",
    "Let's go with that.",
    "That sounds like a good plan.",
    "Yes, it does."
  ]) {
    assert.equal(acceptsDiscussedPlan(reply), true, reply);
    assert.equal(rejectsPlan(reply), false, reply);
  }
  for (const reply of [
    "I'm happy with that, but change the dates.",
    "I'm happy with that if I have time.",
    "Yes, I'm happy with the first one only.",
    "No, I'm happy with that.",
    "Maybe",
    "Thank you."
  ]) {
    assert.equal(acceptsPlan(reply), false, reply);
    assert.equal(acceptsDiscussedPlan(reply), false, reply);
  }
  assert.equal(rejectsPlan("No, I don't agree."), true);
  assert.equal(rejectsPlan("Not now."), true);
});

test("a discussed Focus Plan keeps every bullet and leaves out the First Step", () => {
  const messages = [
    { role: "user", content: "Please create an action plan for the March presentation." },
    { role: "assistant", content: focusPlan }
  ];
  const displayed = displayedDiscussedPlan(messages, today);
  assert.deepEqual(displayed.map((item) => item.activity), [
    "Draft an outline of your talk",
    "Practice the draft with a trusted colleague",
    "Do a full run-through to build confidence"
  ]);
  assert.equal(displayed.some((item) => /first step|block 30 minutes/i.test(item.activity)), false);
  assert.equal(acceptedVoicePlan(messages, today).length, 0);

  const agreed = acceptedVoicePlan([...messages, { role: "user", content: "I'm happy with that." }], today);
  assert.deepEqual(agreed.map((item) => item.activity), displayed.map((item) => item.activity));
  assert.equal(agreed[0].dueDate, "2026-12-31");
});

test("moving on without a magic phrase still exposes the same plan, and a no removes it", () => {
  const discussed = [
    { role: "assistant", content: focusPlan },
    { role: "user", content: "Tell me more about the first one." },
    { role: "assistant", content: "The outline is just the three points you want the room to remember." }
  ];
  assert.equal(displayedDiscussedPlan(discussed, today).length, 3);
  assert.equal(acceptedVoicePlan(discussed, today).length, 0);

  const declined = [
    { role: "assistant", content: focusPlan },
    { role: "user", content: "No, I don't agree." }
  ];
  assert.deepEqual(displayedDiscussedPlan(declined, today), []);
  assert.deepEqual(acceptedVoicePlan(declined, today), []);
});

test("a yes to ending the session does not approve an unaccepted Focus Plan", () => {
  const messages = [
    { role: "assistant", content: focusPlan },
    { role: "assistant", content: "Would you like to end the coaching session now?" },
    { role: "user", content: "Yes, please." }
  ];
  assert.equal(acceptedVoicePlan(messages, today).length, 0);
  assert.equal(displayedDiscussedPlan(messages, today).length, 3);
});

test("split spoken plans transfer on natural agreement and keep every step", () => {
  const assistants = spokenParts.map((content) => ({ role: "assistant", content }));
  const discussed = displayedDiscussedPlan(assistants, today);
  assert.deepEqual(discussed.map((item) => item.activity), [
    "book a 20-minute conversation with your manager",
    "write down three priorities before that meeting"
  ]);
  assert.equal(discussed[0].dueDate, "2026-12-18");
  const agreed = acceptedVoicePlan([...assistants, { role: "user", content: "Yes, I'm happy with that." }], today);
  assert.deepEqual(agreed.map((item) => [item.activity, item.dueDate]), discussed.map((item) => [item.activity, item.dueDate]));
  assert.equal(acceptedVoicePlan([...assistants, { role: "user", content: "I'm happy with that if Friday moves." }], today).length, 0);
});

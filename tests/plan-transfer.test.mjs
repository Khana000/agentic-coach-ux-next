import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptsActionTransferReply,
  acceptsDiscussedPlan,
  acceptsPlan,
  acceptedVoicePlan,
  ACTION_HUB_TRANSFER_QUESTION,
  asksToTransferActions,
  displayedDiscussedPlan,
  refusesActionTransfer,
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

const transferQuestion = ACTION_HUB_TRANSFER_QUESTION;

const planWithTransferAsk = [
  focusPlan,
  "",
  transferQuestion
].join("\n");

test("combined yeses agree, and a condition or a change request still does not", () => {
  assert.equal(acceptsDiscussedPlan("I'm happy with that, let's go with that"), true);
  assert.equal(acceptsPlan("I’m happy with that, let’s go with that"), true);
  assert.equal(acceptsPlan("Yes. Let's go with that."), true);
  assert.equal(acceptsPlan("please do"), true);
  assert.equal(acceptsPlan("I'm happy with that, but change the dates."), false);
  assert.equal(acceptsPlan("I'm happy with that, let's go with that if Friday moves."), false);
  assert.equal(acceptsDiscussedPlan("I'm happy with that, but let's go with that."), false);
});

test("the coach transfer question is recognised, including spoken variations", () => {
  assert.equal(asksToTransferActions(transferQuestion), true);
  assert.equal(asksToTransferActions("Would you like me to transfer these actions to the Action Hub?"), true);
  assert.equal(asksToTransferActions("Shall I move these actions to the Action Hub?"), true);
  assert.equal(asksToTransferActions("Would you like to end the coaching session now?"), false);
  assert.equal(asksToTransferActions("Great, your plan is agreed. It's in the Action Hub."), false);
});

test("a yes to the transfer question moves every Focus Plan item", () => {
  const assistants = [{ role: "assistant", content: planWithTransferAsk }];
  const activities = [
    "Draft an outline of your talk",
    "Practice the draft with a trusted colleague",
    "Do a full run-through to build confidence"
  ];
  for (const reply of ["yes", "yes please", "I'm happy with that, let's go with that", "go ahead", "please do", "yes, please transfer them", "sounds good, move them over"]) {
    assert.equal(acceptsActionTransferReply(reply), true, reply);
    assert.equal(refusesActionTransfer(reply), false, reply);
    const agreed = acceptedVoicePlan([...assistants, { role: "user", content: reply }], today);
    assert.deepEqual(agreed.map((item) => item.activity), activities, reply);
  }
});

test("no and not yet after the transfer question do not move the plan", () => {
  const assistants = [{ role: "assistant", content: planWithTransferAsk }];
  for (const reply of ["no", "not yet", "don't transfer"]) {
    assert.equal(acceptsActionTransferReply(reply), false, reply);
    assert.equal(acceptedVoicePlan([...assistants, { role: "user", content: reply }], today).length, 0, reply);
  }
  assert.equal(displayedDiscussedPlan([...assistants, { role: "user", content: "not yet" }], today).length, 3);
  assert.equal(displayedDiscussedPlan([...assistants, { role: "user", content: "don't transfer" }], today).length, 3);
  assert.deepEqual(displayedDiscussedPlan([...assistants, { role: "user", content: "no" }], today), []);
  assert.equal(rejectsPlan("no"), true);
  assert.equal(rejectsPlan("not yet"), false);
});

test("yes to ending the session still does not transfer a plan", () => {
  const messages = [
    { role: "assistant", content: planWithTransferAsk },
    { role: "assistant", content: "Would you like to end the coaching session now?" },
    { role: "user", content: "yes" }
  ];
  assert.equal(acceptedVoicePlan(messages, today).length, 0);
  assert.equal(displayedDiscussedPlan(messages, today).length, 3);
});

test("a voice transcript transfers when the coach asks and the coachee says yes", () => {
  const messages = [
    { role: "assistant", content: "Here is your focus plan." },
    { role: "assistant", content: "First, book a 20-minute conversation with your manager by Friday." },
    { role: "assistant", content: "Second, write down three priorities before that meeting." },
    { role: "assistant", content: "Do you want the actions to be transferred to the Action Hub?" },
    { role: "user", content: "yes" }
  ];
  const agreed = acceptedVoicePlan(messages, today);
  assert.deepEqual(agreed.map((item) => item.activity), [
    "book a 20-minute conversation with your manager",
    "write down three priorities before that meeting"
  ]);
  assert.equal(agreed[0].dueDate, "2026-12-18");
  assert.equal(acceptedVoicePlan(messages.slice(0, -1).concat({ role: "user", content: "not yet" }), today).length, 0);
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

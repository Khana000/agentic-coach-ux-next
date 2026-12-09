// Run with: npm run test:boundary
import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareSessionSave, SESSION_NOTHING_TO_SAVE } from "../lib/session-record.ts";

const TODAY = "2026-12-09";

test("prepareSessionSave refuses a transcript with no message from the coachee", () => {
  const result = prepareSessionSave({
    messages: [
      {
        role: "assistant",
        content: "Welcome. What outcome would make this coaching session most valuable for you today?"
      }
    ]
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.equal(result.error, SESSION_NOTHING_TO_SAVE);
});

test("prepareSessionSave stores the transcript, a summary and the action plan", () => {
  const result = prepareSessionSave(
    {
      title: "Visibility with senior leaders",
      context: "visibility",
      style: "text",
      coachGender: "female",
      summary: { bullets: ["this client summary must be ignored"] },
      messages: [
        { role: "assistant", content: "Welcome. What outcome would make this coaching session most valuable for you today?" },
        { role: "user", content: "I want to be more visible with senior leaders in the next month." },
        { role: "user", content: "yes" },
        { role: "assistant", content: "Call the Samaritans on 116 123 if you need urgent support.", safety: "risk" },
        {
          role: "assistant",
          content:
            "You can open the review by naming the decision you want the room to make. Then ask one question and stop talking."
        }
      ],
      plan: [
        {
          id: "a1",
          activity: "Draft the opening line for the product review",
          dueDate: "2026-12-11",
          time: "10:00",
          durationMinutes: 30
        }
      ],
      planConfirmed: true
    },
    TODAY
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payload.title, "Visibility with senior leaders");
  assert.equal(result.payload.context, "visibility");
  assert.equal(result.payload.style, "text");
  assert.equal(result.payload.coachGender, "female");
  assert.equal(result.payload.messages.length, 5);
  assert.equal(result.payload.messages[3].safety, "risk");
  assert.deepEqual(result.payload.summary.bullets, ["I want to be more visible with senior leaders in the next month."]);
  assert.equal(result.payload.summary.insights.length, 1);
  assert.match(result.payload.summary.insights[0], /naming the decision/);
  assert.doesNotMatch(result.payload.summary.insights.join(" "), /Samaritans/);
  assert.equal(result.payload.summary.actions[0].title, "Draft the opening line for the product review");
  assert.match(result.payload.summary.actions[0].when, /11 Dec 2026/);
  assert.match(result.payload.summary.actions[0].when, /10:00/);
  assert.equal(result.payload.plan?.[0].dueDate, "2026-12-11");
  assert.equal(result.payload.planConfirmed, true);
});

test("prepareSessionSave turns hub wording into a dated action plan", () => {
  const result = prepareSessionSave(
    {
      actionHubItems: ["Write down the one change you want to make after today's session, due: tomorrow."],
      messages: [
        { role: "user", content: "Help me prepare for the leadership meeting." },
        {
          role: "assistant",
          content:
            "## Reflection\nYou are ready to move from insight to action. A focused, realistic plan will help you build momentum."
        }
      ]
    },
    TODAY
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payload.plan?.[0].dueDate, "2026-12-10");
  assert.doesNotMatch(result.payload.plan?.[0].activity ?? "", /due:/i);
  assert.equal(result.payload.summary.actions[0].title, result.payload.plan?.[0].activity);
  assert.match(result.payload.summary.insights[0], /^You are ready to move from insight/);
  assert.doesNotMatch(result.payload.summary.insights[0], /^Reflection/);
});

test("prepareSessionSave rejects a plan that is not an array", () => {
  const result = prepareSessionSave({
    messages: [{ role: "user", content: "I want a plan for the team meeting." }],
    plan: "not-a-plan"
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.match(result.error, /array/);
});

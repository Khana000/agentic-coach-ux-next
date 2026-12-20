import test, { after } from "node:test";
import assert from "node:assert/strict";
import { ACTION_HUB_TRANSFER_QUESTION } from "../lib/agreement.ts";
import { POST } from "../app/api/chat/route.ts";

process.env.ACCESS_GATE_DISABLED = "true";
if (process.env.NODE_ENV === "production") {
  process.env.NODE_ENV = "test";
}

const savedEnv = {
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  ANTIGRAVITY_API_KEY: process.env.ANTIGRAVITY_API_KEY,
  MONGO_DB_CONNECTION_STRING: process.env.MONGO_DB_CONNECTION_STRING
};
delete process.env.OPENAI_API_KEY;
delete process.env.ANTIGRAVITY_API_KEY;
delete process.env.MONGO_DB_CONNECTION_STRING;

const chat = async (messages) => {
  const response = await POST(new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages, style: "balanced", coachGender: "female" })
  }));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return String(body.text ?? "");
};

test("a new Focus Plan asks to transfer and does not claim the actions are already in the Action Hub", async () => {
  const text = await chat([{ role: "user", content: "Please create an action plan for me." }]);
  assert.match(text, /## Focus Plan/);
  assert.ok(text.includes(ACTION_HUB_TRANSFER_QUESTION), text);
  assert.doesNotMatch(text, /it'?s in the action hub|already in the action hub|your plan is agreed/i);
});

test("agreeing to the transfer question is when the coach may say the plan is in the Action Hub", async () => {
  const plan = await chat([{ role: "user", content: "Please create an action plan for the March presentation." }]);
  const agreed = await chat([
    { role: "user", content: "Please create an action plan for the March presentation." },
    { role: "assistant", content: plan },
    { role: "user", content: "I'm happy with that, let's go with that" }
  ]);
  assert.match(agreed, /your plan is agreed/i);
  assert.match(agreed, /in the Action Hub/);
});

test("no and not yet keep the coach from saying the actions were transferred", async () => {
  const plan = [
    "## Reflection",
    "You want a calmer way to prepare.",
    "",
    "## Focus Plan",
    "- Draft an outline of your talk, due: end of this month",
    "- Practice the draft with a trusted colleague, due: mid-February",
    "",
    "## First Step",
    "In the next 24 hours, block 30 minutes to start the outline.",
    "",
    ACTION_HUB_TRANSFER_QUESTION
  ].join("\n");
  for (const reply of ["no", "not yet", "don't transfer"]) {
    const text = await chat([
      { role: "user", content: "Please create an action plan for me." },
      { role: "assistant", content: plan },
      { role: "user", content: reply }
    ]);
    assert.match(text, /stay out of the Action Hub/i, reply);
    assert.doesNotMatch(text, /your plan is agreed|it'?s in the action hub/i, reply);
  }
});

test("yes to ending the session does not tell the coachee the plan was transferred", async () => {
  const text = await chat([
    { role: "assistant", content: `## Focus Plan\n- Draft the outline, due: Friday\n\n${ACTION_HUB_TRANSFER_QUESTION}` },
    { role: "assistant", content: "Would you like to end the coaching session now?" },
    { role: "user", content: "yes" }
  ]);
  assert.match(text, /hopefully you found this of use/i);
  assert.doesNotMatch(text, /your plan is agreed|action hub/i);
});

after(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

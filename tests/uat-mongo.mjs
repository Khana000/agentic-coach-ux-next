// Only run against a disposable loopback MongoDB. Provider requests are simulated.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import getMongoClient from "../lib/mongodb.ts";
import { POST } from "../app/api/sessions/route.ts";
import { GET } from "../app/api/actions/route.ts";
import { PATCH } from "../app/api/actions/[id]/route.ts";
import { deliverReminders } from "../lib/server/reminder-job.ts";
import { scheduleAction } from "../lib/server/action-storage.ts";

const email = "tester@example.org";
Object.assign(process.env, {
  NODE_ENV: "test",
  ACCESS_GATE_DISABLED: "true",
  MONGO_DB_CONNECTION_STRING: "mongodb://127.0.0.1:27119",
  MONGO_DB_NAME: "test_" + randomUUID(),
  CALENDAR_FROM_EMAIL: "coach@example.org",
  DELIVERY_ALLOWED_RECIPIENTS: email,
  RESEND_API_KEY: "test",
});
const mongo = await getMongoClient();
const request = (method, body) =>
  new Request("http://localhost/api/actions", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const list = async () => (await (await GET(request("GET"))).json()).actions;
try {
  const session = {
    style: "voice",
    messages: [
      { role: "user", content: "Help me prepare." },
      { role: "assistant", content: "Call Sam tomorrow?" },
    ],
    plan: [{ activity: "Call Sam", dueDate: "2027-07-01", time: "10:15" }],
  };
  assert.equal((await POST(request("POST", session))).status, 200);
  assert.deepEqual(await list(), []);
  session.messages.push({ role: "user", content: "Yes." });
  assert.equal((await POST(request("POST", { ...session, planConfirmed: true }))).status, 200);
  const [saved] = await list();
  assert.equal(saved.dueTime, "10:15");
  const patch = (body) => PATCH(request("PATCH", body), { params: { id: saved.id } });
  const schedule = { dueAt: "2027-07-02", dueTime: "11:30", reminderEmail: email };
  assert.equal(await scheduleAction("other", saved.id, schedule), null);
  for (const bad of [{ dueTime: "25:00" }, { dueAt: "2027-02-30" }, { reminderEmail: "other@example.org" }])
    assert.equal((await patch({ ...schedule, ...bad })).status, 400);
  assert.equal((await patch(schedule)).status, 200);
  assert.equal((await list())[0].dueTime, "11:30");
  const sent = [];
  const run = (date) =>
    deliverReminders(new Date(date), async (_, opts) => {
      sent.push(JSON.parse(opts.body));
      return new Response(null, { status: 200 });
    });
  assert.equal(
    (await deliverReminders(new Date("2027-06-01"), async () => new Response(null, { status: 500 }))).failed,
    1,
  );
  await run("2027-06-01");
  await run("2027-06-02");
  assert.equal(sent.length, 1);
  const ics = Buffer.from(sent[0].attachments[0].content, "base64").toString();
  assert.match(ics, /DTSTART;TZID=Europe\/London:20270702T113000/);
  assert.match(ics, /TRIGGER:-PT15M/);
  await run("2027-07-02T10:30Z");
  await run("2027-07-02T11:30Z");
  await run("2027-07-03");
  assert.equal(sent.length, 3);
  assert.equal((await patch({ status: "done" })).status, 200);
  await run("2027-07-04");
  assert.equal(sent.length, 3);
  console.log("Mongo session, schedule, invite, retry, daily reminders and completion passed");
} finally {
  await mongo.db(process.env.MONGO_DB_NAME).dropDatabase();
  await mongo.close();
}

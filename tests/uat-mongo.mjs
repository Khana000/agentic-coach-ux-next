// Only run against a disposable loopback MongoDB. Provider requests are simulated.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import getMongoClient from "../lib/mongodb.ts";
import { POST } from "../app/api/sessions/route.ts";
import { GET } from "../app/api/actions/route.ts";
import { PATCH, POST as sendInvite } from "../app/api/actions/[id]/route.ts";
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
  const sendRequest = async () => request("POST", { updatedAt: (await list())[0].updatedAt });
  const sendParams = { params: { id: saved.id } };
  const origFetch = globalThis.fetch;
  const invitations = [];
  globalThis.fetch = async (url, opts) => {
    assert.equal(url, "https://api.resend.com/emails");
    invitations.push({ payload: JSON.parse(opts.body), key: opts.headers["Idempotency-Key"] });
    return new Response(null, { status: 200 });
  };
  try {
    const ownerAction = await mongo.db(process.env.MONGO_DB_NAME).collection("actions").findOne({});
    const foreign = { ...ownerAction, ownerId: "foreign-owner" };
    delete foreign._id;
    const newId = (await mongo.db(process.env.MONGO_DB_NAME).collection("actions").insertOne(foreign)).insertedId;
    assert.equal((await sendInvite(await sendRequest(), { params: { id: String(newId) } })).status, 404);
    await mongo.db(process.env.MONGO_DB_NAME).collection("actions").deleteOne({ _id: newId });
    assert.equal((await sendInvite(request("POST", {updatedAt: "2000-01-01T00:00:00Z"}), sendParams)).status, 409);
    assert.equal((await sendInvite(await sendRequest(), sendParams)).status, 200);
    assert.equal((await sendInvite(await sendRequest(), sendParams)).status, 200);
    assert.equal((await patch(schedule)).status, 200);
    assert.equal((await sendInvite(await sendRequest(), sendParams)).status, 200);
    assert.equal(invitations.length, 1);
    assert.deepEqual(invitations[0].payload.to, [email]);
    assert.equal(invitations[0].key, saved.id + "-invite-1");
    const immediateIcs = Buffer.from(invitations[0].payload.attachments[0].content, "base64").toString();
    assert.match(immediateIcs, /DTSTART;TZID=Europe\/London:20270702T113000/);
    assert.match(immediateIcs, /TRIGGER:-PT15M/);
    assert.equal((await deliverReminders(new Date("2027-06-02"), globalThis.fetch)).sent, 0);
    assert.equal(invitations.length, 1);
    process.env.DELIVERY_RATE_LIMIT_PER_RECIPIENT = "1";
    assert.equal((await patch({ ...schedule, dueAt: "2027-07-03" })).status, 200);
    assert.equal((await sendInvite(await sendRequest(), sendParams)).status, 429);
    assert.equal(invitations.length, 1);
    delete process.env.DELIVERY_RATE_LIMIT_PER_RECIPIENT;
    assert.equal((await patch(schedule)).status, 200);
    // Reset only the synthetic database fixture for the scheduled retry tests below.
    await mongo.db(process.env.MONGO_DB_NAME).collection("actions").updateOne({ _id: ownerAction._id }, { $unset: { invitedVersion: 1 } });
  } finally {
    globalThis.fetch = origFetch;
  }
  console.log("Explicit invite, ownership, deduplication and London ICS passed");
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

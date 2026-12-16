// Isolated recovery check. Run only with a disposable MongoDB on loopback port 27128.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { GET, POST } from "../app/api/actions/recover/route.ts";
import getMongoClient from "../lib/mongodb.ts";
import { exportedSessionDate, readExportedTranscript } from "../lib/transcript-recovery.ts";

assert.equal(exportedSessionDate("uat-2026-07-01T23-30-00.000Z.txt"), "2026-07-02");
assert.equal(exportedSessionDate("renamed.txt"), "");
assert.deepEqual(readExportedTranscript("[00:00:01] Coach: Example\r\nNext line\r\n[00:00:02] Note: Approved\r\n[00:00:03] You: Yes."), [
  { role: "assistant", content: "Example\nNext line" }, { role: "user", content: "Yes." },
]);
Object.assign(process.env, {
  NODE_ENV: "test", ACCESS_GATE_DISABLED: "true",
  MONGO_DB_CONNECTION_STRING: "mongodb://127.0.0.1:27128", MONGO_DB_NAME: "test_" + randomUUID()
});
const ownerIp = "203.0.113.21", otherIp = "203.0.113.22";
const mongo = await getMongoClient();
const db = mongo.db(process.env.MONGO_DB_NAME);
const request = (method, ip, body, id) => new Request("http://localhost/api/actions/recover" + (id ? "?sessionId=" + id : ""), {
  method, headers: { "x-forwarded-for": ip, "content-type": "application/json" },
  body: body ? JSON.stringify(body) : undefined
});
try {
  const id = new ObjectId();
  const messages = [
    { role: "assistant", content: "First, you will write a meeting agenda by next Friday. Second, you will share it by the following Tuesday. Does this work for you?" },
    { role: "user", content: "Yes, it does." }
  ];
  await db.collection("sessions").insertOne({ _id: id, ownerId: "dev-" + ownerIp, messages, createdAt: new Date("2026-12-16T12:00:00Z") });
  assert.equal((await GET(request("GET", otherIp, null, id))).status, 404);
  const eligible = await GET(request("GET", ownerIp, null, id));
  assert.equal(eligible.status, 200);
  const { plan } = await eligible.json();
  assert.equal(plan.length, 2);
  const noApproval = new ObjectId();
  await db.collection("sessions").insertOne({ _id: noApproval, ownerId: "dev-" + ownerIp, messages: messages.slice(0, 1), createdAt: new Date("2026-12-16T12:00:00Z") });
  assert.equal((await (await GET(request("GET", ownerIp, null, noApproval))).json()).plan.length, 0);
  const reviewed = plan.map((item) => ({ title: item.activity, dueAt: item.dueDate, dueTime: item.time ?? null }));
  const payload = { sessionId: String(id), actions: reviewed, reviewed: true };
  assert.equal((await POST(request("POST", otherIp, payload))).status, 404);
  assert.equal((await POST(request("POST", ownerIp, { ...payload, reviewed: false }))).status, 400);
  assert.equal((await POST(request("POST", ownerIp, { ...payload, actions: [{ title: "Unapproved additional row" }] }))).status, 409);
  assert.equal((await POST(request("POST", ownerIp, payload))).status, 200);
  const action = await db.collection("actions").findOne({ sessionId: String(id) });
  await db.collection("actions").updateOne({ _id: action._id }, { $set: { dueAt: "2027-02-05", status: "done" } });
  assert.equal((await POST(request("POST", ownerIp, payload))).status, 200);
  const kept = await db.collection("actions").findOne({ _id: action._id });
  assert.equal(kept.dueAt, "2027-02-05"); assert.equal(kept.status, "done");
  assert.equal(await db.collection("actions").countDocuments({ sessionId: String(id) }), 2);
  const upload = { sourceHash: "a".repeat(64), actions: reviewed, reviewed: true };
  for (const ip of [ownerIp, ownerIp, otherIp]) assert.equal((await POST(request("POST", ip, upload))).status, 200);
  assert.equal(await db.collection("actions").countDocuments({ sessionId: "transcript:" + upload.sourceHash }), 4);
  assert.equal(await db.collection("actions").countDocuments({ reminderEmail: { $type: "string" } }), 0);
  console.log("Recovery: transcript/dates, absence of assent, ownership, review, retry, edited date/status, import idempotence and no reminders passed");
} finally {
  await db.dropDatabase();
  await mongo.close();
}

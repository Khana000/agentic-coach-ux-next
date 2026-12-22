import { test } from "node:test";
import assert from "node:assert/strict";
import { dispatchScheduledReminders, isReminderWorkerAuthorized } from "../lib/server/scheduled-reminders.ts";
import { GET } from "../app/api/internal/reminders/route.ts";

const from = new Date("2027-01-14T09:00:00.000Z");
const email = "preview-recipient@example.org";
const fixture = (extra = {}) => ({
  _id: "record1", tenantId: "t1", userId: "u1", status: "open", reminderEmail: email,
  reminderJob: { id: "job1", state: "pending", nextAt: from, expiresAt: new Date(+from + 20*3600000), attempts: 0 },
  ...extra
});

function fake(rows) {
  const get = (row, key) => key.split(".").reduce((o, k) => o?.[k], row);
  const matches = (r, filter) => Object.entries(filter).every(([k, v]) => {
    const actual = get(r, k);
    if (v && "$in" in Object(v)) return v.$in.includes(actual);
    if (v && "$lte" in Object(v)) return actual <= v.$lte;
    if (v && "$type" in Object(v)) return typeof actual === v.$type;
    return actual === v;
  });
  const apply = (row, update) => {
    for (const [mode, fields] of Object.entries(update)) for (const [key, value] of Object.entries(fields)) {
      const parts = key.split(".");
      const last = parts.pop();
      const target = parts.reduce((o, k) => o[k], row);
      target[last] = mode === "$inc" ? target[last] + value : value;
    }
  };
  return {
    async findOneAndUpdate(filter, update) {
      const row = rows.find((r) => matches(r, filter));
      if (!row) return null;
      apply(row, update);
      return structuredClone(row);
    },
    async findOne(filter) { return rows.find((r) => matches(r, filter)) ?? null; },
    async updateOne(filter, update) {
      const row = rows.find((r) => matches(r, filter));
      if (row) apply(row, update);
      return { matchedCount: row ? 1 : 0 };
    }
  };
}

test("worker rejects missing, short, wrong and unauthenticated credentials", async () => {
  const secret = "long-ci-only-key-abcdefghijklmnopqrstuvwxyz";
  assert.equal(isReminderWorkerAuthorized("Bearer " + secret, secret), true);
  assert.equal(isReminderWorkerAuthorized("Bearer short", "short"), false);
  assert.equal(isReminderWorkerAuthorized("Bearer " + "z".repeat(secret.length), secret), false);
  assert.equal(isReminderWorkerAuthorized(null, secret), false);
  const req = new Request("http://localhost/api/internal/reminders");
  assert.equal((await GET(req)).status, 404);
});

test("scheduler does not send early and overlapping workers claim only one email", async () => {
  const row = fixture();
  const collection = fake([row]);
  const sends = [];
  const send = async (...args) => { sends.push(args); return new Response(null, { status: 200 }); };
  const run = (now) => dispatchScheduledReminders({ collection, send, previewRecipient: email, now: () => now });
  assert.equal((await run(new Date(+from - 1))).claimed, 0);
  const results = await Promise.all([run(from), run(from), run(from)]);
  assert.equal(results.reduce((n, r) => n + r.sent, 0), 1);
  assert.deepEqual(sends, [[email, "job1"]]);
  assert.equal((await run(new Date(+from + 60_000))).sent, 0);
});

test("ambiguous provider failure is retried with the same idempotency key", async () => {
  const row = fixture();
  const collection = fake([row]);
  const ids = [];
  const send = async (_email, id) => {
    ids.push(id);
    if (ids.length === 1) throw new Error("ambiguous network timeout");
    return new Response(null, { status: 200 });
  };
  const run = (now) => dispatchScheduledReminders({ collection, send, previewRecipient: email, now: () => now });
  assert.equal((await run(from)).retry, 1);
  assert.equal((await run(new Date(+from + 120_000))).sent, 1);
  assert.deepEqual(ids, ["job1", "job1"]);
});

test("completed, unarmed, unauthorized recipients and expired reminders do not send", async () => {
  const rows = [
    fixture({ _id: "completed", status: "done" }),
    fixture({ _id: "unarmed", reminderJob: null }),
    fixture({ _id: "recipient", reminderEmail: "other@example.org" }),
    fixture({ _id: "expired", reminderJob: { ...fixture().reminderJob, expiresAt: from } })
  ];
  const result = await dispatchScheduledReminders({ collection: fake(rows), previewRecipient: email,
    now: () => from, send: () => { assert.fail("must not send"); } });
  assert.equal(result.failed, 2);
});

test("if the action changes after claim, lease recheck prevents delivery", async () => {
  const row = fixture();
  const collection = fake([row]);
  const findOne = collection.findOne;
  collection.findOne = async (filter) => {
    row.reminderJob = null;
    return findOne(filter);
  };
  const result = await dispatchScheduledReminders({ collection, previewRecipient: email, now: () => from,
    send: () => { assert.fail("must not send"); } });
  assert.deepEqual(result, { claimed: 1, sent: 0, failed: 0, retry: 0 });
});

test("isolated prefix applies only outside production and invalid settings do not activate a worker collection", async () => {
  const { coachingCollection, getReminderPreviewPrefix } = await import("../lib/server/preview-collections.ts");
  const old = { env: process.env.VERCEL_ENV, prefix: process.env.SCHEDULED_REMINDERS_COLLECTION_PREFIX };
  try {
    process.env.VERCEL_ENV = "preview";
    process.env.SCHEDULED_REMINDERS_COLLECTION_PREFIX = "uat_phase6_fixture";
    assert.equal(coachingCollection("actions"), "uat_phase6_fixture_actions");
    assert.equal(coachingCollection("sessions"), "uat_phase6_fixture_sessions");
    process.env.VERCEL_ENV = "production";
    assert.equal(getReminderPreviewPrefix(), null);
    assert.equal(coachingCollection("actions"), "actions");
    process.env.VERCEL_ENV = "preview";
    process.env.SCHEDULED_REMINDERS_COLLECTION_PREFIX = "actions";
    assert.equal(getReminderPreviewPrefix(), null);
  } finally {
    for (const [key, val] of [["VERCEL_ENV", old.env], ["SCHEDULED_REMINDERS_COLLECTION_PREFIX", old.prefix]]) {
      if (val === undefined) delete process.env[key]; else process.env[key] = val;
    }
  }
});

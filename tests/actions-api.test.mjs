// Run with: npm run test:boundary
import { test } from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { __setMongoClientForTests } from "../lib/mongodb.ts";
import { GET as listSessions, POST as createSession } from "../app/api/sessions/route.ts";
import { GET as listActions } from "../app/api/actions/route.ts";
import { PATCH as updateAction } from "../app/api/actions/[id]/route.ts";
import { claimDueReminders, completeClaimedReminder, failClaimedReminder } from "../lib/server/action-storage.ts";

process.env.ACCESS_GATE_DISABLED = "true";
if (process.env.NODE_ENV === "production") {
  process.env.NODE_ENV = "test";
}

const secretUri = "mongodb+srv://coach:super-secret-password@cluster.example.net/coaching";

const createFakeMongo = ({ failActions = false } = {}) => {
  const buckets = new Map();
  const make = (name) => {
    const docs = [];
    const matches = (doc, query) => {
      if (!query) return true;
      if (query.tenantId && doc.tenantId !== query.tenantId) return false;
      if (query.userId && doc.userId !== query.userId) return false;
      if (query.ownerId && doc.ownerId !== query.ownerId) return false;
      if (query.sessionId && doc.sessionId !== query.sessionId) return false;
      if (query._id && String(doc._id) !== String(query._id)) return false;
      if (query.status && doc.status !== query.status) return false;
      if (query.reminderSentAt === null && doc.reminderSentAt != null) return false;
      if (query.reminderEmail?.$type === "string" && typeof doc.reminderEmail !== "string") return false;
      if (query.reminderEmail?.$ne === "" && doc.reminderEmail === "") return false;
      if (query.reminderAt?.$lte && (!(doc.reminderAt instanceof Date) || doc.reminderAt > query.reminderAt.$lte)) return false;
      if (Array.isArray(query.$or)) {
        const orMatch = query.$or.some((part) => {
          if (part.reminderLeaseUntil === null) return doc.reminderLeaseUntil == null;
          if (part.reminderLeaseUntil?.$exists === false) return doc.reminderLeaseUntil === undefined;
          if (part.reminderLeaseUntil?.$lte) return doc.reminderLeaseUntil instanceof Date && doc.reminderLeaseUntil <= part.reminderLeaseUntil.$lte;
          return false;
        });
        if (!orMatch) return false;
      }
      return true;
    };
    return {
      async insertOne(doc) {
        if (failActions && name === "actions") {
          throw new Error(`connect ECONNREFUSED ${secretUri}`);
        }
        const _id = doc._id ?? new ObjectId();
        docs.push({ ...doc, _id });
        return { insertedId: _id };
      },
      find(query) {
        let rows = docs.filter((doc) => matches(doc, query));
        const chain = {
          sort(spec) {
            const key = Object.keys(spec)[0];
            const dir = spec[key];
            rows = rows.slice().sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * dir);
            return chain;
          },
          limit(count) {
            rows = rows.slice(0, count);
            return chain;
          },
          async toArray() {
            return rows.map((row) => ({ ...row }));
          }
        };
        return chain;
      },
      async findOne(query) {
        const found = docs.find((doc) => matches(doc, query));
        return found ? { ...found } : null;
      },
      async updateOne(query, update) {
        const doc = docs.find((item) => matches(item, query));
        if (!doc) return { matchedCount: 0 };
        Object.assign(doc, update.$set ?? {});
        return { matchedCount: 1 };
      },
      async findOneAndUpdate(query, update) {
        const doc = docs.find((item) => matches(item, query));
        if (!doc) return null;
        Object.assign(doc, update.$set ?? {});
        return { ...doc };
      },
      async deleteOne(query) {
        const index = docs.findIndex((doc) => matches(doc, query));
        if (index < 0) return { deletedCount: 0 };
        docs.splice(index, 1);
        return { deletedCount: 1 };
      }
    };
  };
  return {
    db() {
      return {
        collection(name) {
          if (!buckets.has(name)) buckets.set(name, make(name));
          return buckets.get(name);
        }
      };
    }
  };
};

const request = (url, { method = "GET", ip = "203.0.113.10", json } = {}) =>
  new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": ip
    },
    body: json === undefined ? undefined : JSON.stringify(json)
  });

const sampleMessages = [
  { role: "assistant", content: "Welcome. What outcome would make this coaching session most valuable for you today?" },
  { role: "user", content: "I want to lead the Monday meeting with a clearer ask." }
];

const saveBody = (extra = {}) => ({
  messages: sampleMessages,
  context: "leadership",
  style: "text",
  coachGender: "male",
  planConfirmed: true,
  plan: [
    { id: "a1", activity: "Send the agenda the day before", dueDate: "2026-12-16", time: null, durationMinutes: null },
    { id: "a2", activity: "Draft the opening line", dueDate: "2026-12-18", time: null, durationMinutes: null }
  ],
  ...extra
});

test("saving a session stores its agreed actions for that coachee only", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    const created = await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    assert.equal(created.status, 200);
    const saved = await created.json();

    const listed = await listActions(request("http://localhost/api/actions"));
    assert.equal(listed.status, 200);
    const body = await listed.json();
    assert.equal(body.actions.length, 2);
    assert.equal(body.actions[0].ownerId, undefined);
    assert.equal(body.actions[0].sessionId, saved.id);
    assert.equal(body.actions[0].status, "open");
    assert.equal(body.actions[0].completedAt, null);
    const titles = body.actions.map((action) => action.title).sort();
    assert.deepEqual(titles, ["Draft the opening line", "Send the agenda the day before"]);

    const stranger = await listActions(request("http://localhost/api/actions", { ip: "203.0.113.99" }));
    const strangerBody = await stranger.json();
    assert.equal(strangerBody.actions.length, 0);

    const unconfirmed = await createSession(
      request("http://localhost/api/sessions", {
        method: "POST",
        json: saveBody({ planConfirmed: false, actionHubItems: ["Book the Monday 1:1"], actionDueDates: { "Book the Monday 1:1": "2026-12-20" } })
      })
    );
    assert.equal(unconfirmed.status, 200);
    const afterHub = await listActions(request("http://localhost/api/actions"));
    const hubBody = await afterHub.json();
    assert.equal(hubBody.actions.some((action) => action.title === "Book the Monday 1:1" && action.dueAt === "2026-12-20"), true);
  } finally {
    __setMongoClientForTests(null);
  }
});

test("an action can be marked done and reopened by its owner", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    const listed = await listActions(request("http://localhost/api/actions"));
    const { actions } = await listed.json();
    const target = actions.find((action) => action.title === "Send the agenda the day before");

    const bad = await updateAction(request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { status: "completed" } }), {
      params: { id: target.id }
    });
    assert.equal(bad.status, 400);

    const invalid = await updateAction(request("http://localhost/api/actions/not-an-id", { method: "PATCH", json: { status: "done" } }), {
      params: { id: "not-an-id" }
    });
    assert.equal(invalid.status, 400);

    const stranger = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", ip: "203.0.113.99", json: { status: "done" } }),
      { params: { id: target.id } }
    );
    assert.equal(stranger.status, 404);

    const done = await updateAction(request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { status: "done" } }), {
      params: { id: target.id }
    });
    assert.equal(done.status, 200);
    const doneBody = await done.json();
    assert.equal(doneBody.action.status, "done");
    assert.equal(typeof doneBody.action.completedAt, "string");
    assert.equal(doneBody.action.ownerId, undefined);

    const reopened = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { status: "open" } }),
      { params: { id: target.id } }
    );
    assert.equal(reopened.status, 200);
    const openBody = await reopened.json();
    assert.equal(openBody.action.status, "open");
    assert.equal(openBody.action.completedAt, null);
  } finally {
    __setMongoClientForTests(null);
  }
});

test("action storage failures are logged without the connection string and do not pretend the session was saved", async () => {
  process.env.MONGO_DB_CONNECTION_STRING = secretUri;
  const logs = [];
  const original = console.error;
  console.error = (...args) => {
    logs.push(args.map((part) => String(part)).join(" "));
  };
  __setMongoClientForTests(createFakeMongo({ failActions: true }));
  try {
    const created = await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    assert.equal(created.status, 503);
    const body = await created.json();
    assert.equal(body.error, "Action storage is temporarily unavailable.");
    assert.equal(body.id, undefined);
    assert.equal(JSON.stringify(body).includes("super-secret-password"), false);

    const listed = await listActions(request("http://localhost/api/actions"));
    assert.equal(listed.status, 200);
    const listBody = await listed.json();
    assert.equal(listBody.actions.length, 0);

    const logged = logs.join("\n");
    assert.match(logged, /\[actions\] save failed:/);
    assert.equal(logged.includes("super-secret-password"), false);
    assert.equal(logged.includes("cluster.example.net"), false);
    assert.match(logged, /mongodb:\/\/\[redacted\]/);
  } finally {
    console.error = original;
    delete process.env.MONGO_DB_CONNECTION_STRING;
    __setMongoClientForTests(null);
  }
});

test("a lost database connection is a 503 for the actions list and update, with the secret redacted", async () => {
  process.env.MONGO_DB_CONNECTION_STRING = secretUri;
  const logs = [];
  const original = console.error;
  console.error = (...args) => {
    logs.push(args.map((part) => String(part)).join(" "));
  };
  __setMongoClientForTests(null, new Error(`connect ECONNREFUSED ${secretUri}`));
  try {
    const listed = await listActions(request("http://localhost/api/actions"));
    assert.equal(listed.status, 503);
    const listBody = await listed.json();
    assert.equal(listBody.error, "Action storage is temporarily unavailable.");
    assert.equal(listBody.actions, undefined);

    const updated = await updateAction(
      request("http://localhost/api/actions/507f1f77bcf86cd799439011", { method: "PATCH", json: { status: "done" } }),
      { params: { id: "507f1f77bcf86cd799439011" } }
    );
    assert.equal(updated.status, 503);
    const updateBody = await updated.json();
    assert.equal(updateBody.action, undefined);
    assert.equal(JSON.stringify(updateBody).includes("super-secret-password"), false);

    const logged = logs.join("\n");
    assert.match(logged, /\[actions\] list failed:/);
    assert.match(logged, /\[actions\] update failed:/);
    assert.equal(logged.includes("super-secret-password"), false);
    assert.match(logged, /mongodb:\/\/\[redacted\]/);
  } finally {
    console.error = original;
    delete process.env.MONGO_DB_CONNECTION_STRING;
    __setMongoClientForTests(null);
  }
});

test("a failed action save rolls the session back", async () => {
  __setMongoClientForTests(createFakeMongo({ failActions: true }));
  try {
    const created = await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    assert.equal(created.status, 503);
    const listed = await listSessions(request("http://localhost/api/sessions"));
    assert.equal(listed.status, 200);
    const body = await listed.json();
    assert.equal(body.sessions.length, 0);
  } finally {
    __setMongoClientForTests(null);
  }
});


test("an action due date is durable, isolated and survives a fresh list", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    const first = await listActions(request("http://localhost/api/actions"));
    const { actions } = await first.json();
    const target = actions.find((action) => action.title === "Send the agenda the day before");

    const edited = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { dueAt: "2027-01-15" } }),
      { params: { id: target.id } }
    );
    assert.equal(edited.status, 200);
    const editedBody = await edited.json();
    assert.equal(editedBody.action.dueAt, "2027-01-15");

    const reloaded = await listActions(request("http://localhost/api/actions"));
    const reloadBody = await reloaded.json();
    assert.equal(reloadBody.actions.find((action) => action.id === target.id).dueAt, "2027-01-15");

    const stranger = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", ip: "203.0.113.99", json: { dueAt: "2027-02-01" } }),
      { params: { id: target.id } }
    );
    assert.equal(stranger.status, 404);

    const afterStranger = await listActions(request("http://localhost/api/actions"));
    const afterBody = await afterStranger.json();
    assert.equal(afterBody.actions.find((action) => action.id === target.id).dueAt, "2027-01-15");

    const invalid = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { dueAt: "15/01/2027" } }),
      { params: { id: target.id } }
    );
    assert.equal(invalid.status, 400);
  } finally {
    __setMongoClientForTests(null);
  }
});

test("saving the same session actions twice is idempotent", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    const created = await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    assert.equal(created.status, 200);
    const saved = await created.json();
    const { saveSessionActions } = await import("../lib/server/action-storage.ts");
    const identity = { tenantId: "default", userId: "ip:203.0.113.10", role: "USER" };
    await saveSessionActions(identity, saved.id, [
      { title: "Send the agenda the day before", dueAt: "2026-12-16" },
      { title: "Draft the opening line", dueAt: "2026-12-18" }
    ]);
    const listed = await listActions(request("http://localhost/api/actions"));
    const body = await listed.json();
    assert.equal(body.actions.length, 2);
  } finally {
    __setMongoClientForTests(null);
  }
});

test("reminder settings are durable, editable, clearable and owner scoped", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    const listed = await listActions(request("http://localhost/api/actions"));
    const { actions } = await listed.json();
    const target = actions[0];
    const reminderAt = "2027-01-14T09:00:00.000Z";

    const saved = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, {
        method: "PATCH",
        json: { reminderEmail: "CoachEE@Example.com", reminderAt }
      }),
      { params: { id: target.id } }
    );
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.action.reminderEmail, "coachee@example.com");
    assert.equal(savedBody.action.reminderAt, reminderAt);

    const reloaded = await listActions(request("http://localhost/api/actions"));
    const reloadBody = await reloaded.json();
    const persisted = reloadBody.actions.find((action) => action.id === target.id);
    assert.equal(persisted.reminderEmail, "coachee@example.com");
    assert.equal(persisted.reminderAt, reminderAt);

    const stranger = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, {
        method: "PATCH", ip: "203.0.113.99", json: { reminderAt: "2027-01-10T09:00:00.000Z" }
      }),
      { params: { id: target.id } }
    );
    assert.equal(stranger.status, 404);

    const invalidEmail = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { reminderEmail: "not-email" } }),
      { params: { id: target.id } }
    );
    assert.equal(invalidEmail.status, 400);

    const invalidTime = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { reminderAt: "tomorrow" } }),
      { params: { id: target.id } }
    );
    assert.equal(invalidTime.status, 400);

    const cleared = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { reminderEmail: null, reminderAt: null } }),
      { params: { id: target.id } }
    );
    assert.equal(cleared.status, 200);
    const clearedBody = await cleared.json();
    assert.equal(clearedBody.action.reminderEmail, null);
    assert.equal(clearedBody.action.reminderAt, null);
  } finally {
    __setMongoClientForTests(null);
  }
});

test("scheduled reminders claim only due open unsent actions and do not double claim", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    const listed = await listActions(request("http://localhost/api/actions"));
    const { actions } = await listed.json();
    const due = actions[0];
    const future = actions[1];
    await updateAction(request(`http://localhost/api/actions/${due.id}`, { method: "PATCH", json: {
      reminderEmail: "due@example.com", reminderAt: "2027-01-10T09:00:00.000Z"
    }}), { params: { id: due.id } });
    await updateAction(request(`http://localhost/api/actions/${future.id}`, { method: "PATCH", json: {
      reminderEmail: "future@example.com", reminderAt: "2027-01-12T09:00:00.000Z"
    }}), { params: { id: future.id } });

    const now = new Date("2027-01-11T09:00:00.000Z");
    const first = await claimDueReminders(now);
    assert.equal(first.length, 1);
    assert.equal(first[0].reminderEmail, "due@example.com");
    const concurrent = await claimDueReminders(now);
    assert.equal(concurrent.length, 0);

    await completeClaimedReminder(first[0].id, now);
    const afterSuccess = await claimDueReminders(new Date("2027-01-11T10:00:00.000Z"));
    assert.equal(afterSuccess.length, 0);
  } finally { __setMongoClientForTests(null); }
});

test("failed scheduled reminder releases its lease for retry", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    const listed = await listActions(request("http://localhost/api/actions"));
    const { actions } = await listed.json();
    const target = actions[0];
    await updateAction(request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: {
      reminderEmail: "retry@example.com", reminderAt: "2027-01-10T09:00:00.000Z"
    }}), { params: { id: target.id } });
    const now = new Date("2027-01-11T09:00:00.000Z");
    const first = await claimDueReminders(now);
    assert.equal(first.length, 1);
    await failClaimedReminder(first[0].id, "delivery_503", now);
    const retry = await claimDueReminders(new Date("2027-01-11T09:01:00.000Z"));
    assert.equal(retry.length, 1);
    assert.equal(retry[0].id, first[0].id);
  } finally { __setMongoClientForTests(null); }
});

test("completed actions are not claimed for scheduled reminders", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    const listed = await listActions(request("http://localhost/api/actions"));
    const { actions } = await listed.json();
    const target = actions[0];
    await updateAction(request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: {
      reminderEmail: "done@example.com", reminderAt: "2027-01-10T09:00:00.000Z", status: "done"
    }}), { params: { id: target.id } });
    assert.equal((await claimDueReminders(new Date("2027-01-11T09:00:00.000Z"))).length, 0);
  } finally { __setMongoClientForTests(null); }
});

test("UAT regression: TED-talk plan transfers exactly once and remains durable through Action Hub edits", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    const tedPlan = saveBody({
      planConfirmed: true,
      plan: [
        { id: "ted-1", activity: "Draft an outline of the talk focusing on the readiness wheel", dueDate: "2027-01-31", time: null, durationMinutes: null },
        { id: "ted-2", activity: "Practise the draft with a trusted colleague and get feedback", dueDate: "2027-02-15", time: null, durationMinutes: null },
        { id: "ted-3", activity: "Complete a full run-through to build confidence", dueDate: "2027-03-01", time: null, durationMinutes: null }
      ]
    });
    const created = await createSession(request("http://localhost/api/sessions", { method: "POST", json: tedPlan }));
    assert.equal(created.status, 200);
    const session = await created.json();
    let listed = await listActions(request("http://localhost/api/actions"));
    let body = await listed.json();
    assert.equal(body.actions.length, 3);
    assert.equal(body.actions.every((a) => a.sessionId === session.id && a.status === "open"), true);
    const expected = ["Draft an outline of the talk focusing on the readiness wheel","Practise the draft with a trusted colleague and get feedback","Complete a full run-through to build confidence"].sort();
    assert.deepEqual(body.actions.map((a) => a.title).sort(), expected);
    const { saveSessionActions } = await import("../lib/server/action-storage.ts");
    const identity = { tenantId: "default", userId: "ip:203.0.113.10", role: "USER" };
    await saveSessionActions(identity, session.id, tedPlan.plan.map((a) => ({ title: a.activity, dueAt: a.dueDate })));
    listed = await listActions(request("http://localhost/api/actions")); body = await listed.json();
    assert.equal(body.actions.length, 3);
    const draft = body.actions.find((a) => a.title.startsWith("Draft an outline"));
    assert.equal((await updateAction(request("http://localhost/api/actions/" + draft.id, { method: "PATCH", json: { dueAt: "2027-02-02" } }), { params: { id: draft.id } })).status, 200);
    const rehearsal = body.actions.find((a) => a.title.startsWith("Complete a full run-through"));
    assert.equal((await updateAction(request("http://localhost/api/actions/" + rehearsal.id, { method: "PATCH", json: { status: "done" } }), { params: { id: rehearsal.id } })).status, 200);
    const freshBody = await (await listActions(request("http://localhost/api/actions"))).json();
    assert.equal(freshBody.actions.find((a) => a.id === draft.id).dueAt, "2027-02-02");
    assert.equal(freshBody.actions.find((a) => a.id === rehearsal.id).status, "done");
    const strangerBody = await (await listActions(request("http://localhost/api/actions", { ip: "203.0.113.99" }))).json();
    assert.equal(strangerBody.actions.length, 0);
  } finally { __setMongoClientForTests(null); }
});

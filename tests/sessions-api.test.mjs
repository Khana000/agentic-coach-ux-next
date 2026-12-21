// Run with: npm run test:boundary
import { test } from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { __setMongoClientForTests } from "../lib/mongodb.ts";
import { GET as listSessions, POST as createSession } from "../app/api/sessions/route.ts";
import { DELETE as deleteSession, GET as getSession } from "../app/api/sessions/[id]/route.ts";

process.env.ACCESS_GATE_DISABLED = "true";
if (process.env.NODE_ENV === "production") {
  process.env.NODE_ENV = "test";
}

const secretUri = "mongodb+srv://coach:super-secret-password@cluster.example.net/coaching";

const createFakeMongo = () => {
  const docs = [];
  const matches = (doc, query) => {
    if (query.tenantId && doc.tenantId !== query.tenantId) return false;\n      if (query.userId && doc.userId !== query.userId) return false;\n      if (query.ownerId && doc.ownerId !== query.ownerId) return false;
    if (query._id && !doc._id.equals(query._id)) return false;
    return true;
  };
  const collection = {
    async insertOne(doc) {
      const _id = new ObjectId();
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
          return rows;
        }
      };
      return chain;
    },
    async findOne(query) {
      return docs.find((doc) => matches(doc, query)) ?? null;
    },
    async deleteOne(query) {
      const index = docs.findIndex((doc) => matches(doc, query));
      if (index < 0) return { deletedCount: 0 };
      docs.splice(index, 1);
      return { deletedCount: 1 };
    }
  };
  return {
    db() {
      return { collection() { return collection; } };
    }
  };
};

const bodyOf = (messages, extra = {}) => ({
  messages,
  context: "leadership",
  style: "text",
  coachGender: "male",
  ...extra
});

const sampleMessages = [
  { role: "assistant", content: "Welcome. What outcome would make this coaching session most valuable for you today?" },
  { role: "user", content: "I want to lead the Monday meeting with a clearer ask." }
];

const request = (url, { method = "GET", ip = "203.0.113.10", json } = {}) =>
  new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": ip
    },
    body: json === undefined ? undefined : JSON.stringify(json)
  });

test("session routes save, list and reopen a session for the same coachee only", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    const created = await createSession(
      request("http://localhost/api/sessions", {
        method: "POST",
        json: bodyOf(sampleMessages, {
          plan: [{ id: "a1", activity: "Send the agenda the day before", dueDate: "2026-12-14", time: null, durationMinutes: null }]
        })
      })
    );
    assert.equal(created.status, 200);
    const saved = await created.json();
    assert.match(saved.id, /^[a-f0-9]{24}$/);
    assert.equal(saved.ownerId, undefined);
    assert.equal(saved.messages.length, 2);
    assert.equal(saved.summary.actions[0].title, "Send the agenda the day before");
    assert.equal(saved.plan[0].dueDate, "2026-12-14");

    const listed = await listSessions(request("http://localhost/api/sessions?limit=20"));
    assert.equal(listed.status, 200);
    const listBody = await listed.json();
    assert.equal(listBody.sessions.length, 1);
    assert.equal(listBody.sessions[0].id, saved.id);
    assert.equal(listBody.sessions[0].title, "I want to lead the Monday meeting with a clearer ask.");
    assert.equal(listBody.sessions[0].messages, undefined);
    assert.equal(listBody.warning, undefined);

    const opened = await getSession(request(`http://localhost/api/sessions/${saved.id}`), { params: { id: saved.id } });
    assert.equal(opened.status, 200);
    const full = await opened.json();
    assert.equal(full.messages[1].content, sampleMessages[1].content);
    assert.equal(full.plan[0].activity, "Send the agenda the day before");

    const stranger = await getSession(request(`http://localhost/api/sessions/${saved.id}`, { ip: "203.0.113.99" }), {
      params: { id: saved.id }
    });
    assert.equal(stranger.status, 404);

    const removed = await deleteSession(request(`http://localhost/api/sessions/${saved.id}`, { method: "DELETE" }), {
      params: { id: saved.id }
    });
    assert.equal(removed.status, 200);
    const afterDelete = await getSession(request(`http://localhost/api/sessions/${saved.id}`), { params: { id: saved.id } });
    assert.equal(afterDelete.status, 404);
  } finally {
    __setMongoClientForTests(null);
  }
});

test("storage failures are logged and are not reported as a saved session", async () => {
  process.env.MONGO_DB_CONNECTION_STRING = secretUri;
  const logs = [];
  const original = console.error;
  console.error = (...args) => {
    logs.push(args.map((part) => String(part)).join(" "));
  };
  __setMongoClientForTests(null, new Error(`connect ECONNREFUSED ${secretUri}`));
  try {
    const created = await createSession(
      request("http://localhost/api/sessions", { method: "POST", json: bodyOf(sampleMessages) })
    );
    assert.equal(created.status, 503);
    const body = await created.json();
    assert.equal(body.error, "Session storage is temporarily unavailable.");
    assert.equal(body.id, undefined);
    assert.equal(body.warning, undefined);
    assert.equal(JSON.stringify(body).includes("fallback-"), false);
    assert.equal(JSON.stringify(body).includes("super-secret-password"), false);

    const listed = await listSessions(request("http://localhost/api/sessions"));
    assert.equal(listed.status, 503);
    const listBody = await listed.json();
    assert.equal(listBody.sessions, undefined);
    assert.equal(listBody.error, "Session storage is temporarily unavailable.");

    const invalid = await deleteSession(request("http://localhost/api/sessions/fallback-123", { method: "DELETE" }), {
      params: { id: "fallback-123" }
    });
    assert.equal(invalid.status, 400);

    const logged = logs.join("\n");
    assert.match(logged, /\[sessions\] save failed:/);
    assert.match(logged, /\[sessions\] list failed:/);
    assert.equal(logged.includes("super-secret-password"), false);
    assert.equal(logged.includes("cluster.example.net"), false);
    assert.match(logged, /mongodb:\/\/\[redacted\]/);
  } finally {
    console.error = original;
    delete process.env.MONGO_DB_CONNECTION_STRING;
    __setMongoClientForTests(null);
  }
});

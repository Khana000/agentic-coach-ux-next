import { test } from "node:test";
import assert from "node:assert/strict";
import { __setMongoClientForTests } from "../lib/mongodb.ts";
import { GET, POST } from "../app/api/access/session/route.ts";

process.env.ACCESS_GATE_DISABLED = "true";
if (process.env.NODE_ENV === "production") process.env.NODE_ENV = "test";

const createFakeMongo = () => {
  const docs = [];
  const matches = (doc, query) => {
    if (query.tenantId && doc.tenantId !== query.tenantId) return false;
    if (query.userId && doc.userId !== query.userId) return false;
    if (query.sessionsUsed?.$lt !== undefined && !(Number(doc.sessionsUsed ?? 0) < query.sessionsUsed.$lt)) return false;
    return true;
  };
  const collection = {
    async findOne(query) { return docs.find((doc) => matches(doc, query)) ?? null; },
    async insertOne(doc) { docs.push({ ...doc }); return { insertedId: docs.length }; },
    async findOneAndUpdate(query, update) {
      const doc = docs.find((item) => matches(item, query));
      if (!doc) return null;
      if (update.$inc?.sessionsUsed) doc.sessionsUsed = Number(doc.sessionsUsed ?? 0) + update.$inc.sessionsUsed;
      Object.assign(doc, update.$set ?? {});
      return { ...doc };
    }
  };
  return { db() { return { collection() { return collection; } }; } };
};

const request = (method = "GET") => new Request("http://localhost/api/access/session", {
  method,
  headers: { "x-forwarded-for": "203.0.113.50" }
});

test("Phase 2 UAT: login/status checks do not consume coaching allowance", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    const first = await GET(request());
    const second = await GET(request());
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(await first.json(), { sessionsLimit: 2, sessionsUsed: 0, sessionsRemaining: 2 });
    assert.deepEqual(await second.json(), { sessionsLimit: 2, sessionsUsed: 0, sessionsRemaining: 2 });
  } finally { __setMongoClientForTests(null); }
});

test("Phase 2 UAT: first two Start Coaching claims pass and third is blocked", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    const one = await POST(request("POST"));
    assert.equal(one.status, 200);
    assert.deepEqual(await one.json(), { allowed: true, sessionsLimit: 2, sessionsUsed: 1, sessionsRemaining: 1 });

    const afterRefresh = await GET(request());
    assert.deepEqual(await afterRefresh.json(), { sessionsLimit: 2, sessionsUsed: 1, sessionsRemaining: 1 });

    const two = await POST(request("POST"));
    assert.equal(two.status, 200);
    assert.deepEqual(await two.json(), { allowed: true, sessionsLimit: 2, sessionsUsed: 2, sessionsRemaining: 0 });

    const three = await POST(request("POST"));
    assert.equal(three.status, 403);
    const blocked = await three.json();
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.code, "session_limit_reached");
    assert.equal(blocked.sessionsRemaining, 0);
  } finally { __setMongoClientForTests(null); }
});

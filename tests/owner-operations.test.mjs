import assert from "node:assert/strict";
import test from "node:test";
import { createAccessToken, verifyAccessToken, hasOwnerAccess, getAccessFromRequest, ownerOperationsConfigured } from "../lib/server/access.ts";
import { GET as accessStatus } from "../app/api/access/route.ts";
import { measureOperation, weeklyOperations } from "../lib/server/operations.ts";
import { __setMongoClientForTests } from "../lib/mongodb.ts";

const ownerCode = "isolated-ops-test-strong-admin-key-1";
const cookieSecret = "isolated-ops-test-signing-only-key-2";
const customerCode = "local-customer-code";

const config = () => {
  process.env.ACCESS_COOKIE_SECRET = cookieSecret;
  process.env.OWNER_ADMIN_ACCESS_CODE = ownerCode;
  process.env.BETA_ACCESS_CODES = customerCode;
  process.env.PERSONAL_ACCESS_CODE = "old-personal-code";
  delete process.env.ACCESS_GATE_DISABLED;
};
const req = (token, extra = {}) => new Request("https://test.example/api/access", {
  headers: { cookie: "ac_access=" + token, ...extra },
});

test("the owner grant comes from a dedicated credential and rotating it revokes old owner access", async () => {
  config();
  const owner = createAccessToken(ownerCode).token;
  const customer = createAccessToken(customerCode).token;
  const oldPersonal = createAccessToken("old-personal-code").token;
  assert.equal((await (await accessStatus(req(owner))).json()).owner, true);
  assert.equal((await (await accessStatus(req(customer, { "x-owner": "true" }))).json()).owner, false);
  assert.equal((await (await accessStatus(req(oldPersonal))).json()).owner, false);
  assert.equal(getAccessFromRequest(req("%")), null);
  process.env.OWNER_ADMIN_ACCESS_CODE = ownerCode + "-rotated";
  assert.equal(hasOwnerAccess(verifyAccessToken(owner)), false);
  delete process.env.OWNER_ADMIN_ACCESS_CODE;
  assert.equal(ownerOperationsConfigured(), false);
  assert.equal(hasOwnerAccess(verifyAccessToken(owner)), false);
});

test("a duplicate or weak owner code cannot grant Operations access", () => {
  config();
  process.env.BETA_ACCESS_CODES = customerCode + "," + ownerCode;
  assert.equal(ownerOperationsConfigured(), false);
  assert.equal(hasOwnerAccess(verifyAccessToken(createAccessToken(ownerCode).token)), false);
  process.env.OWNER_ADMIN_ACCESS_CODE = customerCode;
  assert.equal(ownerOperationsConfigured(), false);
});

test("anonymous daily rollups separate owner tests and classify request outcomes", async () => {
  config();
  const counters = new Map();
  const mock = {
    updateOne: async ({ _id }, update) => {
      const record = counters.get(_id) ?? { _id, ...update.$setOnInsert };
      for (const [key, value] of Object.entries(update.$inc)) record[key] = (record[key] || 0) + value;
      counters.set(_id, record);
    },
    find: () => ({ limit: () => ({ toArray: async () => [...counters.values()] }) }),
  };
  __setMongoClientForTests({ db: () => ({ collection: (name) => {
    assert.equal(name, "coaching_operations_daily_v1");
    return mock;
  } }) });
  try {
    const customer = req(createAccessToken(customerCode).token);
    const owner = req(createAccessToken(ownerCode).token);
    assert.equal((await measureOperation("text", customer, () => Promise.resolve(new Response("synthetic content")))).status, 200);
    assert.equal((await measureOperation("calendar", owner, () => Promise.resolve(new Response("synthetic optional details", { status: 503 })))).status, 503);
    assert.equal((await measureOperation("calendar", owner, () => Promise.resolve(new Response("", { status: 404 })))).status, 404);
    assert.equal(JSON.stringify([...counters.values()]).includes("synthetic"), false);
    const weekly = await weeklyOperations();
    assert.equal(weekly.rows[0].metrics.find((row) => row.operation === "text").succeeded, 1);
    const cal = weekly.rows[1].metrics.find((row) => row.operation === "calendar");
    assert.deepEqual([cal.requests, cal.failed, cal.declined], [2, 1, 1]);
  } finally {
    __setMongoClientForTests(null);
  }
});

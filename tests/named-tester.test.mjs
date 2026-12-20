import assert from "node:assert/strict";
import test from "node:test";
import { __setMongoClientForTests } from "../lib/mongodb.ts";
import { findTester, redeemTester, testerById } from "../lib/server/tester-access.ts";
import { createAccessToken, hasOwnerAccess, verifyAccessToken } from "../lib/server/access.ts";

test("named tester matches an exact code, never gets owner access, and is disabled in production", () => {
  const saved = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "preview";
  process.env.ACCESS_COOKIE_SECRET = "synthetic-long-access-secret-used-for-module-test";
  const id = "a".repeat(32);
  process.env.NAMED_TESTER_CODES = JSON.stringify([{ id, code: "UnitQA-0001", name: "Tester Fixture" }]);
  assert.equal(findTester("UnitQA-0001")?.name, "Tester Fixture");
  assert.equal(findTester("unitqa-0001"), undefined);
  const one = verifyAccessToken(createAccessToken("", id).token);
  const two = verifyAccessToken(createAccessToken("", id).token);
  assert.equal(one.sid, two.sid);
  assert.equal(testerById(one.testerId)?.name, "Tester Fixture");
  assert.equal(hasOwnerAccess(one), false);
  process.env.VERCEL_ENV = "production";
  assert.equal(findTester("UnitQA-0001"), undefined);
  if (saved === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = saved;
});

test("atomic database filter allows only two redemptions per tester", async () => {
  const map = new Map();
  const col = {
    async updateOne(query, update, options) {
      assert.equal(options.upsert,true);
      if (!map.has(query._id)) map.set(query._id, update.$setOnInsert.used);
    },
    async findOneAndUpdate(query, update) {
      assert.equal(query.used.$lt,2);
      const current = map.get(query._id);
      if (current >= query.used.$lt) return null;
      map.set(query._id, current + update.$inc.used);
      return { used: map.get(query._id) };
    },
  };
  __setMongoClientForTests({ db: () => ({ collection: () => col }) });
  try {
    assert.deepEqual(await Promise.all([redeemTester("one"),redeemTester("one"),redeemTester("one")]), [1,0,null]);
    assert.equal(await redeemTester("two"),1);
  } finally {
    __setMongoClientForTests(null);
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { __setMongoClientForTests } from "../lib/mongodb.ts";
import { findTester, testerById } from "../lib/server/tester-access.ts";
import { claimTesterSession, closeTesterSession, permittedTesterSession } from "../lib/server/tester-sessions.ts";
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

test("database claims at most two starts, permits retry, and never reopens a finished session", async () => {
  const rows = new Map();
  const col = {
    async updateOne(query, update) {
      if (update.$setOnInsert) {
        if (!rows.has(query._id)) rows.set(query._id, []);
      } else {
        const target = query.starts.$elemMatch;
        const slot = rows.get(query._id)?.find((x) => x.attempt === target.attempt && x.browser === target.browser);
        if (slot) slot.closed = true;
      }
    },
    async findOneAndUpdate(query, update) {
      assert.equal(query["starts.1"].$exists, false);
      const starts = rows.get(query._id);
      if (starts.length >= 2 || starts.some((s) => s.attempt === query["starts.attempt"].$ne)) return null;
      starts.push(update.$push.starts);
      return { starts: starts.map((s) => ({ ...s })) };
    },
    async findOne(query) {
      const starts = rows.get(query._id);
      if (!starts) return null;
      if (!query.starts) return { starts };
      const x = query.starts.$elemMatch;
      return starts.some((s) => s.attempt===x.attempt && s.browser===x.browser && !s.closed && s.expires>x.expires.$gt) ? { _id:query._id } : null;
    },
  };
  __setMongoClientForTests({ db: () => ({ collection: () => col }) });
  try {
    const [a,b,c] = await Promise.all([
      claimTesterSession("one","browser-a","session-a"),
      claimTesterSession("one","browser-b","session-b"),
      claimTesterSession("one","browser-c","session-c"),
    ]);
    assert.equal(a.remaining,1);
    assert.equal(b.remaining,0);
    assert.equal(c,null);
    assert.deepEqual(await claimTesterSession("one","browser-a","session-a"),{remaining:0});
    assert.equal(await permittedTesterSession("one","browser-a","session-a"),true);
    assert.equal(await permittedTesterSession("one","browser-b","session-a"),false);
    await closeTesterSession("one","browser-a","session-a");
    assert.equal(await permittedTesterSession("one","browser-a","session-a"),false);
    assert.equal(await claimTesterSession("one","browser-a","session-a"),null);
  } finally {
    __setMongoClientForTests(null);
  }
});

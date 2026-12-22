import test from "node:test";
import assert from "node:assert/strict";
import { rateLimit } from "../lib/server/rate-limit.ts";

test("Phase 7 load: limiter allows configured burst then blocks excess", () => {
  const key=`load-${Date.now()}`;
  for(let i=0;i<1000;i++) assert.equal(rateLimit(key,1000,60_000).ok,true);
  const blocked=rateLimit(key,1000,60_000);
  assert.equal(blocked.ok,false);
  assert.ok(blocked.retryAfterSeconds>0);
});

test("Phase 7 load: independent identities do not consume each other's buckets", () => {
  const seed=Date.now();
  for(let user=0;user<1000;user++){
    const result=rateLimit(`load-user-${seed}-${user}`,2,60_000);
    assert.equal(result.ok,true);
  }
});

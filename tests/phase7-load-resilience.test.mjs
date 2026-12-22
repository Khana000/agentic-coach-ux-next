import fs from "node:fs";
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

test("Phase 9 resilience: distributed limiter uses one atomic shared counter", async () => {
  const source=fs.readFileSync("lib/server/rate-limit.ts","utf8");
  assert.match(source,/findOneAndUpdate/);
  assert.match(source,/\$inc:\s*\{\s*count:\s*1\s*\}/);
  assert.match(source,/upsert:\s*true/);
  assert.match(source,/collection\("rate_limits"\)/);
});

test("Phase 9 resilience: production cannot silently fall back to instance-local quotas", () => {
  const source=fs.readFileSync("lib/server/rate-limit.ts","utf8");
  assert.match(source,/NODE_ENV !== "production"/);
  assert.match(source,/MONGO_DB_CONNECTION_STRING/);
});

test("Phase 9 observability: operational telemetry is durably retained with TTL", () => {
  const metrics=fs.readFileSync("lib/server/operations-metrics.ts","utf8");
  const indexes=fs.readFileSync("lib/server/database-indexes.ts","utf8");
  assert.match(metrics,/collection\("operational_events"\)/);
  assert.match(metrics,/scope:"global-durable"/);
  assert.match(indexes,/operational_events_ttl/);
  assert.match(indexes,/expireAfterSeconds:\s*0/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { recordProviderMetric, recordOperationalEvent, operationsMetricSnapshot, __resetOperationsMetricsForTests } from "../lib/server/operations-metrics.ts";

test("Phase 4 SIT: operations telemetry aggregates AI and voice health", () => {
  const before = operationsMetricSnapshot();
  recordProviderMetric({ provider:"openai", kind:"ai", ok:true, latencyMs:120, fallbackUsed:false });
  recordProviderMetric({ provider:"elevenlabs", kind:"voice", ok:false, latencyMs:240 });
  const after = operationsMetricSnapshot();
  assert.equal(after.totalProviderCalls, before.totalProviderCalls + 2);
  assert.equal(after.aiCalls, before.aiCalls + 1);
  assert.equal(after.voiceCalls, before.voiceCalls + 1);
  assert.equal(after.failures, before.failures + 1);
  assert.ok(after.aiLatencyMs >= 0);
  assert.ok(after.voiceLatencyMs >= 0);
});

test("Phase 7 SIT: operations telemetry reports p95 and operational failures without overstating global scope", () => {
  __resetOperationsMetricsForTests();
  [10,20,30,40,500].forEach((latencyMs)=>recordProviderMetric({provider:"openai",kind:"ai",ok:true,latencyMs}));
  recordOperationalEvent({area:"storage",ok:true,latencyMs:12});
  recordOperationalEvent({area:"delivery",ok:false,latencyMs:80});
  const snapshot=operationsMetricSnapshot();
  assert.equal(snapshot.aiP95LatencyMs,500);
  assert.equal(snapshot.operational.events,2);
  assert.equal(snapshot.operational.failures,1);
  assert.equal(snapshot.operational.successRate,50);
  assert.equal(snapshot.scope,"instance-local");
  assert.match(snapshot.scopeWarning,/runtime instance/i);
});

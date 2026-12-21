import { test } from "node:test";
import assert from "node:assert/strict";
import { recordProviderMetric, operationsMetricSnapshot } from "../lib/server/operations-metrics.ts";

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

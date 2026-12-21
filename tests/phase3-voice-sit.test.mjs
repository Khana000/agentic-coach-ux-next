import { test } from "node:test";
import assert from "node:assert/strict";
import { GET } from "../app/api/elevenlabs/token/route.ts";

const originalFetch = globalThis.fetch;
const env = { ...process.env };

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of ["ELEVENLABS_AGENT_ID","NEXT_PUBLIC_ELEVENLABS_AGENT_ID","ELEVENLABS_ALLOWED_AGENT_IDS","ELEVENLABS_API_KEY","ELEVENLABS_ALLOW_PUBLIC_AGENT"]) {
    if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
  }
});

const request = (suffix = "") => new Request(`http://localhost/api/elevenlabs/token${suffix}`, { headers: { "x-forwarded-for": "203.0.113.77" } });

test("Phase 3 SIT: voice token route mints only the configured agent token", async () => {
  process.env.ACCESS_GATE_DISABLED = "true";
  process.env.ELEVENLABS_AGENT_ID = "coach-agent";
  process.env.ELEVENLABS_API_KEY = "voice-secret";
  let called = "";
  globalThis.fetch = async (url, options) => {
    called = String(url);
    assert.equal(options.headers["xi-api-key"], "voice-secret");
    return new Response(JSON.stringify({ token: "signed-conversation-token" }), { status: 200 });
  };
  const response = await GET(request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { token: "signed-conversation-token", agentId: "coach-agent", mode: "token" });
  assert.match(called, /agent_id=coach-agent/);
});

test("Phase 3 SIT: non-allow-listed voice agent is rejected before provider call", async () => {
  process.env.ACCESS_GATE_DISABLED = "true";
  process.env.ELEVENLABS_AGENT_ID = "coach-agent";
  process.env.ELEVENLABS_API_KEY = "voice-secret";
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response("{}", { status: 200 }); };
  const response = await GET(request("?agentId=other-agent"));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "agent_not_allowed");
  assert.equal(calls, 0);
});

test("Phase 3 SIT: ElevenLabs failure degrades safely to text coaching message", async () => {
  process.env.ACCESS_GATE_DISABLED = "true";
  process.env.ELEVENLABS_AGENT_ID = "coach-agent";
  process.env.ELEVENLABS_API_KEY = "voice-secret";
  globalThis.fetch = async () => new Response(JSON.stringify({ detail: "provider down" }), { status: 503 });
  const response = await GET(request());
  assert.equal(response.status, 502);
  const payload = await response.json();
  assert.equal(payload.code, "token_failed");
  assert.match(payload.error, /continue by text/i);
  assert.equal(JSON.stringify(payload).includes("voice-secret"), false);
});

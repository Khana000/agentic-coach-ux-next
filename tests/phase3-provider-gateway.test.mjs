import { test } from "node:test";
import assert from "node:assert/strict";
import { completeCoachingChat } from "../lib/server/ai-provider.ts";

const originalFetch = globalThis.fetch;
const env = { ...process.env };

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  process.env.OPENAI_API_KEY = env.OPENAI_API_KEY;
  process.env.ANTIGRAVITY_API_KEY = env.ANTIGRAVITY_API_KEY;
  process.env.ANTIGRAVITY_API_URL = env.ANTIGRAVITY_API_URL;
});

const request = { model: "test-model", messages: [{ role: "user", content: "coach me" }] };

test("Phase 3: AI gateway uses configured primary provider", async () => {
  process.env.ANTIGRAVITY_API_KEY = "primary-secret";
  process.env.ANTIGRAVITY_API_URL = "https://primary.invalid/chat";
  process.env.OPENAI_API_KEY = "fallback-secret";
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), auth: options.headers.Authorization });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
  };
  const result = await completeCoachingChat(request);
  assert.equal(result.provider, "antigravity");
  assert.equal(result.fallbackUsed, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].auth, "Bearer primary-secret");
});

test("Phase 3: AI gateway falls back only on primary network failure", async () => {
  process.env.ANTIGRAVITY_API_KEY = "primary-secret";
  process.env.ANTIGRAVITY_API_URL = "https://primary.invalid/chat";
  process.env.OPENAI_API_KEY = "fallback-secret";
  let count = 0;
  globalThis.fetch = async (url, options) => {
    count += 1;
    if (count === 1) {
      const error = new Error("fetch failed");
      error.cause = { code: "ENOTFOUND" };
      throw error;
    }
    assert.equal(String(url), "https://api.openai.com/v1/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer fallback-secret");
    return new Response(JSON.stringify({ choices: [{ message: { content: "fallback" } }] }), { status: 200 });
  };
  const result = await completeCoachingChat(request);
  assert.equal(result.provider, "openai");
  assert.equal(result.fallbackUsed, true);
  assert.equal(count, 2);
});

test("Phase 3: provider secrets are never returned by gateway result", async () => {
  delete process.env.ANTIGRAVITY_API_KEY;
  delete process.env.ANTIGRAVITY_API_URL;
  process.env.OPENAI_API_KEY = "server-only-secret";
  globalThis.fetch = async () => new Response("{}", { status: 200 });
  const result = await completeCoachingChat(request);
  assert.equal(JSON.stringify(result).includes("server-only-secret"), false);
});

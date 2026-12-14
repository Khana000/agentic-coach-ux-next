// Run with: npm run test:boundary
import { test } from "node:test";
import assert from "node:assert/strict";
import { SessionSaveCoordinator } from "../lib/session-save-queue.ts";

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test("a nothing-to-save result does not block the next session", async () => {
  const coordinator = new SessionSaveCoordinator();
  const saved = [];
  const skipped = await coordinator.submit(1, null, async (payload) => {
    saved.push(payload);
    return true;
  });
  assert.equal(skipped, null);
  assert.deepEqual(saved, []);

  const result = await coordinator.submit(2, { title: "second" }, async (payload) => {
    saved.push(payload);
    return true;
  });
  assert.equal(result, true);
  assert.deepEqual(saved, [{ title: "second" }]);
});

test("ending the same session twice shares one in-flight save", async () => {
  const coordinator = new SessionSaveCoordinator();
  const gate = deferred();
  let calls = 0;
  const execute = async (payload) => {
    calls += 1;
    await gate.promise;
    return payload.title === "kept";
  };
  const first = coordinator.submit(4, { title: "kept" }, execute);
  const second = coordinator.submit(4, { title: "ignored" }, execute);
  await Promise.resolve();
  assert.equal(calls, 1);
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(calls, 1);
});

test("a newer session is saved after the one already in flight", async () => {
  const coordinator = new SessionSaveCoordinator();
  const gate = deferred();
  const saved = [];
  const first = coordinator.submit(1, { title: "first" }, async (payload) => {
    saved.push(payload.title);
    await gate.promise;
    return true;
  });
  let secondStarted = false;
  const second = coordinator.submit(2, { title: "second" }, async (payload) => {
    secondStarted = true;
    saved.push(payload.title);
    return true;
  });
  assert.equal(secondStarted, false);
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(saved, ["first", "second"]);
});

test("a failed in-flight save still lets the queued session post", async () => {
  const coordinator = new SessionSaveCoordinator();
  const saved = [];
  const first = coordinator.submit(1, { title: "first" }, async () => {
    throw new Error("storage down");
  });
  const second = coordinator.submit(2, { title: "second" }, async (payload) => {
    saved.push(payload.title);
    return true;
  });
  assert.equal(await first, false);
  assert.equal(await second, true);
  assert.deepEqual(saved, ["second"]);
});

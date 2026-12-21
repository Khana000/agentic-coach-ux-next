// Phase 1 security boundary tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccessToken, requireRole, resolveAccessIdentity, verifyAccessToken } from "../lib/server/access.ts";
import { identityFilter, normaliseIdentity } from "../lib/server/identity.ts";

process.env.ACCESS_COOKIE_SECRET = "phase-one-test-secret-that-is-longer-than-32-characters";
process.env.BETA_ACCESS_CODES = "test-code";
if (process.env.NODE_ENV === "production") process.env.NODE_ENV = "test";

test("signed identity carries tenant, user, role and entitlement", () => {
  const { token } = createAccessToken({ tenantId: "org-a", userId: "user-a", role: "USER", entitlementId: "plan-a" });
  const payload = verifyAccessToken(token);
  assert.equal(payload?.tenantId, "org-a");
  assert.equal(payload?.userId, "user-a");
  assert.equal(payload?.role, "USER");
  assert.equal(payload?.entitlementId, "plan-a");
});

test("legacy tester identity remains isolated inside beta tenant", () => {
  const a = normaliseIdentity({ sid: "a" });
  const b = normaliseIdentity({ sid: "b" });
  assert.equal(a.tenantId, "beta");
  assert.notEqual(a.userId, b.userId);
  assert.deepEqual(identityFilter(a), { tenantId: "beta", userId: "beta:a" });
});

test("USER cannot access ADMIN or OPERATIONS role boundaries", () => {
  const { token } = createAccessToken({ tenantId: "org-a", userId: "user-a", role: "USER" });
  const request = new Request("http://localhost/admin", { headers: { cookie: `ac_access=${encodeURIComponent(token)}` } });
  const admin = requireRole(request, ["ADMIN"]);
  const operations = requireRole(request, ["OPERATIONS"]);
  assert.equal(admin.ok, false);
  assert.equal(admin.response.status, 403);
  assert.equal(operations.ok, false);
  assert.equal(operations.response.status, 403);
});

test("tenant and user filters cannot collapse into a global query", () => {
  const a = identityFilter(normaliseIdentity({ tenantId: "org-a", userId: "same-name", role: "USER" }));
  const b = identityFilter(normaliseIdentity({ tenantId: "org-b", userId: "same-name", role: "USER" }));
  assert.notDeepEqual(a, b);
  assert.equal(Object.keys(a).length, 2);
});


test("same access code resolves to the same stable user across sign-ins", () => {
  const first = resolveAccessIdentity("test-code");
  const second = resolveAccessIdentity("test-code");
  assert.ok(first);
  assert.ok(second);
  assert.equal(first.userId, second.userId);
  assert.equal(first.maxSessions, 2);
  assert.ok(!first.userId.includes("test-code"));
});

test("different access codes resolve to different users without exposing raw codes", () => {
  process.env.BETA_ACCESS_CODES = "test-code,second-code";
  const first = resolveAccessIdentity("test-code");
  const second = resolveAccessIdentity("second-code");
  assert.ok(first);
  assert.ok(second);
  assert.notEqual(first.userId, second.userId);
  assert.ok(!second.userId.includes("second-code"));
});

test("configured principal can override role and session entitlement", () => {
  process.env.BETA_ACCESS_PRINCIPALS = JSON.stringify({ "test-code": { tenantId: "org-a", userId: "named-user", role: "ADMIN", entitlementId: "admin", maxSessions: null } });
  const identity = resolveAccessIdentity("test-code");
  assert.equal(identity?.tenantId, "org-a");
  assert.equal(identity?.userId, "named-user");
  assert.equal(identity?.role, "ADMIN");
  assert.equal(identity?.maxSessions, null);
  delete process.env.BETA_ACCESS_PRINCIPALS;
});

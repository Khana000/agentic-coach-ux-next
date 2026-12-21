// Phase 1 security boundary tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccessToken, requireRole, verifyAccessToken } from "../lib/server/access.ts";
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

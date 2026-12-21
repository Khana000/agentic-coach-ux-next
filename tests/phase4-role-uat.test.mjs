import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccessToken, ACCESS_COOKIE_NAME } from "../lib/server/access.ts";
import { GET as adminStatus } from "../app/api/admin/status/route.ts";
import { GET as operationsStatus } from "../app/api/operations/status/route.ts";
import { GET as me } from "../app/api/me/route.ts";

process.env.ACCESS_COOKIE_SECRET = "phase-4-test-secret-at-least-32-characters";
process.env.BETA_ACCESS_CODES = "phase4-test";

const requestFor = (role) => {
  const { token } = createAccessToken({ tenantId: "test", userId: `${role.toLowerCase()}-1`, role, entitlementId: "test", maxSessions: null });
  return new Request("http://localhost/test", { headers: { cookie: `${ACCESS_COOKIE_NAME}=${encodeURIComponent(token)}` } });
};

test("Phase 4 UAT: USER is blocked from admin and operations APIs", async () => {
  assert.equal((await adminStatus(requestFor("USER"))).status, 403);
  assert.equal((await operationsStatus(requestFor("USER"))).status, 403);
});

test("Phase 4 UAT: ADMIN can access admin but not operations API", async () => {
  const allowed = await adminStatus(requestFor("ADMIN"));
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).area, "admin");
  assert.equal((await operationsStatus(requestFor("ADMIN"))).status, 403);
});

test("Phase 4 UAT: OPERATIONS can access operations but not admin API", async () => {
  const allowed = await operationsStatus(requestFor("OPERATIONS"));
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).area, "operations");
  assert.equal((await adminStatus(requestFor("OPERATIONS"))).status, 403);
});

test("Phase 4 UAT: authenticated identity resolves its correct home experience", async () => {
  for (const [role, home] of [["USER","/coach"],["ADMIN","/admin"],["OPERATIONS","/operations"]]) {
    const response = await me(requestFor(role));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.role, role);
    assert.equal(body.home, home);
  }
});

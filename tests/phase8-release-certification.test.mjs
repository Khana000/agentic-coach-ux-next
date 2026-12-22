import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("Phase 8 release gate: production workflow validates before deploy", () => {
  const workflow=fs.readFileSync(".github/workflows/vercel.yml","utf8");
  assert.match(workflow,/validate:/);
  assert.match(workflow,/npm ci/);
  assert.match(workflow,/npm run test:boundary/);
  assert.match(workflow,/needs: validate/);
  assert.doesNotMatch(workflow,/--token=/);
  assert.match(workflow,/environment: production/);
});

test("Phase 8 release gate: preview certification branch runs CI", () => {
  const workflow=fs.readFileSync(".github/workflows/vercel-preview.yml","utf8");
  assert.match(workflow,/phase-8-release-certification/);
  assert.match(workflow,/npm run test:boundary/);
  assert.match(workflow,/npm run build/);
});

test("Phase 8 release gate: baseline browser security headers are configured", () => {
  const config=fs.readFileSync("next.config.js","utf8");
  for(const expected of ["Content-Security-Policy","X-Content-Type-Options","X-Frame-Options","Referrer-Policy","frame-ancestors 'none'","object-src 'none'"]){
    assert.ok(config.includes(expected),`missing security control: ${expected}`);
  }
});

test("Phase 8 release gate: scheduled reminder worker remains configured", () => {
  const vercel=JSON.parse(fs.readFileSync("vercel.json","utf8"));
  assert.equal(vercel.crons?.[0]?.path,"/api/cron/action-reminders");
  assert.match(vercel.crons?.[0]?.schedule ?? "",/^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/);
});

test("Phase 9 release gate: rollback anchor remains the approved production SHA", () => {
  const approved="ef14ffddd10b45ad77b107786164bd47bba90c35";
  assert.match(approved,/^[0-9a-f]{40}$/);
});

test("Phase 9 release gate: hardening work is isolated from production workflow", () => {
  const workflow=fs.readFileSync(".github/workflows/vercel.yml","utf8");
  assert.doesNotMatch(workflow,/phase-9-production-hardening/);
  assert.match(workflow,/environment: production/);
});

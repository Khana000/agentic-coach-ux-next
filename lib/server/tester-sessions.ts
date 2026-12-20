import { NextResponse } from "next/server";
import getMongoClient from "../mongodb";
import { getAccessFromRequest, requireAccess } from "./access";
import { testerById, TESTER_USE_LIMIT } from "./tester-access";

type Start = { attempt: string; browser: string; expires: number; closed?: boolean };
type Row = { _id: string; starts: Start[] };
const durationMs = 2 * 60 * 60_000;
const collection = async () => (await getMongoClient())
  .db(process.env["MONGO_DB_NAME"]?.trim() || "coaching").collection<Row>("named_tester_sessions_v1");

export const validAttempt = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);

export async function claimTesterSession(id: string, browser: string, attempt: string, now = Date.now()) {
  const c = await collection();
  try { await c.updateOne({ _id: id }, { $setOnInsert: { starts: [] } }, { upsert: true }); }
  catch (e) { if ((e as { code?: number })?.code !== 11000) throw e; }
  const updated = await c.findOneAndUpdate(
    { _id: id, ["starts." + (TESTER_USE_LIMIT - 1)]: { $exists: false }, "starts.attempt": { $ne: attempt } },
    { $push: { starts: { attempt, browser, expires: now + durationMs } } },
    { returnDocument: "after" }
  );
  const row = updated ?? await c.findOne({ _id: id });
  const start = row?.starts.find((s) => s.attempt === attempt && s.browser === browser);
  return row && start && !start.closed && start.expires > now ? { remaining: TESTER_USE_LIMIT - row.starts.length } : null;
}

export async function closeTesterSession(id: string, browser: string, attempt: string) {
  const c = await collection();
  await c.updateOne({ _id: id, starts: { $elemMatch: { attempt, browser } } }, { $set: { "starts.$.closed": true } });
}

export async function permittedTesterSession(id: string, browser: string, attempt: string, now = Date.now()) {
  const c = await collection();
  return Boolean(await c.findOne({ _id: id, starts: { $elemMatch: {
    attempt, browser, closed: { $ne: true }, expires: { $gt: now }
  } } }, { projection: { _id: 1 } }));
}

/** Regular/owner access is unchanged. Named testers must have an active server-counted session. */
export async function requireCoachingAccess(request: Request, limits?: Parameters<typeof requireAccess>[1]) {
  const gate = requireAccess(request, limits);
  if (!gate.ok) return gate;
  const payload = getAccessFromRequest(request);
  if (!payload?.testerId) return gate;
  try {
    if (testerById(payload.testerId) && payload.testerBrowser && payload.testerAttempt &&
      await permittedTesterSession(payload.testerId, payload.testerBrowser, payload.testerAttempt)) return gate;
  } catch {
    return { ok: false as const, response: NextResponse.json({ error: "Tester sessions are temporarily unavailable." }, { status: 503 }) };
  }
  return { ok: false as const, response: NextResponse.json({
    error: "Start a coaching session before using the coach.", code: "tester_session_required"
  }, { status: 403 }) };
}

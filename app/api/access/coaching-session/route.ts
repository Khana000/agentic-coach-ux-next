import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { ACCESS_COOKIE_NAME, accessCookieOptions, createAccessToken, getAccessFromRequest, requireAccess } from "../../../../lib/server/access";
import { claimTesterSession, closeTesterSession, validAttempt } from "../../../../lib/server/tester-sessions";
import { testerById } from "../../../../lib/server/tester-access";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: noStore });
const unavailable = () => reply({ error: "Tester sessions are temporarily unavailable. Please try again." }, 503);

export async function POST(request: Request) {
  const gate = requireAccess(request);
  if (!gate.ok) return gate.response;
  const current = getAccessFromRequest(request);
  if (!current?.testerId) return reply({ ok: true, limited: false });
  const tester = testerById(current.testerId);
  if (!tester) return reply({ error: "This tester invitation is no longer active." }, 403);
  const body = await request.json().catch(() => null);
  if (!validAttempt(body?.attempt)) return reply({ error: "Invalid coaching session request." }, 400);
  const browser = current.testerBrowser ?? randomUUID();
  try {
    const ticket = await claimTesterSession(tester.id, browser, body.attempt);
    if (!ticket) return reply({ error: "This tester invitation allows two coaching sessions. The limit has been reached.", code: "tester_sessions_used" }, 403);
    const { token, maxAge } = createAccessToken("", tester.id, { browser, attempt: body.attempt });
    const response = reply({ ok: true, limited: true, sessionsRemaining: ticket.remaining });
    response.cookies.set(ACCESS_COOKIE_NAME, token, accessCookieOptions(maxAge));
    return response;
  } catch {
    return unavailable();
  }
}

export async function DELETE(request: Request) {
  const gate = requireAccess(request);
  if (!gate.ok) return gate.response;
  const current = getAccessFromRequest(request);
  if (current?.testerId && current.testerBrowser && current.testerAttempt) {
    try { await closeTesterSession(current.testerId, current.testerBrowser, current.testerAttempt); }
    catch { return unavailable(); }
  }
  return reply({ ok: true });
}

import { NextResponse } from "next/server";
import {
  ACCESS_COOKIE_NAME,
  accessCookieOptions,
  createAccessToken,
  getAccessFromRequest,
  hasOwnerAccess,
  isAccessConfigured,
  isGateDisabled,
  isValidAccessCode
} from "../../../lib/server/access";
import { findTester, redeemTester, testerById } from "../../../lib/server/tester-access";
import { getClientIp, rateLimit } from "../../../lib/server/rate-limit";

export const dynamic = "force-dynamic";

/** GET: is this browser unlocked? */
export async function GET(request: Request) {
  const configured = isAccessConfigured();
  const access = configured ? getAccessFromRequest(request) : null;
  return NextResponse.json({
    configured,
    authorized: Boolean(access),
    owner: hasOwnerAccess(access),
    testerName: access?.testerId ? testerById(access.testerId)?.name ?? null : null,
    gateDisabled: isGateDisabled()
  }, { headers: { "Cache-Control": "private, no-store" } });
}

/** POST { code }: check the access code server-side and issue a signed httpOnly cookie. */
export async function POST(request: Request) {
  if (!isAccessConfigured()) {
    return NextResponse.json(
      { error: "Coaching access isn't set up yet. Please contact the Agentic Coach team.", code: "access_not_configured" },
      { status: 503 }
    );
  }

  const attempt = rateLimit(`access:ip:${getClientIp(request)}`, 10, 15 * 60_000);
  if (!attempt.ok) {
    return NextResponse.json(
      { error: "Too many attempts. Please wait a few minutes and try again.", code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(attempt.retryAfterSeconds) } }
    );
  }

  let code = "";
  try {
    const body = (await request.json()) as { code?: unknown };
    code = typeof body?.code === "string" ? body.code : "";
  } catch {
    // fall through with empty code
  }

  const tester = findTester(code.trim());
  if (tester) {
    const prior = getAccessFromRequest(request);
    if (prior?.testerId === tester.id) {
      return NextResponse.json({ authorized: true, testerName: tester.name }, { headers: { "Cache-Control": "private, no-store" } });
    }
    let remaining: number | null;
    try { remaining = await redeemTester(tester.id); }
    catch {
      return NextResponse.json({ error: "Tester sign-in is temporarily unavailable. Please try later.", code: "tester_storage_unavailable" }, { status: 503 });
    }
    if (remaining === null) {
      return NextResponse.json({ error: "This tester code has already been used twice.", code: "tester_code_used" }, { status: 403 });
    }
    const { token, maxAge } = createAccessToken("", tester.id);
    const response = NextResponse.json({ authorized: true, testerName: tester.name, remainingUses: remaining }, {
      headers: { "Cache-Control": "private, no-store" }
    });
    response.cookies.set(ACCESS_COOKIE_NAME, token, accessCookieOptions(maxAge));
    return response;
  }

  if (!isValidAccessCode(code)) {
    return NextResponse.json(
      { error: "That access code isn't valid. Please check it and try again.", code: "invalid_code" },
      { status: 401 }
    );
  }

  const { token, maxAge } = createAccessToken(code);
  const response = NextResponse.json({ authorized: true });
  response.cookies.set(ACCESS_COOKIE_NAME, token, accessCookieOptions(maxAge));
  return response;
}

/** DELETE: lock this browser again. */
export async function DELETE() {
  const response = NextResponse.json({ authorized: false });
  response.cookies.set(ACCESS_COOKIE_NAME, "", accessCookieOptions(0));
  return response;
}

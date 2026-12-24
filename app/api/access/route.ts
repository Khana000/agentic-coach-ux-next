import { NextResponse } from "next/server";
import {
  ACCESS_COOKIE_NAME,
  accessCookieOptions,
  createAccessToken,
  getAccessFromRequest,
  isAccessConfigured,
  isGateDisabled,
  isValidAccessCode,
  resolveAccessIdentity
} from "../../../lib/server/access";
import { getClientIp, rateLimit } from "../../../lib/server/rate-limit";
import getMongoClient from "../../../lib/mongodb";

export const dynamic = "force-dynamic";

/** GET: is this browser unlocked? */
export async function GET(request: Request) {
  const configured = isAccessConfigured();
  return NextResponse.json({
    configured,
    authorized: configured && Boolean(getAccessFromRequest(request)),
    gateDisabled: isGateDisabled()
  });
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

  if (!isValidAccessCode(code)) {
    return NextResponse.json(
      { error: "That access code isn't valid. Please check it and try again.", code: "invalid_code" },
      { status: 401 }
    );
  }

  const identity = resolveAccessIdentity(code);
  if (!identity) {
    return NextResponse.json({ error: "That access code isn\'t valid. Please check it and try again.", code: "invalid_code" }, { status: 401 });
  }
  // A limited entitlement must be checked before issuing a fresh access cookie.
  // Existing authenticated clients can still finish their current session.
  if (identity.maxSessions !== null) {
    try {
      const client = await getMongoClient();
      const usage = await client.db(process.env["MONGO_DB_NAME"]?.trim() || "coaching")
        .collection("access_usage").findOne({ tenantId: identity.tenantId, userId: identity.userId });
      const used = Math.max(0, Number(usage?.sessionsUsed ?? 0));
      if (used >= identity.maxSessions) {
        return NextResponse.json(
          { error: "Your coaching session allowance has been used. Please contact the Agentic Coach team.", code: "session_limit_reached" },
          { status: 403 }
        );
      }
    } catch (error) {
      console.error("[access] Could not verify limited entitlement:", error);
      return NextResponse.json(
        { error: "Unable to verify your coaching entitlement. Please try again later.", code: "entitlement_unavailable" },
        { status: 503 }
      );
    }
  }
  const { token, maxAge } = createAccessToken(identity);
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

import { NextResponse } from "next/server";
import { ACCESS_COOKIE_NAME, accessCookieOptions, createAccessToken, isOwnerAccessConfigured, ownerOperationsIdentity, validateOwnerCredentials } from "../../../../lib/server/access";
import { getClientIp, rateLimit } from "../../../../lib/server/rate-limit";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ configured: isOwnerAccessConfigured() });
}

export async function POST(request: Request) {
  if (!isOwnerAccessConfigured()) return NextResponse.json({ error: "Owner access is not configured.", code: "owner_not_configured" }, { status: 503 });
  const attempt = rateLimit(`owner-access:ip:${getClientIp(request)}`, 6, 15 * 60_000);
  if (!attempt.ok) return NextResponse.json({ error: "Too many attempts. Please wait and try again.", code: "rate_limited" }, { status: 429, headers: { "Retry-After": String(attempt.retryAfterSeconds) } });
  let username = "", password = "";
  try {
    const body = await request.json() as { username?: unknown; password?: unknown };
    username = typeof body.username === "string" ? body.username : "";
    password = typeof body.password === "string" ? body.password : "";
  } catch {}
  if (!validateOwnerCredentials(username, password)) return NextResponse.json({ error: "Username or password is incorrect.", code: "invalid_owner_credentials" }, { status: 401 });
  const { token, maxAge } = createAccessToken(ownerOperationsIdentity(username));
  const response = NextResponse.json({ authorized: true, role: "OPERATIONS" });
  response.cookies.set(ACCESS_COOKIE_NAME, token, accessCookieOptions(maxAge));
  return response;
}

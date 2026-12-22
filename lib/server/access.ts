import { createHmac, randomUUID, timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { distributedRateLimit, getClientIp } from "./rate-limit";
import { canAccessRole, legacyIdentity, normaliseIdentity, type AppRole, type Identity } from "./identity";

/**
 * Server-checked beta access.
 *
 * - BETA_ACCESS_CODES: comma-separated access codes you hand to testers (required).
 * - ACCESS_COOKIE_SECRET: long random string (>= 32 chars) used to sign the access cookie (required).
 * - ACCESS_SESSION_TTL_HOURS: how long an unlocked browser stays unlocked (default 12).
 * - ACCESS_GATE_DISABLED=true: skip the gate for local development only (ignored in production).
 *
 * A correct code issues an httpOnly, signed cookie. Protected API routes call `requireAccess`.
 */

export const ACCESS_COOKIE_NAME = "ac_access";

type AccessPayload = { sid: string; iat: number; exp: number; tenantId?: string; userId?: string; role?: AppRole; entitlementId?: string | null; maxSessions?: number | null };

export type AccessResult =
  | { ok: true; sid: string; identity: Identity; response?: undefined }
  | { ok: false; sid?: undefined; response: NextResponse };

const isProduction = () => process.env.NODE_ENV === "production";

export const isGateDisabled = () => !isProduction() && process.env.ACCESS_GATE_DISABLED === "true";

const getCodes = () =>
  [process.env.BETA_ACCESS_CODES, process.env.TESTER_ACCESS_CODES]
    .filter(Boolean)
    .flatMap((value) => value!.split(","))
    .map((code) => code.trim())
    .filter(Boolean);

const getSecret = () => process.env.ACCESS_COOKIE_SECRET?.trim() ?? "";

const getTtlSeconds = () => {
  const hours = Number(process.env.ACCESS_SESSION_TTL_HOURS ?? 12);
  return Math.round((Number.isFinite(hours) && hours > 0 ? hours : 12) * 3600);
};

export const isAccessConfigured = () => {
  if (isGateDisabled()) {
    return true;
  }
  const configured = getCodes().length > 0 && getSecret().length >= 32;
  if (!configured) {
    console.error(
      "[access] Not configured: set BETA_ACCESS_CODES and ACCESS_COOKIE_SECRET (at least 32 characters)."
    );
  }
  return configured;
};

const base64url = (input: Buffer | string) => Buffer.from(input).toString("base64url");

const sign = (data: string) => createHmac("sha256", getSecret()).update(data).digest("base64url");

export const safeEqual = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

const stableUserIdForCode = (code: string) => `beta:${createHmac("sha256", getSecret()).update(`access:${code}`).digest("hex").slice(0, 24)}`;

export const resolveAccessIdentity = (candidate: string): Identity | null => {
  const value = candidate.trim();
  if (!value || !isValidAccessCode(value)) return null;
  try {
    const configured = JSON.parse(process.env.BETA_ACCESS_PRINCIPALS ?? "{}") as Record<string, Partial<Identity>>;
    const principal = configured[value];
    if (principal) return normaliseIdentity({ ...principal, sid: stableUserIdForCode(value) });
  } catch {
    console.error("[access] BETA_ACCESS_PRINCIPALS must be valid JSON.");
  }
  return normaliseIdentity({ tenantId: "beta", userId: stableUserIdForCode(value), role: "USER", entitlementId: "beta-trial", maxSessions: 2, sid: stableUserIdForCode(value) });
};

export const isValidAccessCode = (candidate: string) => {
  const value = candidate.trim();
  if (!value) {
    return false;
  }
  return getCodes().some((code) => safeEqual(code, value));
};

export const createAccessToken = (identity?: Partial<Identity>) => {
  const now = Math.floor(Date.now() / 1000);
  const sid = randomUUID();
  const resolved = normaliseIdentity({ ...identity, sid });
  const payload: AccessPayload = { sid, iat: now, exp: now + getTtlSeconds(), tenantId: resolved.tenantId, userId: resolved.userId, role: resolved.role, entitlementId: resolved.entitlementId, maxSessions: resolved.maxSessions };
  const body = base64url(JSON.stringify(payload));
  return { token: `${body}.${sign(body)}`, maxAge: getTtlSeconds() };
};

export const verifyAccessToken = (token: string | undefined | null): AccessPayload | null => {
  if (!token || !getSecret()) {
    return null;
  }
  const [body, signature] = token.split(".");
  if (!body || !signature || !safeEqual(sign(body), signature)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as AccessPayload;
    if (!payload?.sid || typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
};

const readCookie = (request: Request, name: string) => {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return null;
};

export const getAccessFromRequest = (request: Request): AccessPayload | null => {
  if (isGateDisabled()) {
    return { sid: `dev-${getClientIp(request)}`, iat: 0, exp: Number.MAX_SAFE_INTEGER };
  }
  return verifyAccessToken(readCookie(request, ACCESS_COOKIE_NAME));
};

export const accessCookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: isProduction(),
  sameSite: "lax" as const,
  path: "/",
  maxAge
});

/** Call at the top of every protected route handler. */
export const requireAccess = (
  request: Request,
  limits?: { name: string; perSessionPerMinute: number; perIpPerMinute: number }
): AccessResult => {
  if (!isAccessConfigured()) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Coaching isn't available right now. Please try again later.", code: "access_not_configured" },
        { status: 503 }
      )
    };
  }

  const access = getAccessFromRequest(request);
  if (!access) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Your access has expired. Please refresh the page and enter your access code again.",
          code: "access_required"
        },
        { status: 401 }
      )
    };
  }



  const identity = normaliseIdentity({ ...access, legacySessionId: access.sid });
  return { ok: true, sid: access.sid, identity };
};

export const enforceDistributedLimit = async (request: Request, access: Extract<AccessResult, { ok: true }>, limits: { name: string; perSessionPerMinute: number; perIpPerMinute: number }) => {
  const ip = getClientIp(request);
  const [perSession, perIp] = await Promise.all([
    distributedRateLimit(`${limits.name}:sid:${access.sid}`, limits.perSessionPerMinute, 60_000),
    distributedRateLimit(`${limits.name}:ip:${ip}`, limits.perIpPerMinute, 60_000)
  ]);
  if (perSession.ok && perIp.ok) return null;
  const retryAfter = Math.max(perSession.retryAfterSeconds, perIp.retryAfterSeconds);
  return NextResponse.json({ error: "You're sending messages very quickly. Please wait a moment and try again.", code: "rate_limited" }, { status: 429, headers: { "Retry-After": String(retryAfter) } });
};

const numberFromEnv = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const CHAT_LIMITS = () => ({
  name: "chat",
  perSessionPerMinute: numberFromEnv("CHAT_RATE_LIMIT_PER_MINUTE", 20),
  perIpPerMinute: numberFromEnv("CHAT_RATE_LIMIT_PER_IP_PER_MINUTE", 60)
});

export const VOICE_TOKEN_LIMITS = () => ({
  name: "voice-token",
  perSessionPerMinute: numberFromEnv("VOICE_TOKEN_RATE_LIMIT_PER_MINUTE", 6),
  perIpPerMinute: numberFromEnv("VOICE_TOKEN_RATE_LIMIT_PER_IP_PER_MINUTE", 20)
});

export const DELIVERY_LIMITS = () => ({
  name: "delivery",
  perSessionPerMinute: numberFromEnv("DELIVERY_RATE_LIMIT_PER_MINUTE", 10),
  perIpPerMinute: numberFromEnv("DELIVERY_RATE_LIMIT_PER_IP_PER_MINUTE", 30)
});


/** Require an authenticated identity with one of the supplied application roles. */
export const requireRole = (request: Request, allowed: AppRole[]) => {
  const access = requireAccess(request);
  if (!access.ok) return access;
  if (!canAccessRole(access.identity, allowed)) {
    return { ok: false as const, response: NextResponse.json({ error: "You do not have permission to access this area.", code: "forbidden" }, { status: 403 }) };
  }
  return access;
};


/** Preview-owner credentials are configured server-side and never exposed to the browser bundle. */
export const isOwnerAccessConfigured = () => Boolean(process.env.OWNER_USERNAME?.trim() && process.env.OWNER_PASSWORD?.trim() && getSecret().length >= 32);

export const validateOwnerCredentials = (username: string, password: string) => {
  const expectedUsername = process.env.OWNER_USERNAME?.trim() ?? "";
  const expectedPassword = process.env.OWNER_PASSWORD?.trim() ?? "";
  if (!expectedUsername || !expectedPassword) return false;
  return safeEqual(username.trim(), expectedUsername) && safeEqual(password, expectedPassword);
};

export const ownerOperationsIdentity = (username: string): Identity =>
  normaliseIdentity({
    tenantId: "beta",
    userId: `owner:${createHmac("sha256", getSecret()).update(`owner:${username.trim()}`).digest("hex").slice(0, 24)}`,
    role: "OPERATIONS",
    entitlementId: "owner",
    maxSessions: null
  });

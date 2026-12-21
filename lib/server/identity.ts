export type AppRole = "USER" | "ADMIN" | "OPERATIONS";

export type Identity = {
  tenantId: string;
  userId: string;
  role: AppRole;
  entitlementId: string | null;
  maxSessions: number | null;
  legacySessionId: string | null;
};

const clean = (value: unknown, fallback: string) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : fallback;

export const legacyIdentity = (sid: string): Identity => ({
  tenantId: "beta",
  userId: `beta:${sid}`,
  role: "USER",
  entitlementId: "beta",
  maxSessions: 2,
  legacySessionId: sid
});

export const normaliseIdentity = (value: Partial<Identity> & { sid?: string }): Identity => {
  const fallback = value.sid ? legacyIdentity(value.sid) : legacyIdentity("unknown");
  const role: AppRole = value.role === "ADMIN" || value.role === "OPERATIONS" ? value.role : "USER";
  return {
    tenantId: clean(value.tenantId, fallback.tenantId),
    userId: clean(value.userId, fallback.userId),
    role,
    entitlementId: typeof value.entitlementId === "string" && value.entitlementId.trim() ? value.entitlementId.trim() : fallback.entitlementId,
    maxSessions: value.maxSessions === null ? null : typeof value.maxSessions === "number" && Number.isFinite(value.maxSessions) && value.maxSessions >= 0 ? Math.floor(value.maxSessions) : fallback.maxSessions,
    legacySessionId: typeof value.legacySessionId === "string" ? value.legacySessionId : fallback.legacySessionId
  };
};

export const identityFilter = (identity: Identity) => ({
  tenantId: identity.tenantId,
  userId: identity.userId
});

export const canAccessRole = (identity: Identity, allowed: AppRole[]) => allowed.includes(identity.role);

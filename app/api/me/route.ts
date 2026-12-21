import { NextResponse } from "next/server";
import { requireAccess } from "../../../lib/server/access";
import { ROLE_HOME } from "../../../lib/server/role-experience";

export async function GET(request: Request) {
  const access = requireAccess(request);
  if (!access.ok) return access.response;
  return NextResponse.json({
    role: access.identity.role,
    home: ROLE_HOME[access.identity.role],
    tenantId: access.identity.tenantId,
    userId: access.identity.userId,
    entitlementId: access.identity.entitlementId
  });
}

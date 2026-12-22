import { NextResponse } from "next/server";
import { requireRole } from "../../../../lib/server/access";
export async function GET(request: Request) {
  const access = await requireRole(request, ["ADMIN"]);
  if (!access.ok) return access.response;
  return NextResponse.json({ area: "admin", role: access.identity.role, capabilities: ["users","organisations","entitlements","coaching-configuration"] });
}

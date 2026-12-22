import { NextResponse } from "next/server";
import { requireRole } from "../../../../lib/server/access";
export async function GET(request: Request) {
  const access = await requireRole(request, ["OPERATIONS"]);
  if (!access.ok) return access.response;
  return NextResponse.json({ area: "operations", role: access.identity.role, capabilities: ["sessions","provider-usage","latency","failures","service-health"] });
}

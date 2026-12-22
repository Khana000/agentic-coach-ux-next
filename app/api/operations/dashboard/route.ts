import { NextResponse } from "next/server";
import { requireRole } from "../../../../lib/server/access";
import { operationsMetricSnapshot } from "../../../../lib/server/operations-metrics";
import getMongoClient from "../../../../lib/mongodb";
import { ensureOperationalIndexes } from "../../../../lib/server/database-indexes";

export const dynamic = "force-dynamic";
const dbName = () => process.env["MONGO_DB_NAME"]?.trim() || "coaching";

export async function GET(request: Request) {
  const access = requireRole(request, ["OPERATIONS"]);
  if (!access.ok) return access.response;
  const provider = operationsMetricSnapshot();
  let sessions24h: number | null = null;
  let totalSessions: number | null = null;
  let storageHealthy = true;
  try {
    await ensureOperationalIndexes();
    const client = await getMongoClient();
    const collection = client.db(dbName()).collection("sessions");
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    [sessions24h, totalSessions] = await Promise.all([
      collection.countDocuments({ tenantId: access.identity.tenantId, createdAt: { $gte: since } }),
      collection.countDocuments({ tenantId: access.identity.tenantId })
    ]);
  } catch {
    storageHealthy = false;
  }
  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    health: { application: "operational", storage: storageHealthy ? "operational" : "degraded", aiVoice: provider.failures ? "attention" : "operational" },
    sessions: { last24Hours: sessions24h, total: totalSessions },
    provider,
    cost: { status: "provider-billing-data-not-connected", note: "Usage is measured; monetary cost requires provider billing feeds." }
  });
}

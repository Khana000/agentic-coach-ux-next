import { NextResponse } from "next/server";
import { requireAccess } from "../../../../lib/server/access";
import getMongoClient from "../../../../lib/mongodb";

export const dynamic = "force-dynamic";

const dbName = () => process.env["MONGO_DB_NAME"]?.trim() || "coaching";
const COLLECTION = "access_usage";

export async function GET(request: Request) {
  const access = requireAccess(request);
  if (!access.ok) return access.response;
  const limit = access.identity.maxSessions;
  if (limit === null) return NextResponse.json({ sessionsLimit: null, sessionsUsed: 0, sessionsRemaining: null });
  const client = await getMongoClient();
  const usage = await client.db(dbName()).collection(COLLECTION).findOne({
    tenantId: access.identity.tenantId,
    userId: access.identity.userId
  });
  const used = Math.max(0, Number(usage?.sessionsUsed ?? 0));
  return NextResponse.json({ sessionsLimit: limit, sessionsUsed: used, sessionsRemaining: Math.max(0, limit - used) });
}

export async function POST(request: Request) {
  const access = requireAccess(request);
  if (!access.ok) return access.response;
  const limit = access.identity.maxSessions;
  if (limit === null) return NextResponse.json({ allowed: true, sessionsLimit: null, sessionsUsed: 0, sessionsRemaining: null });

  const client = await getMongoClient();
  const collection = client.db(dbName()).collection(COLLECTION);
  const key = { tenantId: access.identity.tenantId, userId: access.identity.userId };
  const current = await collection.findOne(key);
  const used = Math.max(0, Number(current?.sessionsUsed ?? 0));
  if (used >= limit) {
    return NextResponse.json(
      { allowed: false, sessionsLimit: limit, sessionsUsed: used, sessionsRemaining: 0, code: "session_limit_reached" },
      { status: 403 }
    );
  }
  const nextUsed = used + 1;
  await collection.updateOne(key, { $set: { ...key, sessionsUsed: nextUsed, updatedAt: new Date() } }, { upsert: true });
  return NextResponse.json({ allowed: true, sessionsLimit: limit, sessionsUsed: nextUsed, sessionsRemaining: Math.max(0, limit - nextUsed) });
}

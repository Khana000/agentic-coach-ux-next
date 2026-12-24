import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { requireAccess } from "../../../../lib/server/access";
import getMongoClient from "../../../../lib/mongodb";

export const dynamic = "force-dynamic";

const dbName = () => process.env["MONGO_DB_NAME"]?.trim() || "coaching";
const COLLECTION = "access_usage";

export async function GET(request: Request) {
  const access = await requireAccess(request);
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
  const access = await requireAccess(request);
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
  const claimed = await collection.findOneAndUpdate(
    { ...key, sessionsUsed: { $lt: limit } },
    { $inc: { sessionsUsed: 1 }, $set: { ...key, updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  if (claimed) {
    const nextUsed = Math.max(0, Number(claimed.sessionsUsed ?? used + 1));
    return NextResponse.json({ allowed: true, sessionsLimit: limit, sessionsUsed: nextUsed, sessionsRemaining: Math.max(0, limit - nextUsed) });
  }
  if (!current) {
    try {
      // The same identity always gets the same initial document ID. Concurrent first claims cannot create duplicate quota rows.
      const usageId = new ObjectId(createHash("sha256").update(JSON.stringify([key.tenantId, key.userId])).digest("hex").slice(0, 24));
      await collection.insertOne({ _id: usageId, ...key, sessionsUsed: 1, updatedAt: new Date() });
      return NextResponse.json({ allowed: true, sessionsLimit: limit, sessionsUsed: 1, sessionsRemaining: Math.max(0, limit - 1) });
    } catch {
      // Another concurrent request created the usage row; retry through the guarded update.
      const retry = await collection.findOneAndUpdate(
        { ...key, sessionsUsed: { $lt: limit } },
        { $inc: { sessionsUsed: 1 }, $set: { updatedAt: new Date() } },
        { returnDocument: "after" }
      );
      if (retry) {
        const retryUsed = Number(retry.sessionsUsed ?? limit);
        return NextResponse.json({ allowed: true, sessionsLimit: limit, sessionsUsed: retryUsed, sessionsRemaining: Math.max(0, limit - retryUsed) });
      }
    }
  }
  return NextResponse.json({ allowed: false, sessionsLimit: limit, sessionsUsed: limit, sessionsRemaining: 0, code: "session_limit_reached" }, { status: 403 });
}

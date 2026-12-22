import getMongoClient from "../mongodb";

type Bucket = { count: number; resetAt: number };
export type RateLimitResult = { ok: boolean; retryAfterSeconds: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;
const dbName = () => process.env["MONGO_DB_NAME"]?.trim() || "coaching";

/** Instance-local limiter retained for local development and deterministic unit/load tests. */
export const rateLimit = (key: string, limit: number, windowMs: number): RateLimitResult => {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size > MAX_BUCKETS) {
      buckets.forEach((value, bucketKey) => {
        if (value.resetAt <= now) buckets.delete(bucketKey);
      });
    }
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  return { ok: bucket.count <= limit, retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
};

/**
 * Shared fixed-window limiter. A window is represented by a deterministic MongoDB document id,
 * so every Vercel runtime instance increments the same atomic counter.
 */
export const distributedRateLimit = async (key: string, limit: number, windowMs: number, nowMs = Date.now()): Promise<RateLimitResult> => {
  if (process.env.NODE_ENV !== "production" && !process.env["MONGO_DB_CONNECTION_STRING"]?.trim()) return rateLimit(key, limit, windowMs);
  const safeWindow = Math.max(1_000, Math.floor(windowMs));
  const windowStart = Math.floor(nowMs / safeWindow) * safeWindow;
  const resetAt = windowStart + safeWindow;
  const id = `${key}:${windowStart}`;
  const client = await getMongoClient();
  const collection = client.db(dbName()).collection("rate_limits");
  const result = await collection.findOneAndUpdate(
    { _id: id as any },
    {
      $inc: { count: 1 },
      $setOnInsert: { createdAt: new Date(nowMs), expiresAt: new Date(resetAt + safeWindow), resetAt: new Date(resetAt) }
    } as any,
    { upsert: true, returnDocument: "after" }
  );
  const doc = (result && typeof result === "object" && "value" in result ? (result as any).value : result) as any;
  const count = Number(doc?.count ?? 1);
  return { ok: count <= limit, retryAfterSeconds: Math.max(1, Math.ceil((resetAt - nowMs) / 1000)) };
};

export const getClientIp = (request: Request) =>
  request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
  request.headers.get("x-real-ip")?.trim() ||
  "unknown";

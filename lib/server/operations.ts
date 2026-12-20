import getMongoClient from "../mongodb";
import { getAccessFromRequest, hasOwnerAccess, ownerOperationsConfigured } from "./access";

const metrics = ["text", "voice", "sessions", "calendar"] as const;
type Operation = typeof metrics[number];
type Totals = { requests: number; succeeded: number; declined: number; failed: number; totalMs: number; slow: number };
type Counter = Totals & { _id: string; audience: "customer" | "owner"; day: string; operation: Operation };
const empty = (): Totals => ({ requests: 0, succeeded: 0, declined: 0, failed: 0, totalMs: 0, slow: 0 });
const day = (date: Date) => date.toISOString().slice(0, 10);
const scope = () => process.env["VERCEL_ENV"] === "production" ? "production" : "preview";
const collection = async () => (await getMongoClient())
  .db(process.env["MONGO_DB_NAME"]?.trim() || "coaching")
  .collection<Counter & { scope: string }>("coaching_operations_daily_v1");

async function record(operation: Operation, audience: Counter["audience"], status: number, durationMs: number, now = new Date()) {
  const elapsed = Math.min(600_000, Math.max(0, Math.round(durationMs)));
  const segment = scope();
  const date = day(now);
  try {
    const counters = await collection();
    await counters.updateOne({ _id: [segment, date, operation, audience].join(":") }, {
      $setOnInsert: { scope: segment, day: date, operation, audience },
      $inc: {
        requests: 1, succeeded: status < 400 ? 1 : 0, declined: status >= 400 && status < 500 ? 1 : 0,
        failed: status >= 500 ? 1 : 0, totalMs: elapsed, slow: elapsed >= 2_000 ? 1 : 0,
      },
    }, { upsert: true });
  } catch {
    // Metrics never prevent customer coaching, and raw failures may contain storage details.
  }
}

/** Only bounded anonymous counters are recorded; never read or copy the request body. */
export async function measureOperation(operation: Operation, request: Request, handler: () => Promise<Response>) {
  if (!ownerOperationsConfigured()) return handler();
  const access = getAccessFromRequest(request);
  if (!access) return handler();
  const started = performance.now();
  let status = 500;
  try {
    const response = await handler();
    status = response.status;
    return response;
  } finally {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        record(operation, hasOwnerAccess(access) ? "owner" : "customer", status, performance.now() - started),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, 250); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/** Only call after server-side owner verification. Fixed 7-day range bounds work and output. */
export async function weeklyOperations(now = new Date()) {
  const since = new Date(now);
  since.setUTCDate(since.getUTCDate() - 6);
  const from = day(since);
  const to = day(now);
  const segment = scope();
  const counters = await collection();
  const documents = await counters.find({
    _id: { $gte: segment + ":" + from + ":", $lt: segment + ":" + to + ";" },
    scope: segment, day: { $gte: from, $lte: to },
  }, {
    projection: { _id: 0, audience: 1, operation: 1, requests: 1, succeeded: 1, declined: 1, failed: 1, totalMs: 1, slow: 1 },
    maxTimeMS: 2_000,
  }).limit(56).toArray();
  const rows = (["customer", "owner"] as const).map((audience) => ({
    audience,
    metrics: metrics.map((operation) => {
      const totals = empty();
      for (const counter of documents) {
        if (counter.operation !== operation || counter.audience !== audience) continue;
        for (const key of Object.keys(totals) as Array<keyof Totals>) totals[key] += counter[key] ?? 0;
      }
      return {
        operation, requests: totals.requests, succeeded: totals.succeeded, declined: totals.declined,
        failed: totals.failed, averageMs: totals.requests ? Math.round(totals.totalMs / totals.requests) : null,
        slow: totals.slow,
      };
    }),
  }));
  return { from, to, rows };
}

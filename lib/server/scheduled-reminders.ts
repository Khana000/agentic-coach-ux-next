import { randomUUID, timingSafeEqual } from "node:crypto";
import type { Filter } from "mongodb";
import { collectionFor, type ActionDocument } from "./action-storage";
import { recipientAllowListBlock, recipientRateLimitBlock } from "./delivery-guard";

export function isReminderWorkerAuthorized(value: string | null, secret: string | undefined) {
  if (!secret || secret.length < 32 || !value || value.length > 512) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(value);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

type Store = Awaited<ReturnType<typeof collectionFor>>;

const dueQuery = (now: Date): Filter<ActionDocument> => ({
  status: "open",
  reminderEmail: { $type: "string" },
  "reminderJob.state": { $in: ["pending", "sending"] },
  "reminderJob.nextAt": { $lte: now }
});

export async function dispatchScheduledReminders(options: {
  collection: Store;
  send: (email: string, id: string) => Promise<Response>;
  previewRecipient: string;
  now?: () => Date;
}) {
  const { collection, send, previewRecipient } = options;
  const clock = options.now ?? (() => new Date());
  const totals = { claimed: 0, sent: 0, failed: 0, retry: 0 };
  // Keep the Vercel invocation bounded even if multiple provider requests time out.
  for (let i = 0; i < 5; i++) {
    const now = clock();
    const lease = randomUUID();
    const doc = await collection.findOneAndUpdate(
      dueQuery(now),
      { $set: { "reminderJob.state": "sending", "reminderJob.lease": lease, "reminderJob.nextAt": new Date(+now + 120_000) },
        $inc: { "reminderJob.attempts": 1 } },
      { sort: { "reminderJob.nextAt": 1 }, returnDocument: "after" }
    );
    if (!doc?.reminderJob) break;
    totals.claimed++;
    const job = doc.reminderJob;
    const ownership = { _id: doc._id, tenantId: doc.tenantId, userId: doc.userId, status: "open" as const,
      "reminderJob.id": job.id, "reminderJob.lease": lease };
    const email = doc.reminderEmail ?? "";
    let state: "sent" | "failed" | "pending" = "failed";
    let retryMs = Math.min(60, 2 ** Math.min(6, job.attempts)) * 60_000;
    // Re-read immediately before send: a cancellation or reschedule invalidates the lease.
    if (!(await collection.findOne(ownership, { projection: { _id: 1 } }))) continue;
    if (+clock() < +job.expiresAt && email === previewRecipient && !recipientAllowListBlock(email)) {
      const brake = recipientRateLimitBlock(email);
      if (brake) {
        state = "pending";
        retryMs = Math.max(retryMs, (brake.retryAfterSeconds ?? 60) * 1000);
      } else {
        try {
          const response = await send(email, job.id);
          if (response.ok) state = "sent";
          else if ([408, 409, 425, 429].includes(response.status) || response.status >= 500) state = "pending";
        } catch {
          state = "pending";
        }
      }
    }
    const nextAt = new Date(+clock() + retryMs);
    if (state === "pending" && +nextAt >= +job.expiresAt) state = "failed";
    const result = await collection.updateOne(ownership, { $set: { "reminderJob.state": state, "reminderJob.nextAt": nextAt } });
    if (result.matchedCount) totals[state === "pending" ? "retry" : state]++;
  }
  return totals;
}

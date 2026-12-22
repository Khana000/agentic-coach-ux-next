import { NextResponse } from "next/server";
import { getReminderPreviewPrefix } from "../../../../lib/server/preview-collections";
import { collectionFor } from "../../../../lib/server/action-storage";
import { dispatchScheduledReminders, isReminderWorkerAuthorized } from "../../../../lib/server/scheduled-reminders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const notFound = () => NextResponse.json({ error: "Not found." }, { status: 404 });
  // Phase 6 is preview-only. A future production rollout needs separate approval.
  if (process.env.VERCEL_ENV === "production" || process.env.SCHEDULED_REMINDERS_ENABLED !== "true") return notFound();
  if (!isReminderWorkerAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) return notFound();
  const previewRecipient = process.env.SCHEDULED_REMINDERS_TEST_RECIPIENT?.trim().toLowerCase();
  const from = process.env.ACTION_PLAN_FROM_EMAIL?.trim() || process.env.CALENDAR_FROM_EMAIL?.trim();
  const key = process.env.RESEND_API_KEY;
  if (!getReminderPreviewPrefix() || !previewRecipient || !from || !key) return NextResponse.json({ error: "Reminder delivery is not configured." }, { status: 503 });
  try {
    const collection = await collectionFor();
    const result = await dispatchScheduledReminders({ collection, previewRecipient, send: (email, id) =>
      fetch("https://api.resend.com/emails", {
        method: "POST",
        signal: AbortSignal.timeout(7000),
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": `coaching-reminder/${id}` },
        // No coaching text, action title, or transcript goes to the email provider.
        body: JSON.stringify({ from, to: [email], subject: "Your Agentic Coach action reminder",
          text: "An action you scheduled is due for a reminder. Open your Action Hub to review it." })
      }) });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Reminder processing failed. Retry this run." }, { status: 503 });
  }
}

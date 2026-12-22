import { NextResponse } from "next/server";
import { claimDueReminders, completeClaimedReminder, failClaimedReminder } from "../../../../lib/server/action-storage";
import { recipientAllowListBlock, recipientRateLimitBlock } from "../../../../lib/server/delivery-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const authorised = (request: Request) => {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  return request.headers.get("authorization") === `Bearer ${secret}`;
};

export async function GET(request: Request) {
  if (!authorised(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json({ error: "Reminder delivery is not configured.", code: "not_configured" }, { status: 503 });
  }

  const now = new Date();
  const reminders = await claimDueReminders(now, 50);
  let sent = 0;
  let failed = 0;

  for (const reminder of reminders) {
    const allowBlock = recipientAllowListBlock(reminder.reminderEmail);
    const rateBlock = allowBlock ?? recipientRateLimitBlock(reminder.reminderEmail);
    if (rateBlock) {
      failed += 1;
      await failClaimedReminder(reminder.id, rateBlock.code, now);
      continue;
    }
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `action-reminder-${reminder.id}-${reminder.reminderAt}`
        },
        body: JSON.stringify({
          from: process.env.ACTION_PLAN_FROM_EMAIL?.trim() || "Agentic Coach <coach@agenticcoach.org>",
          to: [reminder.reminderEmail],
          subject: `Action reminder: ${reminder.title}`,
          text: `A reminder from your coaching Action Hub:\n\n${reminder.title}\n\nOpen your Action Hub to review or mark this action complete.`
        })
      });
      if (!response.ok) {
        failed += 1;
        await failClaimedReminder(reminder.id, `delivery_${response.status}`, now);
        continue;
      }
      await completeClaimedReminder(reminder.id, now);
      sent += 1;
    } catch {
      failed += 1;
      await failClaimedReminder(reminder.id, "delivery_unreachable", now);
    }
  }

  return NextResponse.json({ ok: true, claimed: reminders.length, sent, failed });
}

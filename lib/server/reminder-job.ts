import { buildPlanIcs, isIsoDate, londonToday, isValidRecipientEmail } from "../action-plan";
import { dueReminder, londonClock } from "../action-record";
import { collectionFor } from "./action-storage";
import { parseMailbox, buildCalendarInviteDelivery } from "./calendar-invite-message";
import { recipientAllowListBlock } from "./delivery-guard";

export async function deliverReminders(now = new Date(), send = fetch) {
  const from = process.env.CALENDAR_FROM_EMAIL || "";
  const organizer = parseMailbox(from);
  const token = process.env.RESEND_API_KEY;
  if (!organizer || !token || !process.env.DELIVERY_ALLOWED_RECIPIENTS?.trim()) {
    throw new Error("Set the calendar sender, Resend key and UAT recipient allow-list.");
  }
  const actions = await collectionFor();
  const today = londonToday(now);
  const time = londonClock(now);
  const counts = { sent: 0, failed: 0 };
  const cursor = actions.find({ status: "open", reminderEmail: { $type: "string" }, dueAt: { $type: "string" } });
  for await (const action of cursor) {
    const { dueAt, reminderEmail: email, scheduleVersion: version, title, _id } = action;
    if (!version || !isIsoDate(dueAt) || !email || !isValidRecipientEmail(email) || recipientAllowListBlock(email))
      continue;
    const due = dueReminder(action, today, time);
    if (due ? action.remindedOn === today : action.invitedVersion === version) continue;
    const filter = { _id, status: "open" as const, scheduleVersion: version, reminderEmail: email };
    const id = _id.toString();
    const key = due ? id + "-daily-" + today : id + "-invite-" + version;
    const ics = due
      ? ""
      : buildPlanIcs(
          [
            {
              id,
              activity: title,
              dueDate: dueAt,
              time: action.dueTime || "09:00",
              durationMinutes: 30,
            },
          ],
          {
            actionId: id,
            now: new Date(action.updatedAt),
            method: "REQUEST",
            attendeeEmail: email,
            organizerEmail: organizer.email,
            organizerName: organizer.name,
            sequence: version,
          },
        );
    const payload = due
      ? {
          from,
          to: [email],
          subject: "Coaching action reminder",
          text:
            "Your open action: " +
            title +
            "\nDue " +
            dueAt +
            " at " +
            (action.dueTime || "09:00") +
            " UK time. Mark it done in the Action Hub to stop reminders.",
        }
      : buildCalendarInviteDelivery({ from, toEmail: email, toName: "Coachee", actionText: title, ics }).payload;
    try {
      if (!(await actions.findOne(filter))) continue;
      const response = await send("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token, "Idempotency-Key": key },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error("Delivery failed");
      await actions.updateOne(filter, { $set: due ? { remindedOn: today } : { invitedVersion: version } });
      counts.sent++;
    } catch {
      counts.failed++;
    }
  }
  return counts;
}

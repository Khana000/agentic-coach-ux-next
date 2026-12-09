import { buildPlanIcs, isValidRecipientEmail } from "../action-plan";
import { buildCalendarInviteDelivery, parseMailbox, validateInviteWindow } from "./calendar-invite-message";
import { recipientAllowListBlock, recipientRateLimitBlock, type DeliveryBlock } from "./delivery-guard";
import { asOptionalString, errorPayload, readJsonBody, successOf } from "./request-validation";

type CalendarInviteRequest = {
  toEmail?: string;
  coacheeName?: string;
  actionText?: string;
  startAt?: string;
  endAt?: string;
};

export type PreparedInvite =
  | {
      ok: false;
      status: number;
      body: { error: string; code?: string };
      headers?: Record<string, string>;
      payload?: undefined;
    }
  | {
      ok: true;
      payload: ReturnType<typeof buildCalendarInviteDelivery>["payload"];
      status?: undefined;
      body?: undefined;
      headers?: undefined;
    };

const fail = (status: number, error: string, code?: string): PreparedInvite => ({
  ok: false,
  status,
  body: code ? { error, code } : { error }
});

const fromBlock = (block: DeliveryBlock): PreparedInvite => ({
  ok: false,
  status: block.status,
  body: { error: block.error, code: block.code },
  headers: block.retryAfterSeconds ? { "Retry-After": String(block.retryAfterSeconds) } : undefined
});

const toLondonParts = (date: Date) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
};

/**
 * Validates a calendar-invite body and builds the Resend payload. Does not send.
 * The route calls this after the access check.
 */
export const prepareCalendarInvite = async (request: Request): Promise<PreparedInvite> => {
  const parsed = await readJsonBody(request);
  const parsedError = errorPayload(parsed);
  if (parsedError) return fail(parsedError.status, parsedError.error);

  const payload = successOf(parsed).value as CalendarInviteRequest;
  const toEmailField = asOptionalString(payload.toEmail, "toEmail", 254);
  const toEmailFieldError = errorPayload(toEmailField);
  if (toEmailFieldError) return fail(toEmailFieldError.status, toEmailFieldError.error);
  const actionTextField = asOptionalString(payload.actionText, "actionText", 300);
  const actionTextFieldError = errorPayload(actionTextField);
  if (actionTextFieldError) return fail(actionTextFieldError.status, actionTextFieldError.error);
  const coacheeNameField = asOptionalString(payload.coacheeName, "coacheeName", 100);
  const coacheeNameFieldError = errorPayload(coacheeNameField);
  if (coacheeNameFieldError) return fail(coacheeNameFieldError.status, coacheeNameFieldError.error);

  const toEmail = successOf(toEmailField).value?.trim();
  const actionText = successOf(actionTextField).value?.trim();
  const coacheeName = successOf(coacheeNameField).value?.trim() || "Coachee";

  if (!toEmail || !actionText) return fail(400, "Missing toEmail or actionText.");
  if (!isValidRecipientEmail(toEmail)) return fail(400, "Enter a single valid email address.", "invalid_recipient");

  const allowBlock = recipientAllowListBlock(toEmail);
  if (allowBlock) return fromBlock(allowBlock);
  if (actionText.length > 300 || /[\r\n]/.test(actionText) || /[\r\n]/.test(coacheeName) || coacheeName.length > 100) {
    return fail(400, "Invalid invite details.", "invalid_payload");
  }

  const window = validateInviteWindow({ startAt: payload.startAt, endAt: payload.endAt });
  if (!window.ok) return fail(window.status, window.error, window.code);

  const resendApiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.CALENDAR_FROM_EMAIL;
  if (!resendApiKey || !fromEmail) {
    console.error("[calendar-invite] Not configured: set RESEND_API_KEY and CALENDAR_FROM_EMAIL.");
    return fail(503, "Calendar invites are not available right now.", "not_configured");
  }

  const organizer = parseMailbox(fromEmail);
  if (!organizer) {
    console.error("[calendar-invite] CALENDAR_FROM_EMAIL must be a single address, or Name <address>.");
    return fail(503, "Calendar invites are not available right now.", "not_configured");
  }

  const rateBlock = recipientRateLimitBlock(toEmail);
  if (rateBlock) return fromBlock(rateBlock);

  const londonStart = toLondonParts(window.start);
  const durationMinutes = Math.max(5, Math.min(480, Math.round((window.end.getTime() - window.start.getTime()) / 60000) || 30));
  const ics = buildPlanIcs(
    [{ id: "a1", activity: actionText, dueDate: londonStart.date, time: londonStart.time, durationMinutes }],
    {
      method: "REQUEST",
      attendeeEmail: toEmail,
      attendeeName: coacheeName,
      organizerEmail: organizer.email,
      organizerName: organizer.name,
      sequence: 0
    }
  );
  return {
    ok: true,
    payload: buildCalendarInviteDelivery({ from: fromEmail, toEmail, toName: coacheeName, actionText, ics }).payload
  };
};

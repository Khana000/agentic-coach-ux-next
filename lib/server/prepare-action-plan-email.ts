import { isValidRecipientEmail } from "../action-plan";
import { recipientAllowListBlock, recipientRateLimitBlock, type DeliveryBlock } from "./delivery-guard";
import { asOptionalString, errorPayload, readJsonBody, successOf } from "./request-validation";

type ActionPlanEmailRequest = {
  toEmail?: string;
  coacheeName?: string;
  subject?: string;
  summary?: string;
  actions?: string[];
};

type EmailPayload = { from: string; to: string[]; subject: string; text: string };

export type PreparedEmail =
  | {
      ok: false;
      status: number;
      body: { error: string; code?: string };
      headers?: Record<string, string>;
      payload?: undefined;
    }
  | {
      ok: true;
      payload: EmailPayload;
      status?: undefined;
      body?: undefined;
      headers?: undefined;
    };

const fail = (status: number, error: string, code?: string): PreparedEmail => ({
  ok: false,
  status,
  body: code ? { error, code } : { error }
});

const fromBlock = (block: DeliveryBlock): PreparedEmail => ({
  ok: false,
  status: block.status,
  body: { error: block.error, code: block.code },
  headers: block.retryAfterSeconds ? { "Retry-After": String(block.retryAfterSeconds) } : undefined
});

/** Validates an action-plan email and builds the Resend payload. Does not send. */
export const prepareActionPlanEmail = async (request: Request): Promise<PreparedEmail> => {
  const parsed = await readJsonBody(request);
  const parsedError = errorPayload(parsed);
  if (parsedError) return fail(parsedError.status, parsedError.error);

  const payload = successOf(parsed).value as ActionPlanEmailRequest;
  const toEmailField = asOptionalString(payload.toEmail, "toEmail", 254);
  const toEmailFieldError = errorPayload(toEmailField);
  if (toEmailFieldError) return fail(toEmailFieldError.status, toEmailFieldError.error);
  const coacheeNameField = asOptionalString(payload.coacheeName, "coacheeName", 100);
  const coacheeNameFieldError = errorPayload(coacheeNameField);
  if (coacheeNameFieldError) return fail(coacheeNameFieldError.status, coacheeNameFieldError.error);
  const summaryField = asOptionalString(payload.summary, "summary");
  const summaryFieldError = errorPayload(summaryField);
  if (summaryFieldError) return fail(summaryFieldError.status, summaryFieldError.error);

  const toEmail = successOf(toEmailField).value?.trim();
  const coacheeName = successOf(coacheeNameField).value?.trim() || "Coachee";
  const summary = successOf(summaryField).value?.trim() || "";
  const actions = Array.isArray(payload.actions) ? payload.actions.map((item) => String(item).trim()).filter(Boolean) : [];

  if (!toEmail) return fail(400, "Missing toEmail.");
  if (!isValidRecipientEmail(toEmail)) return fail(400, "Enter a single valid email address.", "invalid_recipient");

  const allowBlock = recipientAllowListBlock(toEmail);
  if (allowBlock) return fromBlock(allowBlock);
  if (!summary && actions.length === 0) return fail(400, "No action-plan content to email.");

  const resendApiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.ACTION_PLAN_FROM_EMAIL || process.env.CALENDAR_FROM_EMAIL;
  if (!resendApiKey || !fromEmail) {
    console.error("[action-plan-email] Not configured: set RESEND_API_KEY and ACTION_PLAN_FROM_EMAIL (or CALENDAR_FROM_EMAIL).");
    return fail(503, "Email delivery is not available right now.", "not_configured");
  }

  const rateBlock = recipientRateLimitBlock(toEmail);
  if (rateBlock) return fromBlock(rateBlock);

  const subject = payload.subject?.trim() || "Your Agentic Coach action plan";
  const actionsBlock = actions.length > 0 ? actions.map((item, index) => `${index + 1}. ${item}`).join("\n") : "No explicit action bullets were provided.";
  const text = [
    `Hi ${coacheeName},`,
    "",
    "Here is your action plan from the coaching session:",
    "",
    summary || "(No summary provided)",
    "",
    "Actions:",
    actionsBlock,
    "",
    "Best,",
    "Agentic Coach"
  ].join("\n");

  return { ok: true, payload: { from: fromEmail, to: [toEmail], subject, text } };
};

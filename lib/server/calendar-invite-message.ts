import { isValidRecipientEmail } from "../action-plan";

/** What Gmail and Outlook need on the calendar MIME part to offer Accept / Decline. */
export const CALENDAR_REQUEST_CONTENT_TYPE = 'text/calendar; charset="UTF-8"; method=REQUEST';

const INLINE_FILENAME = "invite.ics";
const ATTACHMENT_FILENAME = "agentic-coach-action.ics";
const INLINE_CONTENT_ID = "agentic-coach-invite";

export type Mailbox = { name: string; email: string };

/** `Agentic Coach <coach@agenticcoach.org>` or a bare address. Rejects anything that is not one mailbox. */
export const parseMailbox = (value: string): Mailbox | null => {
  const trimmed = String(value ?? "").trim();
  const angled = trimmed.match(/^(.*)<([^<>]+)>\s*$/);
  let name = "";
  let email = trimmed;
  if (angled) {
    name = angled[1]
      .trim()
      .replace(/^"(.*)"$/, "$1")
      .replace(/\\"/g, '"')
      .trim();
    email = angled[2].trim();
  }
  if (!isValidRecipientEmail(email)) return null;
  return { name: name || "Agentic Coach", email };
};

const formatMailbox = (mailbox: Mailbox) => {
  if (!mailbox.name || mailbox.name === mailbox.email) return mailbox.email;
  if (/^[\w .'-]+$/.test(mailbox.name) && mailbox.name === mailbox.name.trim()) {
    return `${mailbox.name} <${mailbox.email}>`;
  }
  return `"${mailbox.name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}" <${mailbox.email}>`;
};

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const headerSafe = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();

/** RFC 2047 encoded-word for a subject that is not plain ASCII. */
const encodeSubject = (value: string) => {
  const subject = headerSafe(value);
  if (/^[\x20-\x7E]*$/.test(subject)) return subject;
  const encoded = Buffer.from(subject, "utf8").toString("base64");
  const chunks: string[] = [];
  for (let index = 0; index < encoded.length; index += 48) {
    chunks.push(`=?UTF-8?B?${encoded.slice(index, index + 48)}?=`);
  }
  return chunks.join("\r\n ");
};

const wrapBase64 = (value: string) => value.replace(/.{1,76}/g, (chunk) => `${chunk}\r\n`).replace(/\r\n$/, "");

export type InviteWindow =
  | { ok: true; start: Date; end: Date; status?: undefined; code?: undefined; error?: undefined }
  | {
      ok: false;
      status: 400;
      code: "missing_start" | "invalid_start" | "start_in_past" | "invalid_end";
      error: string;
      start?: undefined;
      end?: undefined;
    };

/** A calendar invite needs an explicit future start. Missing start is not "now". */
export const validateInviteWindow = (input: { startAt: unknown; endAt?: unknown; now?: Date }): InviteWindow => {
  const now = input.now ?? new Date();
  if (typeof input.startAt !== "string" || !input.startAt.trim()) {
    return { ok: false, status: 400, code: "missing_start", error: "A start time is required." };
  }
  const start = new Date(input.startAt);
  if (Number.isNaN(start.getTime())) {
    return { ok: false, status: 400, code: "invalid_start", error: "That start time isn't a valid date." };
  }
  if (start.getTime() < now.getTime()) {
    return { ok: false, status: 400, code: "start_in_past", error: "The start time is in the past. Choose a future date and time." };
  }

  if (input.endAt == null || input.endAt === "") {
    return { ok: true, start, end: new Date(start.getTime() + 30 * 60 * 1000) };
  }
  if (typeof input.endAt !== "string") {
    return { ok: false, status: 400, code: "invalid_end", error: "That end time isn't a valid date." };
  }
  const end = new Date(input.endAt);
  if (Number.isNaN(end.getTime())) {
    return { ok: false, status: 400, code: "invalid_end", error: "That end time isn't a valid date." };
  }
  if (end.getTime() <= start.getTime()) {
    return { ok: false, status: 400, code: "invalid_end", error: "The end time must be after the start time." };
  }
  return { ok: true, start, end };
};

export type CalendarInviteDelivery = {
  /** RFC 5322 iMIP message: inline text/calendar inside multipart/alternative, plus a method=REQUEST file. */
  mime: string;
  payload: {
    from: string;
    to: string[];
    subject: string;
    text: string;
    html: string;
    headers: { "Content-Class": string };
    attachments: Array<{ filename: string; content: string; content_type: string; content_id?: string }>;
  };
};

/**
 * Builds the invite Resend sends, and the raw MIME that message corresponds to.
 * Resend has no raw-MIME API, so the JSON payload asks for the same two calendar parts:
 * an inline part (content_id, so Content-Disposition is inline) and a file attachment.
 * Both use content_type text/calendar; method=REQUEST. The ICS itself carries METHOD, ORGANIZER and SEQUENCE.
 */
export const buildCalendarInviteDelivery = (input: {
  from: string;
  toEmail: string;
  toName: string;
  actionText: string;
  ics: string;
}): CalendarInviteDelivery => {
  const organizer = parseMailbox(input.from);
  const fromHeader = organizer ? formatMailbox(organizer) : headerSafe(input.from);
  const toName = headerSafe(input.toName) || "Coachee";
  const actionText = headerSafe(input.actionText);
  const subject = `Coaching calendar invite: ${actionText}`;
  const text = [`Hi ${toName},`, "", `Attached is your coaching calendar invite for: ${actionText}`, "", "Best,", "Agentic Coach"].join("\r\n");
  const html = `<p>Hi ${escapeHtml(toName)},</p>\r\n<p>Attached is your coaching calendar invite for: ${escapeHtml(actionText)}</p>\r\n<p>Best,<br>Agentic Coach</p>`;
  const ics = input.ics.endsWith("\r\n") ? input.ics : `${input.ics.replace(/\n/g, "\r\n")}\r\n`;
  const encoded = Buffer.from(ics, "utf8").toString("base64");
  const contentType = CALENDAR_REQUEST_CONTENT_TYPE;
  const mixed = "ac-mixed-7f3a";
  const alt = "ac-alt-7f3a";
  const mime = [
    "MIME-Version: 1.0",
    `From: ${fromHeader}`,
    `To: ${formatMailbox({ name: toName, email: input.toEmail })}`,
    `Subject: ${encodeSubject(subject)}`,
    "Content-Class: urn:content-classes:calendarmessage",
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    "",
    `--${mixed}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    "",
    `--${alt}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    text,
    "",
    `--${alt}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    html,
    "",
    `--${alt}`,
    `Content-Type: ${contentType}`,
    "Content-Transfer-Encoding: 8bit",
    `Content-Disposition: inline; filename="${INLINE_FILENAME}"`,
    "",
    ics.replace(/\r\n$/, ""),
    `--${alt}--`,
    `--${mixed}`,
    `Content-Type: ${contentType}; name="${ATTACHMENT_FILENAME}"`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="${ATTACHMENT_FILENAME}"`,
    "",
    wrapBase64(encoded),
    `--${mixed}--`,
    ""
  ].join("\r\n");

  return {
    mime,
    payload: {
      from: fromHeader,
      to: [input.toEmail],
      subject,
      text,
      html,
      headers: { "Content-Class": "urn:content-classes:calendarmessage" },
      attachments: [
        { filename: INLINE_FILENAME, content: encoded, content_type: contentType, content_id: INLINE_CONTENT_ID },
        { filename: ATTACHMENT_FILENAME, content: encoded, content_type: contentType }
      ]
    }
  };
};

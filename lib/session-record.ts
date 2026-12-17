import { acceptedVoicePlan } from "./agreement";
// Shared by the browser and /api/sessions. Builds the record saved at the end of a
// coaching session: transcript, a short summary, and the action plan. No secrets.

import {
  formatDueDate,
  isIsoDate,
  isSafetySignpostingText,
  londonToday,
  normalisePlanItems,
  type PlanItem
} from "./action-plan";
import { errorPayload, isPlainObject, parseSessionMessages, successOf } from "./server/request-validation";

export const SESSION_STORAGE_ERROR = "Session storage is temporarily unavailable.";
export const SESSION_NOTHING_TO_SAVE =
  "A session needs at least one message from you before it can be saved.";

const MAX_HUB_ITEMS = 12;
const MAX_ACTIONS = 6;

export type SessionSafety = "risk" | "conduct" | "clinical";

export type SessionMessage = {
  role: "user" | "assistant";
  content: string;
  safety?: SessionSafety;
};

export type SessionAction = {
  title: string;
  when?: string;
};

export type SessionSummary = {
  bullets: string[];
  insights: string[];
  actions: SessionAction[];
};

export type SessionSavePayload = {
  title: string;
  context?: string;
  style?: "text" | "voice";
  coachGender?: "male" | "female";
  messages: SessionMessage[];
  summary: SessionSummary;
  plan?: PlanItem[];
  planConfirmed?: boolean;
  actionHubItems?: string[];
  actionDueDates?: Record<string, string>;
};

const clip = (value: string, max: number) => value.replace(/\s+/g, " ").trim().slice(0, max);

const stripMarkdown = (value: string) =>
  value
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const WELCOME_SNIPPET = "what outcome would make this coaching session most valuable";
const SHORT_AFFIRMATION = /^(yes|yeah|yep|ok|okay|sure|no|nah|nope|fine|thanks|thank you)\.?$/i;

const fail = (status: number, error: string) => ({ ok: false as const, error, status });

const readHubItems = (raw: unknown): { ok: true; items: string[] } | { ok: false; error: string; status: number } => {
  if (raw === undefined || raw === null) return { ok: true, items: [] };
  if (!Array.isArray(raw)) return fail(400, "Action hub items must be an array.");
  const items: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") return fail(400, "Each action hub item must be a string.");
    const text = clip(entry, 200);
    if (text.length < 3 || isSafetySignpostingText(text)) continue;
    if (items.some((existing) => existing.toLowerCase() === text.toLowerCase())) continue;
    items.push(text);
    if (items.length >= MAX_HUB_ITEMS) break;
  }
  return { ok: true, items };
};

const readDueDates = (
  raw: unknown,
  items: string[]
): { ok: true; dates: Record<string, string> } | { ok: false; error: string; status: number } => {
  if (raw === undefined || raw === null) return { ok: true, dates: {} };
  if (!isPlainObject(raw)) return fail(400, "Action due dates must be an object.");
  const allowed = new Set(items.map((item) => item.toLowerCase()));
  const dates: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const activity = items.find((item) => item.toLowerCase() === key.toLowerCase());
    if (!activity || !allowed.has(activity.toLowerCase())) continue;
    if (!isIsoDate(value)) continue;
    dates[activity] = value;
  }
  return { ok: true, dates };
};

const summaryFrom = (messages: SessionMessage[], plan: PlanItem[]): SessionSummary => {
  const userLines = messages
    .filter((message) => message.role === "user")
    .map((message) => clip(message.content, 180))
    .filter((line) => line.length >= 12 && !SHORT_AFFIRMATION.test(line));
  const fallbackUser = messages
    .filter((message) => message.role === "user")
    .map((message) => clip(message.content, 180));
  const bullets = (userLines.length ? userLines : fallbackUser).slice(0, 3);

  const insights = messages
    .filter((message) => message.role === "assistant" && !message.safety)
    .map((message) =>
      clip(
        stripMarkdown(message.content)
          .replace(/^(reflection|focus plan|first step)\b[:\s-]*/i, "")
          .split(/(?<=\.)\s+/)
          .slice(0, 2)
          .join(" "),
        220
      )
    )
    .filter(
      (line) =>
        line.length >= 40 &&
        !line.toLowerCase().includes(WELCOME_SNIPPET) &&
        !/hopefully you found this of use/i.test(line) &&
        !/^coaching session ended\.?$/i.test(line)
    )
    .slice(-2);

  const actions: SessionAction[] = plan.slice(0, MAX_ACTIONS).map((item) => {
    const when = [item.dueDate ? formatDueDate(item.dueDate) : "", item.time ? `at ${item.time}` : ""]
      .filter(Boolean)
      .join(" ");
    return when ? { title: item.activity, when } : { title: item.activity };
  });

  return { bullets, insights, actions };
};

/**
 * Validate a save body and build the document fields (without owner or timestamps).
 * Returns nothing-to-save when the transcript has no message from the coachee.
 * The summary and, when only hub text was sent, the dated plan are derived here
 * so the stored record does not depend on the browser's wording.
 */
export const prepareSessionSave = (
  body: unknown,
  today: string = londonToday()
): { ok: true; payload: SessionSavePayload } | { ok: false; error: string; status: number } => {
  if (!isPlainObject(body)) return fail(400, "Request body must be a JSON object.");

  const parsedMessages = parseSessionMessages(body.messages);
  const parsedMessagesError = errorPayload(parsedMessages);
  if (parsedMessagesError) return fail(parsedMessagesError.status, parsedMessagesError.error);
  const messages = successOf(parsedMessages).messages;
  if (!messages.some((message) => message.role === "user")) return fail(400, SESSION_NOTHING_TO_SAVE);

  if (body.plan !== undefined && body.plan !== null && !Array.isArray(body.plan)) {
    return fail(400, "Action plan must be an array.");
  }

  const hub = readHubItems(body.actionHubItems);
  const hubError = errorPayload(hub);
  if (hubError) return fail(hubError.status, hubError.error);
  const hubItems = successOf(hub).items;
  const dueDates = readDueDates(body.actionDueDates, hubItems);
  const dueError = errorPayload(dueDates);
  if (dueError) return fail(dueError.status, dueError.error);
  const dates = successOf(dueDates).dates;

  const resolvedToday = isIsoDate(today) ? today : londonToday();
  let plan = Array.isArray(body.plan) ? normalisePlanItems(body.plan, resolvedToday, { restore: true }) : [];
  // Replay explicit spoken agreement if the voice callback did not populate a plan.
  // Retain safety turns as boundaries; they must never become coaching actions.
  const recovered = !plan.length && !hubItems.length ? acceptedVoicePlan(
    messages.map(message => message.safety ? { role: "assistant", content: "" } : message), resolvedToday
  ) : [];
  if (recovered.length) plan = recovered;
  if (!plan.length && hubItems.length) {
    const dated = hubItems.filter((item) => dates[item]);
    const undated = hubItems.filter((item) => !dates[item]);
    plan = [
      ...normalisePlanItems(
        dated.map((activity, index) => ({
          id: `saved-${index + 1}`,
          activity,
          dueDate: dates[activity],
          time: null,
          durationMinutes: null
        })),
        resolvedToday,
        { restore: true }
      ),
      ...normalisePlanItems(
        undated.map((activity) => ({ activity })),
        resolvedToday
      )
    ].slice(0, MAX_ACTIONS);
  }

  const firstUser = messages.find((message) => message.role === "user")?.content ?? "";
  const requestedTitle = typeof body.title === "string" ? clip(body.title, 120) : "";
  const title = requestedTitle || clip(firstUser, 120) || "Coaching session";
  const context = typeof body.context === "string" ? clip(body.context, 40) : "";
  const style = body.style === "text" || body.style === "voice" ? body.style : undefined;
  const coachGender = body.coachGender === "male" || body.coachGender === "female" ? body.coachGender : undefined;

  const payload: SessionSavePayload = {
    title,
    messages,
    summary: summaryFrom(messages, plan),
    ...(context ? { context } : {}),
    ...(style ? { style } : {}),
    ...(coachGender ? { coachGender } : {}),
    ...(plan.length ? { plan, ...((body.planConfirmed === true || recovered.length > 0) ? { planConfirmed: true } : {}) } : {}),
    ...(hubItems.length ? { actionHubItems: hubItems } : {}),
    ...(Object.keys(dates).length ? { actionDueDates: dates } : {})
  };
  return { ok: true, payload };
};

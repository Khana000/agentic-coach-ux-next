// Agreed coaching actions, shared by the browser and /api/actions.
// Pure helpers only: ids, status, check-in wording and reminder matching. No secrets.

import { formatDueDate, isIsoDate, isSafetySignpostingText } from "./action-plan";
import { isPlainObject } from "./server/request-validation";

export const ACTION_STORAGE_ERROR = "Action storage is temporarily unavailable.";
export const MAX_AGREED_ACTIONS = 6;
const RECENT_DONE_DAYS = 21;

export type ActionStatus = "open" | "done";

export type TrackedAction = {
  id: string;
  sessionId: string;
  title: string;
  status: ActionStatus;
  completedAt: string | null;
  dueAt: string | null;
  reminderEmail?: string | null;
  reminderAt?: string | null;
};

export type AgreedAction = {
  title: string;
  dueAt: string | null;
};

export type ActionDraft = AgreedAction & {
  actionKey: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const TITLE_STOP_WORDS = new Set([
  "a", "an", "the", "to", "for", "and", "of", "my", "on", "in", "at", "with", "your", "you", "from", "that", "this"
]);

const utcMs = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));

export const normaliseActionTitle = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 200);

export const actionKeyFor = (title: string) => normaliseActionTitle(title).toLowerCase();

const pushAgreed = (items: AgreedAction[], title: string, dueAt: unknown) => {
  const text = normaliseActionTitle(title);
  if (text.length < 3 || isSafetySignpostingText(text)) return;
  if (items.some((item) => item.title.toLowerCase() === text.toLowerCase())) return;
  if (items.length >= MAX_AGREED_ACTIONS) return;
  items.push({ title: text, dueAt: isIsoDate(dueAt) ? dueAt : null });
};

type SessionActionSource = {
  plan?: Array<{ activity?: string; dueDate?: string | null }> | null;
  planConfirmed?: boolean;
  actionHubItems?: string[] | null;
  actionDueDates?: Record<string, string> | null;
};

/**
 * Actions the coachee agreed: a confirmed plan, or items already in the Action Hub.
 * An unconfirmed draft is not stored as progress.
 */
export const agreedActionsFromSession = (payload: SessionActionSource): AgreedAction[] => {
  const items: AgreedAction[] = [];
  if (payload.planConfirmed && Array.isArray(payload.plan)) {
    for (const item of payload.plan) {
      pushAgreed(items, String(item?.activity ?? ""), item?.dueDate ?? null);
    }
    return items;
  }

  if (Array.isArray(payload.actionHubItems)) {
    for (const raw of payload.actionHubItems) {
      const title = normaliseActionTitle(String(raw ?? ""));
      const due = payload.actionDueDates
        ? Object.entries(payload.actionDueDates).find(([key]) => key.toLowerCase() === title.toLowerCase())?.[1]
        : undefined;
      pushAgreed(items, title, due);
    }
  }
  return items;
};

export const draftsFromAgreed = (items: AgreedAction[]): ActionDraft[] =>
  items.map((item) => ({ ...item, actionKey: actionKeyFor(item.title) }));

export type ActionPatch = {
  status?: ActionStatus;
  dueAt?: string | null;
  reminderEmail?: string | null;
  reminderAt?: string | null;
};

export const parseActionPatch = (
  body: unknown
): { ok: true; patch: ActionPatch } | { ok: false; error: string; status: number } => {
  if (!isPlainObject(body)) return { ok: false, error: "Request body must be a JSON object.", status: 400 };
  const patch: ActionPatch = {};
  if (body.status !== undefined) {
    if (body.status !== "open" && body.status !== "done") {
      return { ok: false, error: "Status must be open or done.", status: 400 };
    }
    patch.status = body.status;
  }
  if (body.dueAt !== undefined) {
    if (body.dueAt !== null && !isIsoDate(body.dueAt)) {
      return { ok: false, error: "Due date must be YYYY-MM-DD or null.", status: 400 };
    }
    patch.dueAt = body.dueAt === null ? null : String(body.dueAt);
  }
  if (body.reminderEmail !== undefined) {
    if (body.reminderEmail !== null && (typeof body.reminderEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.reminderEmail.trim()))) {
      return { ok: false, error: "Reminder email must be a valid email address or null.", status: 400 };
    }
    patch.reminderEmail = body.reminderEmail === null ? null : String(body.reminderEmail).trim().toLowerCase();
  }
  if (body.reminderAt !== undefined) {
    if (body.reminderAt !== null && (typeof body.reminderAt !== "string" || Number.isNaN(Date.parse(body.reminderAt)))) {
      return { ok: false, error: "Reminder time must be a valid ISO date-time or null.", status: 400 };
    }
    patch.reminderAt = body.reminderAt === null ? null : new Date(String(body.reminderAt)).toISOString();
  }
  if (patch.status === undefined && patch.dueAt === undefined && patch.reminderEmail === undefined && patch.reminderAt === undefined) {
    return { ok: false, error: "Provide status, dueAt or reminder settings to update.", status: 400 };
  }
  return { ok: true, patch };
};

export const parseActionStatusPatch = (
  body: unknown
): { ok: true; status: ActionStatus } | { ok: false; error: string; status: number } => {
  if (!isPlainObject(body)) return { ok: false, error: "Request body must be a JSON object.", status: 400 };
  if (body.status !== "open" && body.status !== "done") {
    return { ok: false, error: "Status must be open or done.", status: 400 };
  }
  return { ok: true, status: body.status };
};

export const parseTrackedAction = (value: unknown): TrackedAction | null => {
  if (!isPlainObject(value)) return null;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const sessionId = typeof value.sessionId === "string" ? value.sessionId.trim() : "";
  const title = normaliseActionTitle(typeof value.title === "string" ? value.title : "");
  const status = value.status === "open" || value.status === "done" ? value.status : undefined;
  if (!id || !sessionId || title.length < 3 || !status) return null;
  const completedAt = typeof value.completedAt === "string" && value.completedAt.trim() ? value.completedAt : null;
  return {
    id,
    sessionId,
    title,
    status,
    completedAt,
    dueAt: isIsoDate(value.dueAt) ? value.dueAt : null,
    reminderEmail: typeof value.reminderEmail === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.reminderEmail.trim())
      ? value.reminderEmail.trim().toLowerCase()
      : null,
    reminderAt: typeof value.reminderAt === "string" && !Number.isNaN(Date.parse(value.reminderAt))
      ? new Date(value.reminderAt).toISOString()
      : null
  };
};

export const isActionOverdue = (action: { status: string; dueAt: string | null }, today: string) =>
  action.status === "open" && isIsoDate(action.dueAt) && isIsoDate(today) && action.dueAt < today;

const completedDay = (completedAt: string | null) => (completedAt && isIsoDate(completedAt.slice(0, 10)) ? completedAt.slice(0, 10) : "");

const daysSince = (completedAt: string | null, today: string) => {
  const day = completedDay(completedAt);
  if (!day || !isIsoDate(today)) return Number.POSITIVE_INFINITY;
  return Math.round((utcMs(today) - utcMs(day)) / DAY_MS);
};

export const splitActions = <T extends { status: string; dueAt: string | null; completedAt: string | null }>(
  actions: T[],
  today: string
) => {
  const overdue = actions.filter((action) => isActionOverdue(action, today));
  const open = actions.filter((action) => action.status === "open" && !isActionOverdue(action, today));
  const done = actions
    .filter((action) => action.status === "done")
    .slice()
    .sort((a, b) => String(b.completedAt ?? "").localeCompare(String(a.completedAt ?? "")));
  return { overdue, open, done };
};

export const sessionActionProgress = (
  actions: Array<{ sessionId: string; status: string }>,
  sessionId: string
): { done: number; total: number } | null => {
  const mine = actions.filter((action) => action.sessionId === sessionId);
  if (!mine.length) return null;
  return { done: mine.filter((action) => action.status === "done").length, total: mine.length };
};

const quoteTitle = (title: string) => `“${title.replace(/[“”"]/g, "")}”`;

const joinTitles = (actions: Array<{ title: string }>) => {
  const titles = actions.map((action) => quoteTitle(action.title));
  if (titles.length <= 1) return titles[0] ?? "";
  return `${titles.slice(0, -1).join(", ")} and ${titles[titles.length - 1]}`;
};

/** Opening line for a new text session. Null when there is nothing earlier to check on. */
export const buildActionCheckIn = (
  actions: Array<{ title: string; status: string; dueAt: string | null; completedAt: string | null }>,
  today: string
): string | null => {
  const { overdue, open, done } = splitActions(actions, today);
  const recentDone = done.filter((action) => daysSince(action.completedAt, today) <= RECENT_DONE_DAYS).slice(0, 2);
  const toAsk = [...overdue, ...open].slice(0, 3);
  if (!toAsk.length && !recentDone.length) return null;

  const openClause =
    toAsk.length === 1 && toAsk[0].dueAt
      ? `${quoteTitle(toAsk[0].title)} (due ${formatDueDate(toAsk[0].dueAt)})`
      : joinTitles(toAsk);

  if (recentDone.length && toAsk.length) {
    return `Welcome back. You finished ${joinTitles(recentDone)}. How did ${openClause} go?`;
  }
  if (toAsk.length === 1 && isActionOverdue(toAsk[0], today)) {
    return `Welcome back. You still have ${openClause} open, and it is overdue. How did it go?`;
  }
  if (toAsk.length > 1 && overdue.length) {
    return `Welcome back. You still have ${openClause} open, including one that is overdue. How did they go?`;
  }
  if (toAsk.length) {
    return `Welcome back. Last time you agreed ${openClause}. How did ${toAsk.length === 1 ? "that" : "those"} go?`;
  }
  return `Welcome back. You finished ${joinTitles(recentDone)}. What would you like to work on today?`;
};

/** Sent as the ElevenLabs dynamic variable previous_actions. "none" when there is nothing to say. */
export const PREVIOUS_ACTIONS_NONE = "none";
const MAX_VOICE_ACTIONS = 5;

export const formatPreviousActionsVariable = (
  actions: Array<{ title: string; status: string; dueAt: string | null; completedAt?: string | null }>,
  today: string
): string => {
  const rows = actions.map((action) => ({
    title: normaliseActionTitle(action.title),
    status: action.status,
    dueAt: action.dueAt,
    completedAt: action.completedAt ?? null
  }));
  const { overdue, open } = splitActions(rows, today);
  const picked = [...overdue, ...open].slice(0, MAX_VOICE_ACTIONS);
  if (!picked.length) return PREVIOUS_ACTIONS_NONE;
  return picked
    .map((action) => {
      const label = isActionOverdue(action, today) ? "Overdue" : "Open";
      const due = isIsoDate(action.dueAt) ? `, due ${formatDueDate(action.dueAt)}` : "";
      return `${label}: ${action.title}${due}`;
    })
    .join("; ")
    .slice(0, 600);
};

/** Short block for the text coach. Empty when there is nothing to mention. */
export const formatPriorActionsForCoach = (
  actions: Array<{ title: string; status: string; dueAt: string | null; completedAt: string | null }>,
  today: string
) => {
  const { overdue, open, done } = splitActions(actions, today);
  const recentDone = done.filter((action) => daysSince(action.completedAt, today) <= RECENT_DONE_DAYS).slice(0, 3);
  const lines = [
    ...overdue.slice(0, 4).map((action) => `- Overdue: ${action.title}${action.dueAt ? ` (due ${action.dueAt})` : ""}`),
    ...open.slice(0, 4).map((action) => `- Open: ${action.title}${action.dueAt ? ` (due ${action.dueAt})` : ""}`),
    ...recentDone.map((action) => `- Recently done: ${action.title}`)
  ];
  if (!lines.length) return "";
  return [
    "Previous coaching actions for this coachee:",
    ...lines,
    "The coachee may already have seen a short check-in about these actions.",
    "On your first reply in a new session, ask in one sentence how the open actions went if they have not already said, then continue coaching.",
    "If they say one is done, acknowledge that action in one sentence.",
    "Never say you updated or saved their record."
  ].join("\n");
};

const COMPLETION_CUE =
  /\b(done|finished|completed|complete|i did|i've done|i have done|managed to|got it done|that's done|thats done|all done|sorted|mark it done|it's done|its done)\b/i;
const NEGATION_CUE = /\b(didn't|did not|didnt|haven't|have not|havent|not done|not yet|couldn't|could not|couldnt|haven't finished|havent finished)\b/i;
const GENERIC_DONE =
  /^(?:yes[, ]*)?(?:i )?(?:did it|finished it|completed it|got it done|that's done|thats done|all done|done|it's done|its done)\.?$/i;

const significantWords = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2 && !TITLE_STOP_WORDS.has(word));

/** Open actions the coachee's latest message says are done. The UI still asks them to confirm. */
export const actionsClaimedDone = (
  userText: string,
  actions: Array<{ id: string; title: string; status: string }>
) => {
  const text = userText.trim();
  const open = actions.filter((action) => action.status === "open");
  if (!text || !open.length || !COMPLETION_CUE.test(text)) return [];
  if (NEGATION_CUE.test(text) && !/\bbut\b/i.test(text)) return [];

  const hay = text.toLowerCase();
  const tokens = hay.split(/[^a-z0-9]+/).filter(Boolean);
  const named = open.filter((action) => {
    const words = significantWords(action.title);
    if (!words.length) return false;
    const hits = words.filter(
      (word) => hay.includes(word) || tokens.some((token) => token.startsWith(word) && word.length >= 4)
    );
    return hits.length >= Math.min(2, words.length) && hits.length / words.length >= 0.5;
  });
  if (named.length) return named.map(({ id, title }) => ({ id, title }));

  if (open.length === 1 && GENERIC_DONE.test(text) && !NEGATION_CUE.test(text)) {
    return [{ id: open[0].id, title: open[0].title }];
  }
  return [];
};

const titlesMatch = (reminderAction: string, actionTitle: string) => {
  const left = actionKeyFor(reminderAction);
  const right = actionKeyFor(actionTitle);
  if (left.length < 3 || right.length < 3) return false;
  if (left === right) return true;
  if (left.length >= 12 && right.includes(left)) return true;
  if (right.length >= 12 && left.includes(right)) return true;
  return false;
};

export const reminderMatchesAction = (
  reminder: { action: string; dueAt?: string | null },
  action: { title: string; dueAt: string | null }
) => {
  if (!titlesMatch(reminder.action, action.title)) return false;
  const reminderDay = typeof reminder.dueAt === "string" ? reminder.dueAt.slice(0, 10) : "";
  if (isIsoDate(reminderDay) && action.dueAt && reminderDay !== action.dueAt) return false;
  return true;
};

/** Local reminders already marked done, matched to an open saved action. */
export const reminderCompletionsToApply = (
  reminders: Array<{ action: string; dueAt?: string | null; completedAt?: string | null }>,
  actions: Array<{ id: string; title: string; status: string; dueAt: string | null }>
) => {
  const applied: Array<{ actionId: string; completedAt: string }> = [];
  for (const reminder of reminders) {
    const completedAt = typeof reminder.completedAt === "string" ? reminder.completedAt.trim() : "";
    if (!completedAt) continue;
    const match = actions.find((action) => action.status === "open" && reminderMatchesAction(reminder, action));
    if (!match || applied.some((item) => item.actionId === match.id)) continue;
    applied.push({ actionId: match.id, completedAt });
  }
  return applied;
};

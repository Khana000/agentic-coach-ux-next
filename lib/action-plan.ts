// Shared (client + server) helpers for the end-of-session action plan:
// - resolving due dates ("next Friday", "within a week", "20 Nov") against today in Europe/London,
// - normalising the structured plan returned by the chat API (safety signposting is never a plan item),
// - building a standards-compliant .ics calendar file (VTIMEZONE Europe/London, VEVENT + VALARM),
// - Google Calendar "add event" links and recipient email validation.
// Pure functions only (no Node or browser APIs beyond Intl), so tests can import this file directly.

export type PlanItem = {
  id: string;
  activity: string;
  /** Agreed due date, YYYY-MM-DD (Europe/London calendar date). null = not agreed yet. */
  dueDate: string | null;
  /** Optional local start time, HH:MM (24h, Europe/London). */
  time: string | null;
  /** Optional duration in minutes (used with time). */
  durationMinutes: number | null;
  /** The wording the date came from, e.g. "next Friday" (for display/debug). */
  dateText?: string;
};

export const PLAN_TIME_ZONE = "Europe/London";
export const MAX_PLAN_ITEMS = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------- dates ----------

const isoFromUtcMs = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const utcMsFromIso = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));

export const isIsoDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = utcMsFromIso(value);
  return !Number.isNaN(ms) && isoFromUtcMs(ms) === value;
};

/** Today's calendar date in Europe/London, YYYY-MM-DD. */
export const londonToday = (now: Date = new Date()): string => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: PLAN_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
};

export const addDays = (iso: string, days: number) => isoFromUtcMs(utcMsFromIso(iso) + days * DAY_MS);

const weekdayIndex = (iso: string) => new Date(utcMsFromIso(iso)).getUTCDay(); // 0 = Sunday

const addMonthsClamped = (iso: string, months: number) => {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7)) - 1 + months;
  const day = Number(iso.slice(8, 10));
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return isoFromUtcMs(Date.UTC(year, month, Math.min(day, lastDay)));
};

const endOfMonth = (iso: string, monthOffset = 0) => {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7)) - 1 + monthOffset;
  return isoFromUtcMs(Date.UTC(year, month + 1, 0));
};

/** Monday of the Mon-Sun week containing iso. */
const mondayOf = (iso: string) => addDays(iso, -((weekdayIndex(iso) + 6) % 7));

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAY_RE = "(mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?";
const weekdayFromToken = (token: string) => WEEKDAYS.findIndex((name) => name.startsWith(token.slice(0, 3)));

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_RE = "(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*";

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fourteen: 14, "a couple of": 2, "a few": 3, couple: 2, few: 3
};
const NUM_RE = "(\\d{1,3}|a couple of|a few|an|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen)";
const toNumber = (token: string) => (/^\d+$/.test(token) ? Number(token) : NUMBER_WORDS[token] ?? NaN);

const buildDate = (year: number, monthIndex: number, day: number) => {
  const ms = Date.UTC(year, monthIndex, day);
  const iso = isoFromUtcMs(ms);
  return Number(iso.slice(8, 10)) === day ? iso : null; // rejects 31 Feb etc.
};

/** Next date on or after `today` with the given month/day (rolls to next year if already past). */
const upcomingMonthDay = (today: string, monthIndex: number, day: number, year?: number) => {
  const thisYear = Number(today.slice(0, 4));
  if (year) return buildDate(year, monthIndex, day);
  const candidate = buildDate(thisYear, monthIndex, day);
  if (!candidate) return null;
  return candidate >= today ? candidate : buildDate(thisYear + 1, monthIndex, day);
};

/**
 * Resolves wording like "today", "tomorrow", "next Friday", "within a week", "in 2 weeks", "end of the month",
 * "20 November", "Nov 20th" or "20/11" to a YYYY-MM-DD date, relative to `today` (a Europe/London date).
 * Conventions: weeks run Monday-Sunday. "Friday"/"by Friday"/"this Friday" = the next Friday on or after today.
 * "next Friday" = the Friday of next week. "end of the week" = this week's Friday (next week's if already past).
 * "next week" = Monday of next week. Returns null when no date can be read.
 */
export const resolveDueDate = (text: string, today: string): string | null => {
  if (!text || !isIsoDate(today)) return null;
  const t = ` ${String(text).toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[,.]/g, " ").replace(/\s+/g, " ")} `;

  const iso = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso && isIsoDate(`${iso[1]}-${iso[2]}-${iso[3]}`)) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const dayMonth = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}(?:\\s+(\\d{4}))?\\b`));
  if (dayMonth) {
    const resolved = upcomingMonthDay(today, MONTHS.indexOf(dayMonth[2].slice(0, 3)), Number(dayMonth[1]), dayMonth[3] ? Number(dayMonth[3]) : undefined);
    if (resolved) return resolved;
  }
  const monthDay = t.match(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:\\s+(\\d{4}))?`));
  if (monthDay) {
    const resolved = upcomingMonthDay(today, MONTHS.indexOf(monthDay[1].slice(0, 3)), Number(monthDay[2]), monthDay[3] ? Number(monthDay[3]) : undefined);
    if (resolved) return resolved;
  }
  const numeric = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/); // UK day/month
  if (numeric) {
    const year = numeric[3] ? Number(numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3]) : undefined;
    const resolved = upcomingMonthDay(today, Number(numeric[2]) - 1, Number(numeric[1]), year);
    if (resolved) return resolved;
  }

  if (/\b(day after tomorrow)\b/.test(t)) return addDays(today, 2);
  if (/\b(tomorrow|tmrw)\b/.test(t)) return addDays(today, 1);
  if (/\b(today|tonight|this (morning|afternoon|evening)|end of (the )?day|eod)\b/.test(t)) return today;

  const span = t.match(
    new RegExp(`\\b(?:(?:within|in|over)(?: the next)?|(?:the )?next) ${NUM_RE}\\s+(hours?|hrs?|days?|weeks?|months?)\\b`)
  );
  if (span) {
    const n = toNumber(span[1]);
    const unit = span[2];
    if (!Number.isNaN(n)) {
      if (unit.startsWith("h")) return n <= 12 ? today : addDays(today, Math.ceil(n / 24));
      if (unit.startsWith("d")) return addDays(today, n);
      if (unit.startsWith("w")) return addDays(today, 7 * n);
      if (unit.startsWith("m")) return addMonthsClamped(today, n);
    }
  }
  if (/\b(within|in) (a|one) fortnight\b|\bfortnight\b/.test(t)) return addDays(today, 14);
  if (/\b(?:within|in|over) the next week\b/.test(t)) return addDays(today, 7);
  if (/\b(?:within|in|over) the next month\b/.test(t)) return addMonthsClamped(today, 1);
  if (/\b(?:within|in|over) the next (few|couple of) days\b|\bnext few days\b/.test(t)) return addDays(today, 3);

  const nextWeekday = t.match(new RegExp(`\\bnext ${WEEKDAY_RE}\\b`));
  if (nextWeekday) {
    const target = weekdayFromToken(nextWeekday[1]);
    return addDays(mondayOf(today), 7 + ((target + 6) % 7));
  }
  if (/\bend of next week\b/.test(t)) return addDays(mondayOf(today), 7 + 4);
  if (/\b(end of (the |this )?week|this week|by the weekend|end of the working week)\b/.test(t)) {
    const friday = addDays(mondayOf(today), 4);
    return friday >= today ? friday : addDays(friday, 7);
  }
  if (/\bnext week\b/.test(t)) return addDays(mondayOf(today), 7);
  if (/\bend of next month\b/.test(t)) return endOfMonth(today, 1);
  if (/\b(end of (the |this )?month|this month)\b/.test(t)) return endOfMonth(today, 0);
  if (/\bnext month\b/.test(t)) return addMonthsClamped(today, 1);

  const weekday = t.match(new RegExp(`\\b(?:(?:by|on|this|before|until|till|coming) )?${WEEKDAY_RE}\\b`));
  if (weekday) {
    const target = weekdayFromToken(weekday[1]);
    if (target >= 0) return addDays(today, (target - weekdayIndex(today) + 7) % 7);
  }
  return null;
};

/** "at 9am", "9:30", "14:00", "3 pm", "noon" -> "HH:MM" (24h), else null. */
export const parseTimeOfDay = (text: string): string | null => {
  const t = String(text ?? "").toLowerCase();
  if (/\b(noon|midday)\b/.test(t)) return "12:00";
  const ampm = t.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  if (ampm) {
    let hour = Number(ampm[1]) % 12;
    if (ampm[3] === "pm") hour += 12;
    const minute = Number(ampm[2] ?? 0);
    if (hour < 24 && minute < 60) return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  }
  const h24 = t.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (h24) return `${h24[1].padStart(2, "0")}:${h24[2]}`;
  return null;
};

/** "30 minutes", "1 hour", "half an hour", "90 mins" -> minutes, else null. */
export const parseDurationMinutes = (text: string): number | null => {
  const t = String(text ?? "").toLowerCase();
  if (/\bhalf an hour\b/.test(t)) return 30;
  const minutes = t.match(/\b(\d{1,3})\s*(?:-\s*)?(?:min|mins|minutes?)\b/);
  if (minutes) return Number(minutes[1]);
  const hours = t.match(/\b(\d{1,2}(?:\.\d)?|an|a|one|two|three)\s*(?:-\s*)?(?:hours?|hrs?)\b/);
  if (hours) {
    const n = /^\d/.test(hours[1]) ? Number(hours[1]) : toNumber(hours[1]);
    if (!Number.isNaN(n)) return Math.round(n * 60);
  }
  return null;
};

const isTime = (value: unknown): value is string => typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

// ---------- plan items ----------

/** Crisis / HR / medical signposting is never a coaching action. */
export const isSafetySignpostingText = (text: string) =>
  /\b(samaritans|116 ?123|999|nhs ?111|a&e|acas|0300 ?123 ?1100|85258|shout|whistle-?blow\w*|speak-?up line|employee assistance|eap|gp|crisis line|people team|formal grievance|grievance|occupational health|a manager you trust)\b/i.test(
    text
  ) ||
  /\b(raise|report|refer|escalate|log|file)\b[^.]{0,40}\b(hr|human resources|people team)\b/i.test(text) ||
  /\b(hr|human resources|people team)\b[^.]{0,30}\b(grievance|complaint|referral)\b/i.test(text);

const cleanActivity = (raw: string) =>
  String(raw ?? "")
    .replace(/\*\*|__|`/g, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/,?\s*owner\s*:\s*[^,;]+/i, "")
    .replace(/[,;]?\s*(?:timeline|due|when|by when|deadline)\s*:\s*.+$/i, "")
    .replace(/\s+/g, " ")
    .replace(/[\s,;:.-]+$/, "")
    .trim()
    .slice(0, 200);

export type NormalisePlanOptions = {
  /** True when loading a plan the browser saved earlier: stored due dates are authoritative (see below). */
  restore?: boolean;
};

/**
 * Applies a coachee edit to a plan item. Changing (or clearing) the due date drops `dateText`: the relative wording
 * ("next Friday") described the old date and must never be used to overwrite what the coachee picked.
 */
export const editPlanItem = (item: PlanItem, patch: Partial<PlanItem>): PlanItem => {
  const next: PlanItem = { ...item, ...patch };
  if ("dueDate" in patch && patch.dueDate !== item.dueDate) delete next.dateText;
  return next;
};

/**
 * Validates and normalises plan items from the chat API (LLM JSON) or any untrusted source:
 * cleans the activity text, keeps a valid due date (not in the past) or resolves one from the date wording,
 * reads time/duration, drops safety signposting, de-duplicates and caps the list.
 *
 * Fresh plans (default): date wording is resolved against `today` first (models often miscount weekdays).
 * Restored/stored plans (`{ restore: true }`): the plan was already resolved when it was created and may since have
 * been edited by the coachee, so a valid stored `dueDate` is kept exactly as saved (even if it is now in the past)
 * and `dateText` is display-only: it is never re-resolved, so an edited date does not revert and "tomorrow" does not
 * drift to a later day. A stored `null` date stays null (the coachee cleared it, or it never had one).
 */
export const normalisePlanItems = (raw: unknown, today: string, options: NormalisePlanOptions = {}): PlanItem[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const items: PlanItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const rawActivity = String(record.activity ?? record.action ?? record.title ?? "");
    const activity = cleanActivity(rawActivity);
    if (activity.length < 3 || isSafetySignpostingText(activity)) continue;
    const key = activity.toLowerCase();
    if (seen.has(key)) continue;
    const dateText = String(record.dateText ?? record.timeline ?? record.when ?? "").trim().slice(0, 80);
    // The date wording is resolved deterministically first (models often miscount weekdays), then a valid
    // ISO date from the source, then any date mentioned in the activity itself. Past dates are dropped.
    let dueDate: string | null;
    if (options.restore) {
      dueDate = isIsoDate(record.dueDate) ? (record.dueDate as string) : null;
    } else {
      const llmDate = isIsoDate(record.dueDate) && (record.dueDate as string) >= today ? (record.dueDate as string) : null;
      const fromText = resolveDueDate(dateText, today);
      dueDate = fromText ?? llmDate ?? resolveDueDate(rawActivity, today);
      if (dueDate && dueDate < today) dueDate = null;
    }
    const time = isTime(record.time) ? (record.time as string) : parseTimeOfDay(dateText);
    const rawDuration = Number(record.durationMinutes ?? record.duration);
    const durationMinutes =
      Number.isFinite(rawDuration) && rawDuration >= 5 && rawDuration <= 480
        ? Math.round(rawDuration)
        : [parseDurationMinutes(dateText), parseDurationMinutes(rawActivity)].find(
            (minutes): minutes is number => typeof minutes === "number" && minutes >= 5 && minutes <= 480
          ) ?? null;
    seen.add(key);
    items.push({ id: `a${items.length + 1}`, activity, dueDate, time, durationMinutes, ...(dateText ? { dateText } : {}) });
    if (items.length >= MAX_PLAN_ITEMS) break;
  }
  return items;
};

/** Fallback: read the "## Focus Plan" bullets of a plan reply ("..., owner: you, timeline: next Friday"). */
export const extractPlanItemsFromPlanText = (text: string, today: string): PlanItem[] => {
  const source = String(text ?? "");
  const lines = source.split("\n");
  const start = lines.findIndex((line) => /^#{1,6}\s*(?:focus plan|action plan|your plan)\b/i.test(line));
  // Only the plan section counts: bullets elsewhere (e.g. signposting in a safety reply) are never actions.
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,6}\s/.test(line));
  const body = (end >= 0 ? rest.slice(0, end) : rest).join("\n");
  const bullets = body
    .split("\n")
    .filter((line) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(line))
    .map((line) => {
      const timeline = line.match(/(?:timeline|due|by when|deadline|when)\s*:\s*(.+)$/i)?.[1] ?? line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "");
      return { activity: line, dateText: timeline.replace(/\*\*/g, "").trim() };
    });
  return normalisePlanItems(bullets, today);
};


// ---------- stated schedules ----------

/**
 * Phrases the coachee (or a plan) may use, longest-first so "next Friday" wins over "Friday"
 * and "within the next 24 hours" wins over a shorter span.
 */
const STATED_DATE_PATTERN = new RegExp(
  [
    "\\d{4}-\\d{2}-\\d{2}",
    "day after tomorrow",
    `(?:(?:within|in|over)(?: the next)?|(?:the )?next) ${NUM_RE}\\s+(?:hours?|hrs?|days?|weeks?|months?)`,
    "(?:within|in) (?:a|one) fortnight|\\bfortnight\\b",
    "(?:within|in|over) the next (?:week|month)",
    "(?:within|in|over) the next (?:few|couple of) days|next few days",
    `next ${WEEKDAY_RE}`,
    "end of next week",
    "end of (?:the |this )?week|this week|by the weekend|end of the working week",
    "next week",
    "end of next month",
    "end of (?:the |this )?month|this month",
    "next month",
    "tomorrow|tmrw|today|tonight|this (?:morning|afternoon|evening)|end of (?:the )?day|\\beod\\b",
    `\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}(?:\\s+\\d{4})?`,
    `${MONTH_RE}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:\\s+\\d{4})?`,
    "\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?",
    `(?:(?:by|on|this|before|until|till|coming) )?${WEEKDAY_RE}`
  ].join("|"),
  "gi"
);

export type StatedDate = { phrase: string; dueDate: string };

/** Left-to-right date phrases in `text`, each resolved against `today` with resolveDueDate. */
export const extractDatePhrases = (text: string, today: string): StatedDate[] => {
  if (!text || !isIsoDate(today)) return [];
  const found: StatedDate[] = [];
  const source = String(text);
  const pattern = new RegExp(STATED_DATE_PATTERN.source, "gi");
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const phrase = match[0].replace(/\s+/g, " ").trim();
    const dueDate = resolveDueDate(phrase, today);
    if (!dueDate) continue;
    found.push({ phrase, dueDate });
  }
  return found;
};

/**
 * If a recent user message lists two or more dates (for example "tomorrow, within the next 24 hours,
 * and next Friday"), return those phrases in the order the coachee said them.
 */
export const extractStatedSchedule = (
  messages: Array<{ role?: string; content?: string }>,
  today: string
): StatedDate[] => {
  const userTexts = (messages ?? [])
    .filter((message) => message?.role === "user" && typeof message.content === "string" && message.content.trim())
    .map((message) => message.content as string);
  for (let index = userTexts.length - 1; index >= 0; index -= 1) {
    const phrases = extractDatePhrases(userTexts[index], today);
    if (phrases.length >= 2) return phrases;
  }
  return [];
};

/** Assign a stated schedule to plan items in order, overwriting model-invented calendar dates. */
export const applyStatedSchedule = (items: PlanItem[], stated: StatedDate[]): PlanItem[] => {
  if (!Array.isArray(items) || stated.length === 0) return items;
  return items.map((item, index) => {
    const fromList = stated[index];
    if (!fromList) return item;
    return { ...item, dueDate: fromList.dueDate, dateText: fromList.phrase };
  });
};

// ---------- binding a single stated date to the item it qualifies ----------

/** Prompt rule shared by the plan prompts: each stated date phrase belongs to one action only. */
export const PLAN_DATE_BINDING_RULE =
  'If the coachee gave one date for one action (for example "a 1:1 by next Friday"), put that exact wording in due: only on that action ' +
  "(the one it qualifies), never on another action and never on the First Step. Other actions keep their own realistic dates.";

const GENERIC_WORDS = new Set(
  (
    "a an and or but then the this that these those it its my me i ill id ive im we our you your to of for with by on in at from up out about " +
    "is are be been being was were am do does did have has had will would can could should may might shall let lets us please also just so " +
    "want need like going try aim plan book schedule arrange set hold make create send share write draft prepare get put add yes no ok okay " +
    "next last this coming within until till before after each every one first step action actions meeting meetings"
  ).split(" ")
);
// "meeting(s)" is generic here because most plan items mention it; the more specific words decide the match.

const DATE_WORDS = new Set([...WEEKDAYS, ...MONTHS, "mon", "tue", "tues", "wed", "weds", "thu", "thur", "thurs", "fri", "sat", "sun", "tomorrow", "tmrw", "today", "tonight", "week", "weeks", "month", "months", "day", "days", "hour", "hours", "morning", "afternoon", "evening", "weekend", "eod"]);

const NARRATIVE_PAST = /\b(said|says|told|tells|asked|mentioned|was|were|had|did|happened|gave|came|went|yesterday|ago|last)\b/i;

const stemToken = (token: string) => {
  let t = token;
  if (t.length > 5 && t.endsWith("ing")) t = t.slice(0, -3);
  else if (t.length > 4 && t.endsWith("ed")) t = t.slice(0, -2);
  else if (t.length > 4 && t.endsWith("es")) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith("s")) t = t.slice(0, -1);
  return t;
};

/** Content words of `text` (lower-case stems), with "1:1"/"one-to-one" folded into one token and filler dropped. */
const contentTokens = (text: string): string[] =>
  String(text ?? "")
    .toLowerCase()
    .replace(/[\u2018\u2019']/g, "")
    .replace(/\b1\s*:\s*1\b|\bone[\s-]*to[\s-]*one\b|\bone[\s-]*on[\s-]*one\b|\b1[\s-]*to[\s-]*1\b/g, " 1to1 ")
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !/^\d+$/.test(token) && !GENERIC_WORDS.has(token) && !DATE_WORDS.has(token))
    .map(stemToken);

type BoundPhrase = { phrase: string; dueDate: string; tokens: string[]; rank: number };

/** Date phrases the coachee tied to something, with the words (same clause, else the next/previous one) that describe it. */
const boundPhrasesFromMessage = (text: string, today: string, rank: number): BoundPhrase[] => {
  const out: BoundPhrase[] = [];
  const pattern = new RegExp(STATED_DATE_PATTERN.source, "gi");
  const sentenceEnds = /[.!?\n]+/g;
  const sentences: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = sentenceEnds.exec(text)) !== null) {
    sentences.push({ start: cursor, end: m.index });
    cursor = m.index + m[0].length;
  }
  sentences.push({ start: cursor, end: text.length });
  while ((m = pattern.exec(text)) !== null) {
    const phrase = m[0].replace(/\s+/g, " ").trim();
    const dueDate = resolveDueDate(phrase, today);
    if (!dueDate) continue;
    const sentence = sentences.find((s) => m!.index >= s.start && m!.index <= s.end);
    if (!sentence) continue;
    const sentenceText = text.slice(sentence.start, sentence.end);
    if (NARRATIVE_PAST.test(sentenceText)) continue; // reported speech / past events are not commitments
    // Clauses within the sentence, split on commas, semicolons and conjunctions.
    const clauses: Array<{ start: number; end: number }> = [];
    const splitter = /,|;|\band\b|\bthen\b|\bbut\b/gi;
    let from = sentence.start;
    let c: RegExpExecArray | null;
    const body = text.slice(0, sentence.end);
    splitter.lastIndex = sentence.start;
    while ((c = splitter.exec(body)) !== null) {
      clauses.push({ start: from, end: c.index });
      from = c.index + c[0].length;
    }
    clauses.push({ start: from, end: sentence.end });
    const at = clauses.findIndex((cl) => m!.index >= cl.start && m!.index <= cl.end);
    const withoutPhrase = (cl: { start: number; end: number }) =>
      text.slice(cl.start, cl.end).replace(new RegExp(STATED_DATE_PATTERN.source, "gi"), " ");
    const order = [at, at + 1, at - 1].filter((i) => i >= 0 && i < clauses.length);
    let tokens: string[] = [];
    for (const i of order) {
      tokens = contentTokens(withoutPhrase(clauses[i]));
      if (tokens.length > 0) break;
    }
    out.push({ phrase, dueDate, tokens, rank });
  }
  return out;
};

/**
 * Binds coachee-stated dates to the plan items they qualify. Used when the coachee gave ONE date (or one per
 * sentence) rather than a listed schedule: "a 1:1 by next Friday" dates the 1:1 as Friday of next week, whatever
 * date the model chose or whichever item it copied the phrase onto. A phrase binds only when exactly one item
 * matches best on shared content words; ambiguous, wording-free or past-tense mentions change nothing.
 * Dates come from resolveDueDate, so they follow the same convention as the rest of the plan.
 */
export const bindStatedDatesToItems = (
  items: PlanItem[],
  messages: Array<{ role?: string; content?: string }>,
  today: string
): PlanItem[] => {
  if (!Array.isArray(items) || items.length === 0 || !isIsoDate(today)) return items;
  const userTexts = (messages ?? [])
    .filter((message) => message?.role === "user" && typeof message.content === "string" && message.content.trim())
    .map((message) => message.content as string)
    .slice(-6);
  const phrases: BoundPhrase[] = [];
  userTexts.forEach((text, index) => phrases.push(...boundPhrasesFromMessage(text, today, index))); // higher rank = more recent
  if (phrases.length === 0) return items;

  const itemTokens = items.map((item) => new Set(contentTokens(item.activity)));
  type Candidate = { phraseIndex: number; itemIndex: number; score: number };
  const candidates: Candidate[] = [];
  phrases.forEach((bound, phraseIndex) => {
    if (bound.tokens.length === 0) return;
    const scores = items.map((_, itemIndex) => bound.tokens.filter((token) => itemTokens[itemIndex].has(token)).length);
    const best = Math.max(...scores);
    if (best < 1 || scores.filter((score) => score === best).length !== 1) return; // no match, or ambiguous
    candidates.push({ phraseIndex, itemIndex: scores.indexOf(best), score: best });
  });
  candidates.sort((a, b) => b.score - a.score || phrases[b.phraseIndex].rank - phrases[a.phraseIndex].rank || b.phraseIndex - a.phraseIndex);

  const boundItems = new Map<number, BoundPhrase>();
  const usedPhrases = new Set<number>();
  for (const candidate of candidates) {
    if (boundItems.has(candidate.itemIndex) || usedPhrases.has(candidate.phraseIndex)) continue;
    boundItems.set(candidate.itemIndex, phrases[candidate.phraseIndex]);
    usedPhrases.add(candidate.phraseIndex);
  }
  if (boundItems.size === 0) return items;

  const boundWording = new Set(Array.from(boundItems.values()).map((bound) => bound.phrase.toLowerCase()));
  return items.map((item, index) => {
    const bound = boundItems.get(index);
    if (bound) return { ...item, dueDate: bound.dueDate, dateText: bound.phrase };
    // The model sometimes copies the coachee's phrase onto an unrelated item (e.g. the First Step): drop that wording.
    if (item.dateText && boundWording.has(item.dateText.trim().toLowerCase())) {
      const { dateText: _dropped, ...rest } = item;
      return rest;
    }
    return item;
  });
};

/**
 * Coachee-stated dates always beat model-chosen ones: a listed schedule ("tomorrow, within 24 hours and next Friday")
 * is assigned in order, otherwise each single stated date is bound to the item it qualifies.
 */
export const applyCoacheeDates = (
  items: PlanItem[],
  messages: Array<{ role?: string; content?: string }>,
  today: string
): PlanItem[] => {
  const stated = extractStatedSchedule(messages, today);
  return stated.length > 0 ? applyStatedSchedule(items, stated) : bindStatedDatesToItems(items, messages, today);
};

/** Short due-date label used in plan markdown, e.g. "Fri 27 Nov". */
export const formatPlanDueShort = (iso: string): string => {
  if (!isIsoDate(iso)) return "";
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC"
  }).format(new Date(utcMsFromIso(iso)));
};

/** Rewrite "due:" wording in the plan text so it matches the structured (corrected) dates. */
export const rewritePlanTextDates = (planText: string, items: PlanItem[]): string => {
  if (!planText || items.length === 0) return planText;
  const used = new Set<number>();
  return String(planText)
    .split("\n")
    .map((line) => {
      const index = items.findIndex((item, itemIndex) => {
        if (used.has(itemIndex) || !item.dueDate) return false;
        const probe = item.activity.toLowerCase().slice(0, 32);
        return probe.length >= 8 && line.toLowerCase().includes(probe);
      });
      if (index < 0) return line;
      used.add(index);
      const label = formatPlanDueShort(items[index].dueDate as string);
      if (!label) return line;
      if (/(timeline|due|by when|deadline|when)\s*:/i.test(line)) {
        return line.replace(/(timeline|due|by when|deadline|when)\s*:\s*.+$/i, `due: ${label}`);
      }
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
        return `${line.replace(/[.,;:\s]+$/, "")}, due: ${label}`;
      }
      return line;
    })
    .join("\n");
};

// ---------- display ----------

export const formatDueDate = (iso: string | null): string => {
  if (!iso || !isIsoDate(iso)) return "No date yet";
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(
    new Date(utcMsFromIso(iso))
  );
};

// ---------- calendar (.ics) ----------

const escapeIcsText = (value: string) =>
  String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");

const utf8Length = (value: string) => {
  let length = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    length += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return length;
};

/** RFC 5545 line folding: lines longer than 75 octets continue on the next line after a single space. */
const foldLine = (line: string) => {
  const out: string[] = [];
  let current = "";
  let limit = 75;
  for (const char of line) {
    if (utf8Length(current + char) > limit) {
      out.push(current);
      current = " " + char;
      limit = 75;
    } else {
      current += char;
    }
  }
  out.push(current);
  return out.join("\r\n");
};

const icsUtcStamp = (date: Date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
const icsDate = (iso: string) => iso.replace(/-/g, "");

/** Adds minutes to a local wall-clock date/time and returns ICS local form YYYYMMDDTHHMMSS. */
const localPlusMinutes = (iso: string, time: string, minutes: number) => {
  const ms = utcMsFromIso(iso) + (Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + minutes) * 60000;
  return new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, "");
};

const LONDON_VTIMEZONE = [
  "BEGIN:VTIMEZONE",
  "TZID:Europe/London",
  "X-LIC-LOCATION:Europe/London",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:+0000",
  "TZOFFSETTO:+0100",
  "TZNAME:BST",
  "DTSTART:19700329T010000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0000",
  "TZNAME:GMT",
  "DTSTART:19701025T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "END:VTIMEZONE"
];

const stableHash = (value: string) => {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};

export type IcsOptions = {
  actionId?: string;
  now?: Date;
  method?: "PUBLISH" | "REQUEST";
  attendeeEmail?: string;
  attendeeName?: string;
  organizerEmail?: string;
  organizerName?: string;
  /** iTIP sequence. New invites use 0. Only written for METHOD:REQUEST. */
  sequence?: number;
};

/**
 * Parameter values (CN and the like) are not TEXT values. RFC 5545 splits them on comma,
 * semicolon and colon unless they are quoted, and a quote inside them uses RFC 6868 caret escapes.
 */
const encodeIcsParamValue = (value: string) => {
  const escaped = String(value ?? "")
    .replace(/\^/g, "^^")
    .replace(/"/g, "^'")
    .replace(/\r\n|\r|\n/g, "^n");
  if (escaped.length === 0 || /[,;:]/.test(escaped) || escaped !== escaped.trim()) {
    return `"${escaped}"`;
  }
  return escaped;
};

const icsParam = (name: string, value: string) => `${name}=${encodeIcsParamValue(value)}`;

/**
 * Builds an RFC 5545 calendar with one VEVENT (+ VALARM reminder) per dated item.
 * Timed items: DTSTART/DTEND in Europe/London (default 30 minutes), reminder 30 minutes before.
 * Undated items are skipped. Date-only items: all-day event on the due date, reminder at 09:00 the day before.
 * METHOD:REQUEST invites can carry an organizer, attendee and sequence so mail clients can offer Accept / Decline.
 */
export const buildPlanIcs = (items: PlanItem[], options: IcsOptions = {}): string => {
  const now = options.now ?? new Date();
  const dated = items.filter((item) => item.dueDate && isIsoDate(item.dueDate) && item.activity.trim());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Agentic Coach//Action Plan//EN",
    "CALSCALE:GREGORIAN",
    `METHOD:${options.method ?? "PUBLISH"}`,
    "X-WR-CALNAME:Agentic Coach actions",
    "X-WR-TIMEZONE:Europe/London",
    ...LONDON_VTIMEZONE
  ];
  for (const item of dated) {
    const due = item.dueDate as string;
    const summary = `Coaching action: ${item.activity}`;
    lines.push(
      "BEGIN:VEVENT",
      options.actionId ? `UID:${options.actionId}@agentic-coach` : `UID:${stableHash(`${item.activity}|${due}|${item.time ?? ""}`)}-${icsDate(due)}@agentic-coach`,
      `DTSTAMP:${icsUtcStamp(now)}`
    );
    if (item.time && isTime(item.time)) {
      const duration = item.durationMinutes && item.durationMinutes > 0 ? item.durationMinutes : 30;
      lines.push(
        `DTSTART;TZID=Europe/London:${localPlusMinutes(due, item.time, 0)}`,
        `DTEND;TZID=Europe/London:${localPlusMinutes(due, item.time, duration)}`,
        "TRANSP:OPAQUE"
      );
    } else {
      lines.push(`DTSTART;VALUE=DATE:${icsDate(due)}`, `DTEND;VALUE=DATE:${icsDate(addDays(due, 1))}`, "TRANSP:TRANSPARENT");
    }
    lines.push(
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(`Agreed in your Agentic Coach session.\nDue: ${formatDueDate(due)}${item.time ? ` at ${item.time}` : ""}.`)}`,
      "STATUS:CONFIRMED"
    );
    if ((options.method ?? "PUBLISH") === "REQUEST") {
      const sequence = Number.isInteger(options.sequence) && (options.sequence as number) >= 0 ? (options.sequence as number) : 0;
      lines.push(`SEQUENCE:${sequence}`);
    }
    if (options.organizerEmail && isValidRecipientEmail(options.organizerEmail)) {
      lines.push(`ORGANIZER;${icsParam("CN", options.organizerName || "Agentic Coach")}:mailto:${options.organizerEmail}`);
    }
    if (options.attendeeEmail && isValidRecipientEmail(options.attendeeEmail)) {
      lines.push(
        `ATTENDEE;${icsParam("CN", options.attendeeName || "Coachee")};CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${options.attendeeEmail}`
      );
    }
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(`Reminder: ${item.activity}`)}`,
      item.time ? (options.method === "REQUEST" ? "TRIGGER:-PT15M" : "TRIGGER:-PT30M") : "TRIGGER:-PT15H",
      "END:VALARM",
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
};

/** Google Calendar "add event" link (no account linking needed; opens Google Calendar prefilled). */
export const googleCalendarUrl = (item: PlanItem): string | null => {
  if (!item.dueDate || !isIsoDate(item.dueDate)) return null;
  const dates =
    item.time && isTime(item.time)
      ? `${localPlusMinutes(item.dueDate, item.time, 0)}/${localPlusMinutes(item.dueDate, item.time, item.durationMinutes || 30)}`
      : `${icsDate(item.dueDate)}/${icsDate(addDays(item.dueDate, 1))}`;
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `Coaching action: ${item.activity}`,
    dates,
    ctz: PLAN_TIME_ZONE,
    details: "Agreed in your Agentic Coach session."
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
};

// ---------- recipients ----------

/** Single, well-formed email address (no display names, lists or header-injection characters). */
export const isValidRecipientEmail = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const email = value.trim();
  if (!email || email.length > 254 || /[\s,;<>"\r\n\\]/.test(email)) return false;
  const at = email.lastIndexOf("@");
  if (at < 1 || at !== email.indexOf("@")) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  return /^[a-z]{2,}$/.test(labels[labels.length - 1]);
};

/**
 * Optional exact-address allow-list, e.g. DELIVERY_ALLOWED_RECIPIENTS="a@company.com, b@partner.co.uk".
 * Empty or unset means every well-formed address is allowed.
 */
export const isRecipientAddressAllowed = (email: string, allowList: string | undefined): boolean => {
  const addresses = String(allowList ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (addresses.length === 0) return true;
  return addresses.includes(email.trim().toLowerCase());
};

/** Optional server domain allow-list, e.g. DELIVERY_ALLOWED_RECIPIENT_DOMAINS="company.com,partner.co.uk". */
export const isRecipientAllowed = (email: string, allowList: string | undefined): boolean => {
  const domains = String(allowList ?? "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
  if (domains.length === 0) return true;
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  return domains.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
};

/** Convert an agreed London wall time to an instant, independent of the browser zone. */
export function londonStart(date: string, time: string): Date | null {
  if (!isIsoDate(date) || !isTime(time)) return null;
  const utc = Date.parse(date + "T" + time + ":00Z");
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: PLAN_TIME_ZONE, hourCycle: "h23", hour: "2-digit", minute: "2-digit"
  });
  for (const offset of [3600000, 0]) {
    const instant = new Date(utc - offset);
    if (londonToday(instant) === date && clock.format(instant) === time) return instant;
  }
  return null; // Nonexistent time at the spring clock change.
}

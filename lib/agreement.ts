import { normalisePlanItems, resolveDueDate, type PlanItem } from "./action-plan";

// A reply can accept only the proposal immediately preceding it.
export function acceptsPlan(reply: string) {
  const answer = reply
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/^(?:(?:uh+|um+|erm+|hmm+)[,\s]+)+/i, "")
    .replace(/[.!]+$/, "");
  // Natural assent may be followed by a separate courtesy sentence. Keep the
  // entire answer anchored so conditional approval or requested changes cannot pass.
  const assent = answer.replace(/[.!]?\s+(?:thank you|thanks)$/, "").replace(/[.!]+$/, "");
  if (/^(?:(?:yes|yeah|yep|okay|ok|sure)[, ]+)?(?:that|this|it) (?:would be|sounds|is) (?:really |very )?(?:good|great|helpful|fine|perfect)$/.test(assent)) return true;
  return /^(?:(?:yes|yeah|yep|ok|okay|sure)[, ]+)?(?:yes|yeah|yep|ok|okay|fine|please|i agree|agreed|approved?|confirm(?:ed)?|i confirm|sounds (?:good|fine)|looks good|go ahead|let's do it|that works(?: for me)?|works for me|that's fine|i(?:'m| am) fine with (?:it|that|this|the plan)|i'll do (?:it|that)|(?:i )?agree to (?:this|the) plan)(?:,? (?:please|thanks|thank you))?$/.test(
    answer,
  );
}

export function statedCommitments(messages: { role: string; content: string }[]) {
  const items: string[] = [];
  for (const { role, content } of messages) {
    if (role !== "user") continue;
    for (const line of content.split(/[.!?\n]+/)) {
      const match = line.trim().match(/^(?:yes,?\s+)?(?:i commit to|i agree to|i will|i['’]ll)\s+(.+)$/i);
      if (
        !match ||
        /\b(not|never|maybe|might|if|unless|probably|try to|think about|consider|won't|instead)\b/i.test(match[1])
      )
        continue;
      if (/^(?:do (?:it|that)|agree|confirm|be|have|need|want|feel|get back to you)\b/i.test(match[1])) continue;
      if (
        !/^(?:send|call|schedule|book|write|prepare|arrange|contact|review|complete|draft|meet|speak|talk|email|practice|practise|start|finish|ask|plan|set|follow up|create|update|share|submit|organise|organize|check|discuss|block|read|attend|apply|make|take)\s+\S+/i.test(
          match[1],
        )
      )
        continue;
      items.push(match[1][0].toUpperCase() + match[1].slice(1));
    }
  }
  return items;
}

// Voice coaches often ask for a single commitment without a numbered list.
export function spokenProposal(text: string) {
  const match = text
    .trim()
    .match(/(?:^|[.!]\s+)(?:will you|can you commit to|would you be willing to|do you agree to)\s+([^?!.]+)\?$/i);
  if (!match || /\b(or|instead|end the session)\b/i.test(match[1])) return [];
  return statedCommitments([{ role: "user", content: "I will " + match[1] }]);
}

/** A user-issued instruction, not a question about how transfer works. */
export function requestsActionTransfer(text: string) {
  return !/\b(?:don't|do not|not yet|should i|how (?:do|can)|if i|what happens)\b/i.test(text)
    && /\b(?:save|transfer|add|put|send|move)\b[^.!?]{0,100}\baction hub\b/i.test(text);
}

const voiceDateText = (text: string) => text.replace(
  /\b(January|February|March|April|May|June|July|August|September|October|November|December) the (?=\d|[a-z])/gi,
  "$1 "
);

/** Pair explicitly numbered commitments with dates only when every clause resolves. */
export function transferDueDates(text: string, count: number, today: string) {
  const ordinal = /\b(first|second|third|fourth|fifth|sixth|last)(?:\s+one)?\s+(?:(?:one|is|would be|will be|by|on)\s+)?/gi;
  const markers = Array.from(text.matchAll(ordinal));
  const result = Array<string | null>(count).fill(null);
  for (let i = 0; i < markers.length; i++) {
    const marker = markers[i];
    const index = marker[1].toLowerCase() === "last" ? count - 1
      : ["first","second","third","fourth","fifth","sixth"].indexOf(marker[1].toLowerCase());
    if (index < 0 || index >= count) continue;
    result[index] = resolveDueDate(voiceDateText(text.slice(marker.index! + marker[0].length, markers[i + 1]?.index)), today);
  }
  if (count === 1 && !result[0]) result[0] = resolveDueDate(voiceDateText(text), today);
  return result;
}

/** A voice coach may recap a plan by asking for a date for each step, without bullets. */
export function dateRequestActions(text: string): string[] {
  const matches = Array.from(text.matchAll(/\b(?:a date|a deadline) for\s+([^,.!?;]{3,120})(?=[,.!?;]|$)/gi));
  if (matches.length < 2 || matches.length > 6) return [];
  const parts = matches.map((m) => m[1].trim().replace(/^(?:the|your)\s+/i, ""));
  if (parts.some((p) => !p || /\b(?:and|or)\b/i.test(p))) return [];
  const cleaned = parts.map((p) => p[0].toUpperCase() + p.slice(1));
  return new Set(cleaned.map((p) => p.toLowerCase())).size === cleaned.length ? cleaned : [];
}


const FOLLOWING_WEEKDAY = /\b(?:the )?following (monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
const WEEKDAYS = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];
const resolvedSpokenDate = (timing: string, today: string, previous: string | null) => {
  const chained = timing.match(FOLLOWING_WEEKDAY);
  if (chained) {
    if (!previous) return null;
    const date = new Date(previous + "T00:00:00Z");
    const target = WEEKDAYS.indexOf(chained[1].toLowerCase());
    const delta = (target - date.getUTCDay() + 7) % 7 || 7;
    date.setUTCDate(date.getUTCDate() + delta);
    return date.toISOString().slice(0,10);
  }
  if (/\b(?:following|after (?:that|the first)|a few|sometime|if|unless)\b/i.test(timing)) return null;
  const dateWords: Record<string, string> = { first: "1", second: "2", third: "3" };
  const normalizedTiming = timing.replace(/\b(January|February|March|April|May|June|July|August|September|October|November|December) (?:the )?(first|second|third)\b/gi,
    (_, month: string, day: string) => `${month} ${dateWords[day.toLowerCase()]}`);
  return resolveDueDate(normalizedTiming.replace(/end of the next month/i, "end of next month")
    .replace(/\b(\w+\s+(?:days?|weeks?|months?))\s+from now\b/i, "in $1"), today);
};

/** Structured labels and natural ordinals are both used by the live voice model. */
export function numberedVoicePlan(text: string, today: string): PlanItem[] {
  const labelled = Array.from(text.matchAll(/\b(?:action|step)\s+(one|two|three|four|five|six|[1-6])\s*[:,.]?\s*/gi));
  const hasPlanFrame = /\b(?:here(?:'s| is) (?:a |the |your )?(?:\w+ ){0,3}plan|(?:our|the|your) action plan)\b/i.test(text)
    || isVoicePlanConfirmationQuestion(text);
  const ordinal = hasPlanFrame
    ? Array.from(text.matchAll(/\b(?:first|second|third|fourth|fifth|sixth|finally)[,:]?\s+(?:you (?:will|can|could|should)|you['’]ll)\s+/gi))
    : [];
  const markers = labelled.length ? labelled : ordinal.length >= 2 ? ordinal : [];
  const items: Array<{activity: string; dueDate: string | null}> = [];
  for (let index = 0; index < markers.length; index++) {
    const marker = markers[index];
    const body = text.slice(marker.index! + marker[0].length, markers[index + 1]?.index).trim();
    const clause = body.split(/[.!?](?=\s|$)|\n/)[0].trim();
    const activity = clause.split(/\s*,?\s+\b(?:owned by|with (?:a |the )?(?:deadline|due date)|due (?:by|on)|and (?:the )?success)\b/i)[0]
      .split(/\s+(?:by|on)\s+(?=(?:(?:the )?(?:next|following|this)\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|end|january|february|march|april|may|june|july|august|september|october|november|december|\d{1,4}[-/]))/i)[0]
      .replace(/[,:;]+$/, "").trim();
    if (activity.length < 3 || /\b(?:don't|do not|shouldn't|should not|skip|cancel|ignore|unless)\b/i.test(clause)
      || /^(?:sorry|is that|has no|you can decide|maybe|if)\b/i.test(activity)) continue;
    const timing = clause.match(/\b(?:deadline|due date)\s+(?:of\s+|is\s+)?([^,.!?;]+)/i)?.[1]
      ?? clause.match(/\b(?:due\s+)?(?:by|on)\s+([^,.!?;]+)/i)?.[1];
    const dueDate = resolvedSpokenDate(timing ?? activity, today, items[items.length-1]?.dueDate ?? null);
    items.push({activity: dueDate ? activity : clause, dueDate});
  }
  return normalisePlanItems(items, today, { restore: true });
}

export function isVoicePlanConfirmationQuestion(text: string) {
  return /\b(?:does (?:this|that|the) (?:action plan |plan )?work for you|are you (?:happy|fine|comfortable) with (?:it|this|that|the plan)|do you (?:agree with|want to confirm) (?:it|this|that|the plan))\b/i.test(text);
}

const asksVoiceEnd = (text: string) => /\bwould you like to end (?:the )?coaching session now\b/i.test(text);
const stripVoiceFillers = (text: string) => text.trim().replace(/^(?:(?:uh+|um+|erm+|hmm+)[,\s]+)+/i, "");
const voicePlanAssent = (text: string) =>
  acceptsPlan(text) || /^(?:yes|yeah|yep)[,\s]+(?:it|that|this) (?:does|works)[.!]?$/i.test(stripVoiceFillers(text));

/** Replay only explicit consent to a bounded assistant proposal. The same rules recover older saves. */
export function acceptedVoicePlan(
  messages: readonly { role: string; content: string }[],
  today: string,
  latestOnly = false
): PlanItem[] {
  let pending: PlanItem[] = [];
  let accepted: PlanItem[] = [];
  for (let i = 0; i < messages.length; i++) {
    const {role,content} = messages[i];
    if (role === "assistant") {
      if (asksVoiceEnd(content)) {
        pending = [];
        continue;
      }
      const items = numberedVoicePlan(content, today);
      if (items.length) pending = normalisePlanItems([...pending, ...items], today, { restore: true });
      else if (!isVoicePlanConfirmationQuestion(content)) pending = [];
    } else if (role === "user") {
      if (pending.length && voicePlanAssent(content)) {
        if (!latestOnly || i === messages.length - 1) accepted = pending;
      }
      pending = [];
    }
  }
  return accepted;
}

export function isVoiceEndApproval(text: string) {
  const utterance = stripVoiceFillers(text);
  if (/\b(?:don't|do not|not yet|no|never|if|unless|maybe|instead)\b/i.test(utterance)) return false;
  return /^(?:yes|yeah|yep|sure|okay|ok)(?:[,\s]+please)?[.!]?\s*$/i.test(utterance)
    || /^(?:yes|yeah|yep)(?:[,\s]+please)?[.!;,]?\s+(?:just\s+)?(?:please\s+)?make sure\b[^?]*\baction hubs?\b[^?]*[.!]?$/i.test(utterance);
}

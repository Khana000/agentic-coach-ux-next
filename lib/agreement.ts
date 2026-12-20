import { isFrenchPlanAssent } from "./coaching-language";
import { extractPlanItemsFromPlanText, normalisePlanItems, resolveDueDate, type PlanItem } from "./action-plan";

export const ACTION_HUB_TRANSFER_QUESTION = "Do you want the actions to be transferred to the Action Hub?";

const normalizeReply = (reply: string) =>
  reply
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/^(?:(?:uh+|um+|erm+|hmm+)[,\s]+)+/i, "")
    .replace(/[.!]+$/, "");

// Natural assent may be followed by a separate courtesy sentence.
const courtesyStripped = (answer: string) =>
  answer.replace(/[.!]?\s+(?:thank you|thanks)$/, "").replace(/[.!]+$/, "");

const NATURAL_ASSENT =
  /^(?:(?:yes|yeah|yep|okay|ok|sure)[, ]+)?(?:that|this|it) (?:would be|sounds|is) (?:really |very )?(?:good|great|helpful|fine|perfect)$/;

const PHRASE_ASSENT =
  /^(?:(?:yes|yeah|yep|ok|okay|sure)[, ]+)?(?:yes|yeah|yep|ok|okay|fine|please do|please|i agree|agreed|approved?|confirm(?:ed)?|i confirm|sounds (?:good|fine)|looks good|go ahead|let's do it|that works(?: for me)?|works for me|that's fine|i(?:'m| am) (?:fine|happy) with (?:it|that|this|the plan)|let's go with (?:it|that|this|the plan)|(?:that|this) sounds like a good plan|i'll do (?:it|that)|(?:i )?agree to (?:this|the) plan)(?:,? (?:please|thanks|thank you))?$/;

// A condition, refusal, or requested change keeps the whole reply from counting as agreement.
const ASSENT_DISQUALIFIER =
  /\b(?:but|except|however|although|though|if|unless|only|not|no|nah|nope|don'?t|do not|cannot|can't|change|instead|maybe|might|without)\b/i;

const TRANSFER_MOVE_CLAUSE =
  /^(?:please\s+)?(?:transfer|move|send|add|put) (?:them|these|those|it|the actions?)(?:\s+(?:over|across|there))?$/;

const isSingleAssent = (clause: string) => {
  const text = clause.trim().replace(/[.!]+$/, "");
  return Boolean(text) && (NATURAL_ASSENT.test(text) || PHRASE_ASSENT.test(text));
};

const splitClauses = (assent: string) =>
  assent
    .split(/\s*[,;]\s+|\s*\.\s+/)
    .map((clause) => clause.trim())
    .filter(Boolean);

// A reply can accept only the proposal immediately preceding it.
// Several unqualified yeses in one reply ("I'm happy with that, let's go with that") still agree.
export function acceptsPlan(reply: string) {
  if (isFrenchPlanAssent(reply)) return true;
  const assent = courtesyStripped(normalizeReply(reply));
  if (!assent || assent.includes("?")) return false;
  if (NATURAL_ASSENT.test(assent) || PHRASE_ASSENT.test(assent)) return true;
  if (ASSENT_DISQUALIFIER.test(assent)) return false;
  const clauses = splitClauses(assent);
  return clauses.length >= 2 && clauses.every(isSingleAssent);
}

/** A direct no to the proposal. Conditional wording is not a rejection and not an acceptance. */
export function rejectsPlan(reply: string) {
  const normalized = reply.trim().toLowerCase().replace(/’/g, "'");
  if (!normalized || acceptsPlan(normalized)) return false;
  if (/^(?:no|nah|nope|non|pas encore|pas maintenant)\b/.test(normalized)) return true;
  return /\b(?:don't agree|do not agree|not now|decline|reject|skip it|leave it)\b/i.test(normalized);
}

/** The coach asked whether to move the displayed actions into the Action Hub. */
export function asksToTransferActions(text: string) {
  const normalized = text.replace(/’/g, "'");
  return /\b(?:do you want(?: me)?|would you like(?: me)?|shall i|should i|can i|may i)\b[^?\n]{0,180}\b(?:transfer(?:red)?|move|moved)\b[^?\n]{0,80}\baction hub\b/i.test(
    normalized
  );
}

/** A no to the transfer question. "Not yet" keeps the plan on screen without moving it. */
export function refusesActionTransfer(reply: string) {
  const normalized = reply.trim().toLowerCase().replace(/’/g, "'");
  if (!normalized) return false;
  if (/^(?:no|nah|nope)\b/.test(normalized)) return true;
  return /\b(?:not yet|not now|don'?t transfer|do not transfer|don'?t move|do not move)\b/i.test(normalized);
}

/**
 * Yes to a transfer question: a short yes, a combined yes, or a yes plus a move instruction.
 * A refusal or a condition does not agree.
 */
export function acceptsActionTransferReply(reply: string) {
  if (refusesActionTransfer(reply)) return false;
  if (acceptsDiscussedPlan(reply)) return true;
  const assent = courtesyStripped(normalizeReply(reply));
  if (!assent || assent.includes("?")) return false;
  if (ASSENT_DISQUALIFIER.test(assent)) return false;
  const clauses = splitClauses(assent);
  if (clauses.length < 2) return false;
  return clauses.every((clause) => isSingleAssent(clause) || TRANSFER_MOVE_CLAUSE.test(clause));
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
  const french = text.trim().toLowerCase().replace(/’/g, "'");
  if (!/[?]/.test(french) && !/\b(?:non|pas|jamais|si|mais)\b/.test(french)
    && /^(?:oui[,\s]+)?(?:merci de |veuillez )?(?:transférez|transférer|ajoutez|ajouter|enregistrez|enregistrer)\b[^.!?]{0,100}(?:action hub|espace (?:des )?actions)\b/.test(french)) return true;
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
  const french = Array.from(text.matchAll(/\b(?:action|étape)\s+([1-6]|un|une|deux|trois|quatre|cinq|six)\s*[:.]?\s*(.+?)\s*,\s*(?:échéance|date limite)\s*:\s*(\d{4}-\d{2}-\d{2})(?=[\s,.!?;]|$)/gi));
  if (french.length && /(?:échéance|étape|date limite)/i.test(text)) {
    const items = french
      .filter((match) => !/\b(?:peut-être|annulez|ignorez|ne pas|sauf si)\b/i.test(match[2]))
      .map((match) => ({ activity: match[2].trim(), dueDate: resolveDueDate(match[3], today) }));
    return normalisePlanItems(items, today, { restore: true });
  }
  const labelled = Array.from(text.matchAll(/\b(?:action|step)\s+(one|two|three|four|five|six|[1-6])\s*[:,.]?\s*/gi));
  const hasPlanFrame = /\b(?:here(?:'s| is) (?:a |the |your )?(?:\w+ ){0,3}plan|(?:our|the|your) action plan)\b/i.test(text)
    || isVoicePlanConfirmationQuestion(text);
  const ordinal = hasPlanFrame
    ? Array.from(text.matchAll(/\b(?:first|second|third|fourth|fifth|sixth|finally)[,:]?\s+(?:(?:you (?:will|can|could|should)|you['’]ll)\s+)?/gi))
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
  if (/(?:confirmez-vous ce plan|(?:ce|le) plan vous convient-il|êtes-vous d’accord avec ce plan)\s*\?/i.test(text.replace(/'/g, "’"))) return true;
  return /\b(?:does (?:this|that|the) (?:action plan |plan )?work for you|are you (?:happy|fine|comfortable) with (?:it|this|that|the plan)|do you (?:agree with|want to confirm) (?:it|this|that|the plan))\b/i.test(text);
}

const asksVoiceEnd = (text: string) => /(?:\bwould you like to end (?:the )?coaching session now\b|souhaitez-vous terminer (?:la|cette) séance)/i.test(text);
const stripVoiceFillers = (text: string) => text.trim().replace(/^(?:(?:uh+|um+|erm+|hmm+)[,\s]+)+/i, "");
const voicePlanAssent = (text: string) =>
  acceptsPlan(text) || /^(?:yes|yeah|yep)[,\s]+(?:it|that|this) (?:does|works)[.!]?$/i.test(stripVoiceFillers(text));

/** Agreement that can move a discussed plan into Action Hub, including combined yeses. */
export function acceptsDiscussedPlan(reply: string) {
  return voicePlanAssent(reply);
}

const planFromCoachText = (content: string, today: string): PlanItem[] => {
  const withoutEnd = content.replace(/\bwould you like to end (?:the )?coaching session now\??/gi, " ");
  const markdown = extractPlanItemsFromPlanText(withoutEnd, today);
  if (markdown.length) return markdown;
  return numberedVoicePlan(withoutEnd, today);
};

const assistantRuns = (messages: readonly { role: string; content: string }[]) => {
  const runs: Array<{ end: number; content: string }> = [];
  let index = 0;
  while (index < messages.length) {
    if (messages[index].role !== "assistant") {
      index += 1;
      continue;
    }
    const parts: string[] = [];
    while (index < messages.length && messages[index].role === "assistant") {
      const content = messages[index].content.trim();
      if (content) parts.push(content);
      index += 1;
    }
    if (parts.length) runs.push({ end: index - 1, content: parts.join("\n") });
  }
  return runs;
};

/**
 * The Focus Plan the coachee can see, including when they have moved on without a
 * magic phrase. Empty after a direct rejection. The First Step and safety text are not actions.
 */
export function displayedDiscussedPlan(
  messages: readonly { role: string; content: string }[],
  today: string
): PlanItem[] {
  const runs = assistantRuns(messages);
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    const items = planFromCoachText(run.content, today);
    if (!items.length) continue;
    const next = messages[run.end + 1];
    if (next?.role === "user" && rejectsPlan(next.content)) return [];
    return items;
  }
  return [];
}

/** Replay only explicit consent to a bounded assistant proposal. The same rules recover older saves. */
export function acceptedVoicePlan(
  messages: readonly { role: string; content: string }[],
  today: string,
  latestOnly = false
): PlanItem[] {
  let pending: PlanItem[] = [];
  let accepted: PlanItem[] = [];
  let assistantBuffer: string[] = [];
  let transferAsked = false;

  const flushAssistant = (upToIndex: number) => {
    if (!assistantBuffer.length) return;
    const content = assistantBuffer.join("\n");
    assistantBuffer = [];
    // An end question with no assent since the proposal closes it. A later "yes"
    // ends the session and must not approve the plan.
    if (asksVoiceEnd(content)) {
      pending = [];
      transferAsked = false;
      return;
    }
    const items = planFromCoachText(content, today);
    const asking = asksToTransferActions(content);
    if (items.length) pending = items;
    else if (asking) {
      if (!pending.length) pending = displayedDiscussedPlan(messages.slice(0, upToIndex), today);
    } else if (!isVoicePlanConfirmationQuestion(content)) pending = [];
    transferAsked = asking;
  };

  for (let i = 0; i < messages.length; i++) {
    const { role, content } = messages[i];
    if (role === "assistant") {
      assistantBuffer.push(content);
      continue;
    }
    flushAssistant(i);
    if (role === "user") {
      const agrees = voicePlanAssent(content) || (transferAsked && acceptsActionTransferReply(content));
      if (pending.length && agrees && !refusesActionTransfer(content)) {
        if (!latestOnly || i === messages.length - 1) accepted = pending;
      }
      pending = [];
      transferAsked = false;
    }
  }
  flushAssistant(messages.length);
  return accepted;
}

export function isVoiceEndApproval(text: string) {
  const utterance = stripVoiceFillers(text);
  if (/\b(?:don't|do not|not yet|no|never|if|unless|maybe|instead)\b/i.test(utterance)) return false;
  return /^(?:yes|yeah|yep|sure|okay|ok)(?:[,\s]+please)?[.!]?\s*$/i.test(utterance)
    || /^(?:yes|yeah|yep)(?:[,\s]+please)?[.!;,]?\s+(?:just\s+)?(?:please\s+)?make sure\b[^?]*\baction hubs?\b[^?]*[.!]?$/i.test(utterance);
}

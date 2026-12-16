import { normalisePlanItems, resolveDueDate, type PlanItem } from "./action-plan";

// A reply can accept only the proposal immediately preceding it.
export function acceptsPlan(reply: string) {
  const answer = reply
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/^(?:(?:uh+|um+|erm+|hmm+)[,\s]+)+/i, "")
    .replace(/[.!]+$/, "");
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

/** Numbered voice plans speak timing and success criteria inline. */
export function numberedVoicePlan(text: string, today: string): PlanItem[] {
  const markers = Array.from(text.matchAll(/\b(?:action|step)\s+(one|two|three|four|five|six|[1-6])\s*[:.]?\s*/gi));
  const items = [];
  for (let index = 0; index < markers.length; index++) {
    const marker = markers[index];
    const body = text.slice(marker.index! + marker[0].length, markers[index + 1]?.index).trim();
    const activity = body.split(/(?:,\s*(?:owned by|with (?:a |the )?(?:deadline|due date)|due by|and (?:the )?success)|[.!?](?=\s|$)|\n)/i)[0].trim();
    if (activity.length < 3 || /^(?:sorry|do(?:n't| not)|skip|cancel|ignore|is that|has no|you can decide)\b/i.test(activity)) continue;
    const timing = body.match(/\b(?:deadline|due date)\s+(?:of\s+|is\s+)?([^,.!?;]+)/i)?.[1]
      ?? body.match(/\bdue\s+(?:by|on)\s+([^,.!?;]+)/i)?.[1];
    items.push({ activity, dueDate: resolveDueDate((timing ?? activity).replace(/end of the next month/i, "end of next month").replace(/\b(\w+\s+(?:days?|weeks?|months?))\s+from now\b/i, "in $1"), today) });
  }
  return normalisePlanItems(items, today, { restore: true });
}

export function isVoicePlanConfirmationQuestion(text: string) {
  return /\b(?:does (?:this|that|the) (?:action plan |plan )?work for you|are you (?:happy|fine|comfortable) with (?:it|this|that|the plan)|do you (?:agree with|want to confirm) (?:it|this|that|the plan))\b/i.test(text);
}

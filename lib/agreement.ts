// A reply can accept only the proposal immediately preceding it.
export function acceptsPlan(reply: string) {
  const answer = reply
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[.!]+$/, "");
  return /^(?:(?:yes|yeah|yep|ok|okay|sure)[, ]+)?(?:yes|yeah|yep|ok|okay|fine|please|i agree|agreed|approved?|confirm(?:ed)?|i confirm|sounds (?:good|fine)|looks good|go ahead|let's do it|that works(?: for me)?|works for me|that's fine|i'll do (?:it|that)|(?:i )?agree to (?:this|the) plan)(?:,? (?:please|thanks|thank you))?$/.test(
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

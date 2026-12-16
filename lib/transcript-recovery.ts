import { isIsoDate, londonToday } from "./action-plan";

export function exportedSessionDate(name: string): string {
  const match = /^uat-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(\.\d{3})?Z\.txt$/i.exec(name);
  if (!match || !isIsoDate(match[1])) return "";
  const instant = new Date(match[1] + "T" + match[2] + ":" + match[3] + ":" + match[4] + (match[5] ?? "") + "Z");
  return Number.isFinite(instant.getTime()) ? londonToday(instant) : "";
}

export function readExportedTranscript(text: string) {
  const messages: Array<{ role: string; content: string }> = [];
  let active: (typeof messages)[number] | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = /^\[\d{2}:\d{2}:\d{2}\]\s+(You|Coach|Note):\s*(.*)$/i.exec(line);
    if (!match) {
      if (active && line.trim()) active.content += "\n" + line;
      continue;
    }
    if (match[1].toLowerCase() === "note") { active = undefined; continue; }
    const role = match[1].toLowerCase() === "you" ? "user" : "assistant";
    active = { role, content: match[2] };
    messages.push(active);
  }
  return messages.reduce<typeof messages>((turns, message) => {
    const content = message.content.trim();
    if (!content) return turns;
    const last = turns.at(-1);
    if (last?.role === message.role) last.content += " " + content;
    else turns.push({ role: message.role, content });
    return turns;
  }, []);
}

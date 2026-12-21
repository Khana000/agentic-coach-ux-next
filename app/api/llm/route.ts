import { NextResponse } from "next/server";
import { CHAT_LIMITS, requireAccess } from "../../../lib/server/access";
import { errorPayload, parsePrompt, readJsonBody, successOf } from "../../../lib/server/request-validation";
import { completeCoachingChat } from "../../../lib/server/ai-provider";

type LlmRequest = {
  prompt?: string;
  context?: string;
  style?: string;
  nowState?: Record<string, string>;
};

export async function POST(request: Request) {
  const access = requireAccess(request, CHAT_LIMITS());
  if (!access.ok) {
    return access.response;
  }

  const model = process.env.OPENAI_CHAT_MODEL ?? "gpt-4o-mini";

  const parsed = await readJsonBody(request);
  const parsedError = errorPayload(parsed);
  if (parsedError) {
    return NextResponse.json({ error: parsedError.error }, { status: parsedError.status });
  }
  const parsedPrompt = parsePrompt(successOf(parsed).value.prompt);
  const parsedPromptError = errorPayload(parsedPrompt);
  if (parsedPromptError) {
    return NextResponse.json({ error: parsedPromptError.error }, { status: parsedPromptError.status });
  }

  const payload = successOf(parsed).value as LlmRequest;
  payload.prompt = successOf(parsedPrompt).prompt;

  const systemPrompt = [
    "You are an executive coaching assistant using Heron and Gestalt guidance.",
    "Always output STRICT JSON and nothing else.",
    "Rules:",
    "- Ask concise, empathetic questions that drive ownership.",
    "- Use Heron push/pull: 70% pull (supportive/catalytic/cathartic) and 30% push (confronting/informative/prescriptive).",
    "- Avoid confronting when stress is high or readiness is low.",
    "- Use Gestalt in-the-moment moves periodically (awareness/contact/experiment/integration).",
    "- Keep tone aligned with coachee style and current context.",
    "- Never label the user with a personality type.",
    "JSON schema:",
    "{",
    '  "question": "string",',
    '  "heron_mode": "supportive|catalytic|cathartic|confronting|informative|prescriptive",',
    '  "push_pull": "pull|push",',
    '  "intensity": 1,',
    '  "gestalt_move": "awareness|contact|experiment|integration|none",',
    '  "action_focus": "short action or ownership focus",',
    '  "tone_notes": "short tone reminder"',
    "}"
  ].join("\n");

  const nowState = payload.nowState ? JSON.stringify(payload.nowState) : "{}";
  const userContent = `Context: ${payload.context ?? "general"}\nStyle: ${payload.style ?? "balanced"
    }\nNowState: ${nowState}\nUser: ${payload.prompt ?? ""}`;

  let response: Response;
  try {
    ({ response } = await completeCoachingChat({
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent }
      ],
      temperature: 0.5,
      responseFormat: { type: "json_object" }
    }));
  } catch {
    return NextResponse.json({ error: "AI coaching isn't available right now." }, { status: 503 });
  }

  if (!response.ok) {
    const errorText = await response.text();
    return NextResponse.json(
      { error: "OpenAI request failed.", details: errorText },
      { status: 502 }
    );
  }

  const data = await response.json();
  const text = data?.choices?.[0]?.message?.content ?? "";

  return NextResponse.json({ text });
}

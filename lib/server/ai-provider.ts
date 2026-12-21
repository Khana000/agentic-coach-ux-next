import { recordProviderMetric } from "./operations-metrics";\n\nexport type AiMessage = { role: "system" | "user" | "assistant"; content: string };

export type AiCompletionRequest = {
  messages: AiMessage[];
  model: string;
  temperature?: number;
  maxCompletionTokens?: number;
  responseFormat?: { type: "json_object" };
};

export type AiCompletionResult = {
  response: Response;
  provider: "antigravity" | "openai";
  fallbackUsed: boolean;
  latencyMs: number;
};

const isNetworkFailure = (error: unknown) => {
  const value = error as { message?: string; cause?: { code?: string } };
  const message = value?.message ?? String(error);
  return value?.cause?.code === "ENOTFOUND" || value?.cause?.code === "EAI_AGAIN" || /ENOTFOUND|getaddrinfo|EAI_AGAIN|fetch failed/i.test(message);
};

const logMetric = (event: Record<string, unknown>) =>
  console.info(JSON.stringify({ component: "ai_provider_gateway", ...event }));

const callOpenAi = (request: AiCompletionRequest, apiKey: string) =>
  fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: request.model,
      messages: request.messages,
      temperature: request.temperature ?? 0.4,
      ...(request.maxCompletionTokens ? { max_completion_tokens: request.maxCompletionTokens } : {}),
      ...(request.responseFormat ? { response_format: request.responseFormat } : {})
    }),
    cache: "no-store"
  });

export async function completeCoachingChat(request: AiCompletionRequest): Promise<AiCompletionResult> {
  const startedAt = Date.now();
  const openaiKey = process.env.OPENAI_API_KEY?.trim() ?? "";
  const antigravKey = process.env.ANTIGRAVITY_API_KEY?.trim() ?? "";
  const antigravEndpoint = process.env.ANTIGRAVITY_API_URL?.trim() ?? "";

  if (!openaiKey && !(antigravKey && antigravEndpoint)) {
    throw new Error("ai_not_configured");
  }

  if (antigravKey && antigravEndpoint) {
    try {
      const response = await fetch(antigravEndpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${antigravKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: request.model,
          messages: request.messages,
          temperature: request.temperature ?? 0.4,
          ...(request.maxCompletionTokens ? { max_completion_tokens: request.maxCompletionTokens } : {})
        }),
        cache: "no-store"
      });
      const latencyMs = Date.now() - startedAt;
      logMetric({ provider: "antigravity", fallbackUsed: false, latencyMs, ok: response.ok, status: response.status });\n      recordProviderMetric({ provider: "antigravity", kind: "ai", fallbackUsed: false, latencyMs, ok: response.ok });
      return { response, provider: "antigravity", fallbackUsed: false, latencyMs };
    } catch (error) {
      if (!openaiKey || !isNetworkFailure(error)) throw error;
      logMetric({ provider: "antigravity", fallbackUsed: true, latencyMs: Date.now() - startedAt, ok: false, error: "network_failure" });\n      recordProviderMetric({ provider: "antigravity", kind: "ai", fallbackUsed: true, latencyMs: Date.now() - startedAt, ok: false });
    }
  }

  const response = await callOpenAi(request, openaiKey);
  const latencyMs = Date.now() - startedAt;
  logMetric({ provider: "openai", fallbackUsed: Boolean(antigravKey && antigravEndpoint), latencyMs, ok: response.ok, status: response.status });\n  recordProviderMetric({ provider: "openai", kind: "ai", fallbackUsed: Boolean(antigravKey && antigravEndpoint), latencyMs, ok: response.ok });
  return { response, provider: "openai", fallbackUsed: Boolean(antigravKey && antigravEndpoint), latencyMs };
}

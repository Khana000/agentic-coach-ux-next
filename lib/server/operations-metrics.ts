export type ProviderMetric = {
  provider: "antigravity" | "openai" | "elevenlabs";
  kind: "ai" | "voice";
  ok: boolean;
  latencyMs: number;
  fallbackUsed?: boolean;
  at: number;
};

const MAX_METRICS = 500;
const metrics: ProviderMetric[] = [];

export const recordProviderMetric = (metric: Omit<ProviderMetric, "at">) => {
  metrics.push({ ...metric, at: Date.now() });
  if (metrics.length > MAX_METRICS) metrics.splice(0, metrics.length - MAX_METRICS);
};

export const operationsMetricSnapshot = () => {
  const recent = metrics.slice(-200);
  const ai = recent.filter((m) => m.kind === "ai");
  const voice = recent.filter((m) => m.kind === "voice");
  const avg = (items: ProviderMetric[]) => items.length ? Math.round(items.reduce((sum,m)=>sum+m.latencyMs,0)/items.length) : 0;
  const failures = recent.filter((m) => !m.ok).length;
  return {
    totalProviderCalls: recent.length,
    aiCalls: ai.length,
    voiceCalls: voice.length,
    failures,
    successRate: recent.length ? Math.round(((recent.length-failures)/recent.length)*1000)/10 : 100,
    aiLatencyMs: avg(ai),
    voiceLatencyMs: avg(voice),
    fallbacks: ai.filter((m)=>m.fallbackUsed).length,
    providers: {
      antigravity: recent.filter((m)=>m.provider==="antigravity").length,
      openai: recent.filter((m)=>m.provider==="openai").length,
      elevenlabs: recent.filter((m)=>m.provider==="elevenlabs").length
    }
  };
};

export type ProviderMetric = {
  provider: "antigravity" | "openai" | "elevenlabs";
  kind: "ai" | "voice";
  ok: boolean;
  latencyMs: number;
  fallbackUsed?: boolean;
  at: number;
};

type OperationalEvent = {
  area: "storage" | "delivery" | "reminder" | "auth" | "rate-limit";
  ok: boolean;
  latencyMs?: number;
  at: number;
};

const MAX_METRICS = 500;
const metrics: ProviderMetric[] = [];
const events: OperationalEvent[] = [];

export const recordProviderMetric = (metric: Omit<ProviderMetric, "at">) => {
  metrics.push({ ...metric, at: Date.now() });
  if (metrics.length > MAX_METRICS) metrics.splice(0, metrics.length - MAX_METRICS);
};

export const recordOperationalEvent = (event: Omit<OperationalEvent, "at">) => {
  events.push({ ...event, at: Date.now() });
  if (events.length > MAX_METRICS) events.splice(0, events.length - MAX_METRICS);
};

const percentile = (values: number[], p: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a,b)=>a-b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
};

export const operationsMetricSnapshot = () => {
  const recent = metrics.slice(-200);
  const recentEvents = events.slice(-200);
  const ai = recent.filter((m) => m.kind === "ai");
  const voice = recent.filter((m) => m.kind === "voice");
  const avg = (items: ProviderMetric[]) => items.length ? Math.round(items.reduce((sum,m)=>sum+m.latencyMs,0)/items.length) : 0;
  const failures = recent.filter((m) => !m.ok).length;
  const operationalFailures = recentEvents.filter((e)=>!e.ok).length;
  return {
    totalProviderCalls: recent.length,
    aiCalls: ai.length,
    voiceCalls: voice.length,
    failures,
    successRate: recent.length ? Math.round(((recent.length-failures)/recent.length)*1000)/10 : 100,
    aiLatencyMs: avg(ai),
    voiceLatencyMs: avg(voice),
    aiP95LatencyMs: percentile(ai.map(m=>m.latencyMs), .95),
    voiceP95LatencyMs: percentile(voice.map(m=>m.latencyMs), .95),
    fallbacks: ai.filter((m)=>m.fallbackUsed).length,
    providers: {
      antigravity: recent.filter((m)=>m.provider==="antigravity").length,
      openai: recent.filter((m)=>m.provider==="openai").length,
      elevenlabs: recent.filter((m)=>m.provider==="elevenlabs").length
    },
    operational: {
      events: recentEvents.length,
      failures: operationalFailures,
      successRate: recentEvents.length ? Math.round(((recentEvents.length-operationalFailures)/recentEvents.length)*1000)/10 : 100,
      byArea: {
        storage: recentEvents.filter(e=>e.area==="storage").length,
        delivery: recentEvents.filter(e=>e.area==="delivery").length,
        reminder: recentEvents.filter(e=>e.area==="reminder").length,
        auth: recentEvents.filter(e=>e.area==="auth").length,
        rateLimit: recentEvents.filter(e=>e.area==="rate-limit").length
      }
    },
    scope: "instance-local",
    scopeWarning: "Provider and operational event counters are diagnostic per runtime instance; durable service health is calculated separately from MongoDB and deployment logs."
  };
};

export const __resetOperationsMetricsForTests = () => { metrics.length = 0; events.length = 0; };

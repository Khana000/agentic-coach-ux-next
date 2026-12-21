type Entry = { state: "pending" | "sent"; expiresAt: number };

const entries = new Map<string, Entry>();
const DEFAULT_WINDOW_MS = 10 * 60_000;

const cleanup = (now: number) => {
  entries.forEach((value, key) => { if (value.expiresAt <= now) entries.delete(key); });
};

export const beginDelivery = (key: string, now = Date.now(), windowMs = DEFAULT_WINDOW_MS) => {
  cleanup(now);
  const existing = entries.get(key);
  if (existing) return { ok: false as const, state: existing.state };
  entries.set(key, { state: "pending", expiresAt: now + windowMs });
  return { ok: true as const };
};

export const completeDelivery = (key: string, now = Date.now(), windowMs = DEFAULT_WINDOW_MS) => {
  entries.set(key, { state: "sent", expiresAt: now + windowMs });
};

export const failDelivery = (key: string) => {
  const existing = entries.get(key);
  if (existing?.state === "pending") entries.delete(key);
};

export const __resetDeliveryIdempotencyForTests = () => entries.clear();

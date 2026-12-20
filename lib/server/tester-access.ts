import { timingSafeEqual } from "crypto";

export type NamedTester = { id: string; code: string; name: string };
export const TESTER_USE_LIMIT = 2;

function testers(): NamedTester[] {
  // Test access is never accepted by a production deployment.
  if (process.env["VERCEL_ENV"] === "production") return [];
  try {
    const rows: unknown = JSON.parse(process.env["NAMED_TESTER_CODES"]?.trim() || "[]");
    if (!Array.isArray(rows) || rows.length > 200) return [];
    const entries = rows.flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const { id, code, name } = row as Record<string, unknown>;
      return typeof id === "string" && /^[a-f0-9]{32}$/.test(id)
        && typeof code === "string" && /^[A-Za-z0-9_-]{8,100}$/.test(code)
        && typeof name === "string" && name.trim().length > 0 && name.trim().length <= 80 && !/[\r\n]/.test(name)
        ? [{ id, code, name: name.trim() }] : [];
    });
    if (new Set(entries.map((r) => r.code)).size !== entries.length
      || new Set(entries.map((r) => r.id)).size !== entries.length) return [];
    return entries;
  } catch {
    return [];
  }
}

export const testerById = (id: string) => testers().find((row) => row.id === id);
export const findTester = (candidate: string) => {
  const input = Buffer.from(candidate);
  return testers().find(({ code }) => {
    const a = Buffer.from(code);
    return a.length === input.length && timingSafeEqual(a, input);
  });
};

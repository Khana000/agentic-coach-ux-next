import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { acceptedVoicePlan } from "../../../../lib/agreement";
import { isIsoDate, londonStart, londonToday } from "../../../../lib/action-plan";
import { actionKeyFor, type AgreedAction } from "../../../../lib/action-record";
import getMongoClient from "../../../../lib/mongodb";
import { requireAccess } from "../../../../lib/server/access";
import { saveSessionActions } from "../../../../lib/server/action-storage";
import { errorPayload, readJsonBody, successOf } from "../../../../lib/server/request-validation";
import { logActionStorageError } from "../../../../lib/server/session-storage";

export const dynamic = "force-dynamic";

const problem = (error: string, status: number) => NextResponse.json({ error }, { status });

const approvedHistory = async (id: string, ownerId: string) => {
  if (!ObjectId.isValid(id)) return null;
  const client = await getMongoClient();
  const row = await client.db(process.env.MONGO_DB_NAME?.trim() || "coaching")
    .collection("sessions").findOne({ _id: new ObjectId(id), ownerId }, {
      projection: { messages: 1, startedAt: 1, createdAt: 1 }
    });
  if (!row) return null;
  const at = new Date(row.startedAt ?? row.createdAt);
  if (!Number.isFinite(at.getTime())) return [];
  const messages = Array.isArray(row.messages)
    ? row.messages.filter((message) => message && typeof message.role === "string" && typeof message.content === "string")
    : [];
  return acceptedVoicePlan(messages, londonToday(at));
};

export async function GET(request: Request) {
  const access = requireAccess(request);
  if (!access.ok) return access.response;
  const id = new URL(request.url).searchParams.get("sessionId") ?? "";
  try {
    const plan = await approvedHistory(id, access.sid);
    return plan ? NextResponse.json({ plan }) : problem("Saved session not found.", 404);
  } catch (error) {
    logActionStorageError("list", error);
    return problem("Could not read the saved actions.", 503);
  }
}

export async function POST(request: Request) {
  const access = requireAccess(request);
  if (!access.ok) return access.response;
  const parsed = await readJsonBody(request);
  const invalid = errorPayload(parsed);
  if (invalid) return problem(invalid.error, invalid.status);
  const body = successOf(parsed).value as Record<string, unknown> | null;
  if (body?.reviewed !== true || !Array.isArray(body.actions) || body.actions.length < 1 || body.actions.length > 8)
    return problem("Review one to eight actions first.", 400);
  const id = typeof body.sessionId === "string" ? body.sessionId : "";
  const hash = typeof body.sourceHash === "string" ? body.sourceHash : "";
  if (Boolean(id) === Boolean(hash) || (hash && !/^[a-f0-9]{64}$/.test(hash)))
    return problem("A saved session or transcript reference is required.", 400);
  const reviewed: AgreedAction[] = [];
  const distinct = new Set<string>();
  for (const row of body.actions) {
    const title = typeof row?.title === "string" ? row.title.trim() : "";
    const date = row?.dueAt ?? null;
    const time = row?.dueTime ?? null;
    if (title.length < 3 || title.length > 240 || /[\r\n]/.test(title) ||
        (date !== null && !isIsoDate(date)) ||
        (time !== null && (typeof time !== "string" || !date || !londonStart(date, time))))
      return problem("Check the action title and UK due date or time.", 400);
    const key = actionKeyFor(title);
    if (!key || distinct.has(key)) return problem("Remove duplicate actions and try again.", 400);
    distinct.add(key);
    reviewed.push({ title, dueAt: date, dueTime: time });
  }
  try {
    if (id) {
      const plan = await approvedHistory(id, access.sid);
      if (!plan) return problem("Saved session not found.", 404);
      const allowed = new Set(plan.map((item) => actionKeyFor(item.activity)));
      if (!reviewed.every((item) => allowed.has(actionKeyFor(item.title))))
        return problem("Only explicitly agreed actions from this session can be recovered.", 409);
    }
    const actions = await saveSessionActions(access.sid, id || "transcript:" + hash, reviewed);
    if (actions.length !== reviewed.length) return problem("Not all actions were verified in storage.", 503);
    return NextResponse.json({ actions });
  } catch (error) {
    logActionStorageError("save", error);
    return problem("Unable to save recovered actions. You can retry safely.", 503);
  }
}

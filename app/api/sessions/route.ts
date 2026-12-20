import { measureOperation } from "../../../lib/server/operations";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { agreedActionsFromSession, ACTION_STORAGE_ERROR } from "../../../lib/action-record";
import { requireAccess } from "../../../lib/server/access";
import { saveSessionActions } from "../../../lib/server/action-storage";
import getMongoClient from "../../../lib/mongodb";
import { errorPayload, readJsonBody, successOf } from "../../../lib/server/request-validation";
import { logActionStorageError, logSessionStorageError } from "../../../lib/server/session-storage";
import { prepareSessionSave, SESSION_STORAGE_ERROR } from "../../../lib/session-record";

export const dynamic = "force-dynamic";

const COLLECTION = "sessions";

const dbName = () => process.env["MONGO_DB_NAME"]?.trim() || "coaching";

const storageFailure = (operation: "list" | "save", error: unknown) => {
  logSessionStorageError(operation, error);
  return NextResponse.json({ error: SESSION_STORAGE_ERROR }, { status: 503 });
};

export async function GET(request: Request) {
  const access = requireAccess(request);
  if (!access.ok) {
    return access.response;
  }

  try {
    const { searchParams } = new URL(request.url);
    const limitParam = Number(searchParams.get("limit") ?? 20);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 100) : 20;

    const client = await getMongoClient();
    const sessions = await client
      .db(dbName())
      .collection(COLLECTION)
      .find({ ownerId: access.sid })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    return NextResponse.json({
      sessions: sessions.map(
        ({ _id, ownerId: _ownerId, messages: _messages, plan: _plan, actionHubItems: _hub, actionDueDates: _dates, nowState: _now, ...session }) => ({
          id: _id.toString(),
          ...session
        })
      )
    });
  } catch (error) {
    return storageFailure("list", error);
  }
}

export async function POST(request: Request) {
  return measureOperation("sessions", request, () => handleMeasuredRequest(request));
}

async function handleMeasuredRequest(request: Request) {
  const access = requireAccess(request);
  if (!access.ok) {
    return access.response;
  }

  const parsed = await readJsonBody(request);
  const parsedError = errorPayload(parsed);
  if (parsedError) {
    return NextResponse.json({ error: parsedError.error }, { status: parsedError.status });
  }

  const raw = successOf(parsed).value;
  const draftId = typeof raw.clientSessionId === "string" && /^[0-9a-f]{24}$/.test(raw.clientSessionId)
    ? new ObjectId(raw.clientSessionId)
    : null;
  if ((raw.clientSessionId !== undefined || raw.transferActionsOnly === true) && !draftId) {
    return NextResponse.json({ error: "Invalid coaching session identifier." }, { status: 400 });
  }
  const prepared = prepareSessionSave(raw);
  const preparedError = errorPayload(prepared);
  if (preparedError) {
    return NextResponse.json({ error: preparedError.error }, { status: preparedError.status });
  }
  const payload = successOf(prepared).payload;

  const now = new Date();
  const session = {
    ...payload,
    ownerId: access.sid,
    createdAt: now,
    updatedAt: now
  };

  try {
    const client = await getMongoClient();
    const db = client.db(dbName());
    const id = draftId ?? new ObjectId();
    let sessionId = id.toString();
    const agreed = agreedActionsFromSession(payload);
    if (raw.transferActionsOnly === true) {
      if (!agreed.length) return NextResponse.json({ error: "No agreed actions to transfer." }, { status: 400 });
      try {
        const actions = await saveSessionActions(access.sid, sessionId, agreed, now);
        return NextResponse.json({ id: sessionId, actions });
      } catch (error) {
        logActionStorageError("save", error);
        return NextResponse.json({ error: ACTION_STORAGE_ERROR }, { status: 503 });
      }
    }
    const { createdAt, ownerId, ...mutableSession } = session;
    const sessionCollection = db.collection(COLLECTION);
    const insertedId = draftId
      ? (await sessionCollection.updateOne(
          { _id: id, ownerId },
          { $set: mutableSession, $setOnInsert: { createdAt } },
          { upsert: true }
        )).upsertedId
      : (await sessionCollection.insertOne(session)).insertedId;
    sessionId = (insertedId ?? id).toString();
    let actions: Awaited<ReturnType<typeof saveSessionActions>> = [];
    if (agreed.length) {
      try {
        actions = await saveSessionActions(access.sid, sessionId, agreed, now);
      } catch (actionError) {
        try {
          if (insertedId) await sessionCollection.deleteOne({ _id: insertedId, ownerId: access.sid });
        } catch (rollbackError) {
          logSessionStorageError("delete", rollbackError);
        }
        logActionStorageError("save", actionError);
        return NextResponse.json({ error: ACTION_STORAGE_ERROR }, { status: 503 });
      }
    }
    const { ownerId: _ownerId, ...publicSession } = session;
    return NextResponse.json({
      id: sessionId,
      ...publicSession,
      actions
    });
  } catch (error) {
    return storageFailure("save", error);
  }
}

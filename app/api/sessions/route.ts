import { coachingCollection } from "../../../lib/server/preview-collections";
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
      .collection(coachingCollection(COLLECTION))
      .find({ tenantId: access.identity.tenantId,
    userId: access.identity.userId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    return NextResponse.json({
      sessions: sessions.map(
        ({ _id, tenantId: _tenantId, userId: _userId, ownerId: _ownerId, messages: _messages, plan: _plan, actionHubItems: _hub, actionDueDates: _dates, nowState: _now, ...session }) => ({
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
  const access = requireAccess(request);
  if (!access.ok) {
    return access.response;
  }

  const parsed = await readJsonBody(request);
  const parsedError = errorPayload(parsed);
  if (parsedError) {
    return NextResponse.json({ error: parsedError.error }, { status: parsedError.status });
  }

  const prepared = prepareSessionSave(successOf(parsed).value);
  const preparedError = errorPayload(prepared);
  if (preparedError) {
    return NextResponse.json({ error: preparedError.error }, { status: preparedError.status });
  }
  const payload = successOf(prepared).payload;

  const now = new Date();
  const session = {
    ...payload,
    tenantId: access.identity.tenantId,
    userId: access.identity.userId,
    createdAt: now,
    updatedAt: now
  };

  try {
    const client = await getMongoClient();
    const db = client.db(dbName());
    const result = await db.collection(coachingCollection(COLLECTION)).insertOne(session);
    const sessionId = result.insertedId.toString();
    const agreed = agreedActionsFromSession(payload);
    if (agreed.length) {
      try {
        await saveSessionActions(access.identity, sessionId, agreed, now);
      } catch (actionError) {
        try {
          await db.collection(coachingCollection(COLLECTION)).deleteOne({ _id: result.insertedId, tenantId: access.identity.tenantId, userId: access.identity.userId });
        } catch (rollbackError) {
          logSessionStorageError("delete", rollbackError);
        }
        logActionStorageError("save", actionError);
        return NextResponse.json({ error: ACTION_STORAGE_ERROR }, { status: 503 });
      }
    }
    const { tenantId: _tenantId, userId: _userId, ownerId: _ownerId, ...publicSession } = session as typeof session & { ownerId?: string };
    return NextResponse.json({
      id: sessionId,
      ...publicSession
    });
  } catch (error) {
    return storageFailure("save", error);
  }
}

import { coachingCollection } from "../../../../lib/server/preview-collections";
import { NextResponse } from "next/server";
import { requireAccess } from "../../../../lib/server/access";
import { ObjectId } from "mongodb";
import getMongoClient from "../../../../lib/mongodb";
import { errorPayload, parseSessionMessages, readJsonBody, successOf } from "../../../../lib/server/request-validation";
import { logSessionStorageError } from "../../../../lib/server/session-storage";
import { SESSION_STORAGE_ERROR } from "../../../../lib/session-record";

export const dynamic = "force-dynamic";

const COLLECTION = "sessions";
const dbName = () => process.env["MONGO_DB_NAME"]?.trim() || "coaching";

const storageFailure = (operation: "load" | "update" | "delete", error: unknown) => {
  logSessionStorageError(operation, error);
  return NextResponse.json({ error: SESSION_STORAGE_ERROR }, { status: 503 });
};

type SessionSummary = {
  bullets?: string[];
  insights?: string[];
  actions?: Array<{
    title: string;
    when?: string;
    confidence?: "low" | "medium" | "high";
  }>;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const toObjectId = (id: string) => (ObjectId.isValid(id) ? new ObjectId(id) : null);

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const access = requireAccess(request);
  if (!access.ok) {
    return access.response;
  }

  try {
    const objectId = toObjectId(params.id);
    if (!objectId) {
      return NextResponse.json({ error: "Invalid session id." }, { status: 400 });
    }

    const client = await getMongoClient();
    const db = client.db(dbName());
    const session = await db.collection(coachingCollection(COLLECTION)).findOne({ _id: objectId, tenantId: access.identity.tenantId, userId: access.identity.userId });

    if (!session) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }

    const { _id, tenantId: _tenantId, userId: _userId, ownerId: _ownerId, ...rest } = session;
    return NextResponse.json({
      id: _id.toString(),
      ...rest
    });
  } catch (error) {
    return storageFailure("load", error);
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const access = requireAccess(request);
  if (!access.ok) {
    return access.response;
  }

  try {
    const objectId = toObjectId(params.id);
    if (!objectId) {
      return NextResponse.json({ error: "Invalid session id." }, { status: 400 });
    }

    const parsed = await readJsonBody(request);
    const parsedError = errorPayload(parsed);
    if (parsedError) {
      return NextResponse.json({ error: parsedError.error }, { status: parsedError.status });
    }
    const payload = successOf(parsed).value;

    const updates: Record<string, unknown> = {};

    if (typeof payload.title === "string" && payload.title.trim()) {
      updates.title = payload.title.trim().slice(0, 120);
    }
    if (typeof payload.context === "string") {
      updates.context = payload.context;
    }
    if (typeof payload.style === "string") {
      updates.style = payload.style;
    }
    if (isPlainObject(payload.nowState)) {
      updates.nowState = payload.nowState;
    }
    if (payload.messages !== undefined) {
      const parsedMessages = parseSessionMessages(payload.messages);
      const parsedMessagesError = errorPayload(parsedMessages);
      if (parsedMessagesError) {
        return NextResponse.json({ error: parsedMessagesError.error }, { status: parsedMessagesError.status });
      }
      updates.messages = successOf(parsedMessages).messages;
    }
    if (isPlainObject(payload.summary)) {
      updates.summary = payload.summary as SessionSummary;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: "No valid fields to update." }, { status: 400 });
    }

    updates.updatedAt = new Date();

    const client = await getMongoClient();
    const db = client.db(dbName());
    const result = await db
      .collection(coachingCollection(COLLECTION))
      .findOneAndUpdate({ _id: objectId, tenantId: access.identity.tenantId, userId: access.identity.userId }, { $set: updates }, { returnDocument: "after" });

    // MongoDB v6 returns the document directly unless includeResultMetadata=true.
    const updatedSession = ((result as unknown as { value?: Record<string, unknown> | null })?.value ??
      result) as ({ _id: ObjectId } & Record<string, unknown>) | null;

    if (!updatedSession) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }

    const { _id, tenantId: _tenantId, userId: _userId, ownerId: _ownerId, ...rest } = updatedSession;
    return NextResponse.json({
      id: _id.toString(),
      ...rest
    });
  } catch (error) {
    return storageFailure("update", error);
  }
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const access = requireAccess(request);
  if (!access.ok) {
    return access.response;
  }

  try {
    const objectId = toObjectId(params.id);
    if (!objectId) {
      return NextResponse.json({ error: "Invalid session id." }, { status: 400 });
    }

    const client = await getMongoClient();
    const db = client.db(dbName());
    const result = await db.collection(coachingCollection(COLLECTION)).deleteOne({ _id: objectId, tenantId: access.identity.tenantId, userId: access.identity.userId });

    if (!result.deletedCount) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    return storageFailure("delete", error);
  }
}

// MongoDB store for agreed coaching actions. Scoped by the same access identity as sessions.

import { createHash, randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { draftsFromAgreed, type ActionStatus, type AgreedAction } from "../action-record";
import getMongoClient from "../mongodb";

const COLLECTION = "actions";

const dbName = () => process.env["MONGO_DB_NAME"]?.trim() || "coaching";

type ActionDocument = {
  _id: ObjectId;
  ownerId: string;
  sessionId: string;
  actionKey: string;
  title: string;
  status: ActionStatus;
  completedAt: Date | string | null;
  dueAt: string | null;
  dueTime?: string | null;
  reminderEmail?: string | null;
  scheduleVersion?: number;
  invitedVersion?: number;
  remindedOn?: string;
  pendingAttempt?: string;
  createdAt: Date | string;
  updatedAt: Date | string;
};

const asIso = (value: Date | string | null | undefined) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : null;
};

export const toPublicAction = (doc: ActionDocument) => ({
  id: doc._id.toString(),
  sessionId: doc.sessionId,
  title: doc.title,
  status: doc.status === "done" ? ("done" as const) : ("open" as const),
  completedAt: asIso(doc.completedAt),
  dueTime: doc.dueTime ?? null,
  reminderEmail: doc.reminderEmail ?? null,
  dueAt: typeof doc.dueAt === "string" ? doc.dueAt : null,
  createdAt: asIso(doc.createdAt),
  updatedAt: asIso(doc.updatedAt)
});

export const collectionFor = async () => {
  const client = await getMongoClient();
  return client.db(dbName()).collection<ActionDocument>(COLLECTION);
};

export const listOwnerActions = async (ownerId: string, limit: number) => {
  const collection = await collectionFor();
  const docs = await collection.find({ ownerId, pendingAttempt: { $exists: false } }).sort({ createdAt: -1 }).limit(limit).toArray();
  return docs.map((doc) => toPublicAction(doc));
};

const actionId = (ownerId: string, sessionId: string, key: string) =>
  new ObjectId(createHash("sha256").update(JSON.stringify([ownerId, sessionId, key])).digest("hex").slice(0, 24));

const alreadyExists = (error: unknown) => !!error && typeof error === "object"
  && "code" in error && error.code === 11000;

/** Commit only verified rows and never reset schedules or status on retries. */
export const saveSessionActions = async (ownerId: string, sessionId: string, items: AgreedAction[], now = new Date()) => {
  const drafts = draftsFromAgreed(items);
  if (!drafts.length) return [];
  const collection = await collectionFor();
  const scope = { ownerId, sessionId };
  const attempt = randomUUID();
  try {
    for (let retry = 0; retry < 3; retry++) {
      // Keep any pre-existing ObjectIds (including rows saved by older builds).
      const existing = await collection.find(scope).toArray();
      const byKey = new Map(existing.map((doc) => [doc.actionKey, doc]));
      const ids = [];
      for (const draft of drafts) {
        const present = byKey.get(draft.actionKey);
        const id = present?._id ?? actionId(ownerId, sessionId, draft.actionKey);
        ids.push(id);
        if (present) continue;
        const document: ActionDocument = {
          ...scope, _id: id, pendingAttempt: attempt, actionKey: draft.actionKey,
          title: draft.title, status: "open", completedAt: null,
          dueTime: draft.dueTime ?? null, dueAt: draft.dueAt, createdAt: now, updatedAt: now
        };
        try {
          await collection.insertOne(document);
        } catch (error) {
          if (!alreadyExists(error)) throw error;
        }
      }
      const selection = { ...scope, _id: { $in: ids } };
      // A concurrent successful request adopts matching pending rows. An earlier failed writer
      // cannot remove an adopted row, and a deletion before adoption is detected by verification.
      await collection.updateMany(selection, { $unset: { pendingAttempt: "" } });
      const saved = await collection.find({ ...selection, pendingAttempt: { $exists: false } }).toArray();
      if (saved.length === ids.length) {
        const savedById = new Map(saved.map((row) => [String(row._id), row]));
        return ids.map((id) => toPublicAction(savedById.get(String(id))!));
      }
    }
    throw new Error("Action storage was busy; please try again.");
  } catch (error) {
    await collection.deleteMany({ ...scope, pendingAttempt: attempt });
    throw error;
  }
};

const readUpdated = (result: unknown): ActionDocument | null => {
  if (!result || typeof result !== "object") return null;
  if ("value" in result) {
    const value = (result as { value?: ActionDocument | null }).value;
    return value && value._id ? value : null;
  }
  const doc = result as ActionDocument;
  return doc._id ? doc : null;
};

export const setActionStatus = async (
  ownerId: string,
  id: string,
  status: ActionStatus,
  now = new Date()
): Promise<{ ok: true; action: ReturnType<typeof toPublicAction> } | { ok: false; error: string; status: number }> => {
  if (!ObjectId.isValid(id)) return { ok: false, error: "Invalid action id.", status: 400 };
  const collection = await collectionFor();
  const result = await collection.findOneAndUpdate(
    { _id: new ObjectId(id), ownerId },
    { $set: { status, completedAt: status === "done" ? now : null, updatedAt: now } },
    { returnDocument: "after" }
  );
  const updated = readUpdated(result);
  if (!updated) return { ok: false, error: "Action not found.", status: 404 };
  return { ok: true, action: toPublicAction(updated) };
};

export async function scheduleAction(ownerId: string, id: string, schedule: {
  dueAt: string | null; dueTime: string | null; reminderEmail: string | null
}) {
  if (!ObjectId.isValid(id)) return null;
  const collection = await collectionFor();
  const scope = { _id: new ObjectId(id), ownerId, pendingAttempt: { $exists: false as const } };
  const updated = readUpdated(await collection.findOneAndUpdate(
    { ...scope, $or: [
      { dueAt: { $ne: schedule.dueAt } },
      { dueTime: { $ne: schedule.dueTime } },
      { reminderEmail: { $ne: schedule.reminderEmail } }
    ] },
    { $set: { ...schedule, updatedAt: new Date() }, $inc: { scheduleVersion: 1 } },
    { returnDocument: "after" }
  ));
  const action = updated ?? await collection.findOne(scope);
  return action ? toPublicAction(action) : null;
}

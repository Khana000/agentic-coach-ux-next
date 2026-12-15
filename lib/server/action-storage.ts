// MongoDB store for agreed coaching actions. Scoped by the same access identity as sessions.

import { ObjectId } from "mongodb";
import { draftsFromAgreed, type ActionDraft, type ActionStatus, type AgreedAction } from "../action-record";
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
  const docs = await collection.find({ ownerId }).sort({ createdAt: -1 }).limit(limit).toArray();
  return docs.map((doc) => toPublicAction(doc));
};

/** Insert agreed actions for a newly saved session. An existing done action keeps its status. */
export const saveSessionActions = async (ownerId: string, sessionId: string, items: AgreedAction[], now = new Date()) => {
  const drafts = draftsFromAgreed(items);
  if (!drafts.length) return [];
  const collection = await collectionFor();
  const existing = await collection.find({ ownerId, sessionId }).toArray();
  const byKey = new Map(existing.map((doc) => [doc.actionKey, doc]));
  const saved = [];
  for (const draft of drafts) {
    const current = byKey.get(draft.actionKey);
    saved.push(await upsertDraft(collection, ownerId, sessionId, draft, current, now));
  }
  return saved;
};

const upsertDraft = async (
  collection: Awaited<ReturnType<typeof collectionFor>>,
  ownerId: string,
  sessionId: string,
  draft: ActionDraft,
  current: ActionDocument | undefined,
  now: Date
) => {
  if (current) {
    await collection.updateOne(
      { _id: current._id, ownerId },
      { $set: { title: draft.title, dueAt: draft.dueAt, updatedAt: now } }
    );
    return toPublicAction({ ...current, title: draft.title, dueAt: draft.dueAt, updatedAt: now });
  }
  const document: Omit<ActionDocument, "_id"> = {
    ownerId,
    sessionId,
    actionKey: draft.actionKey,
    title: draft.title,
    status: "open",
    completedAt: null,
    dueTime: draft.dueTime ?? null,
    dueAt: draft.dueAt,
    createdAt: now,
    updatedAt: now
  };
  const inserted = await collection.insertOne(document as ActionDocument);
  return toPublicAction({ ...document, _id: inserted.insertedId });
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
  const updated = readUpdated(await collection.findOneAndUpdate(
    { _id: new ObjectId(id), ownerId },
    { $set: { ...schedule, updatedAt: new Date() }, $inc: { scheduleVersion: 1 } },
    { returnDocument: "after" }
  ));
  return updated ? toPublicAction(updated) : null;
}

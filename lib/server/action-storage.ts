// MongoDB store for agreed coaching actions. Scoped by the same access identity as sessions.

import { ObjectId } from "mongodb";
import { draftsFromAgreed, type ActionDraft, type ActionPatch, type ActionStatus, type AgreedAction } from "../action-record";
import getMongoClient from "../mongodb";
import type { Identity } from "./identity";
import { ensureOperationalIndexes } from "./database-indexes";

const COLLECTION = "actions";

const dbName = () => process.env["MONGO_DB_NAME"]?.trim() || "coaching";

type ActionDocument = {
  _id: ObjectId;
  tenantId: string;
  userId: string;
  sessionId: string;
  actionKey: string;
  title: string;
  status: ActionStatus;
  completedAt: Date | string | null;
  dueAt: string | null;
  reminderEmail?: string | null;
  reminderAt?: Date | string | null;
  reminderSentAt?: Date | string | null;
  reminderLeaseUntil?: Date | string | null;
  reminderLastError?: string | null;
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
  dueAt: typeof doc.dueAt === "string" ? doc.dueAt : null,
  reminderEmail: typeof doc.reminderEmail === "string" ? doc.reminderEmail : null,
  reminderAt: asIso(doc.reminderAt),
  reminderSentAt: asIso(doc.reminderSentAt),
  createdAt: asIso(doc.createdAt),
  updatedAt: asIso(doc.updatedAt)
});

const collectionFor = async () => {
  await ensureOperationalIndexes();
  const client = await getMongoClient();
  return client.db(dbName()).collection<ActionDocument>(COLLECTION);
};

export const listOwnerActions = async (identity: Identity, limit: number) => {
  const collection = await collectionFor();
  const docs = await collection.find({ tenantId: identity.tenantId, userId: identity.userId }).sort({ createdAt: -1 }).limit(limit).toArray();
  return docs.map((doc) => toPublicAction(doc));
};

/** Insert agreed actions for a newly saved session. An existing done action keeps its status. */
export const saveSessionActions = async (identity: Identity, sessionId: string, items: AgreedAction[], now = new Date()) => {
  const drafts = draftsFromAgreed(items);
  if (!drafts.length) return [];
  const collection = await collectionFor();
  const existing = await collection.find({ tenantId: identity.tenantId, userId: identity.userId, sessionId }).toArray();
  const byKey = new Map(existing.map((doc) => [doc.actionKey, doc]));
  const saved = [];
  for (const draft of drafts) {
    const current = byKey.get(draft.actionKey);
    saved.push(await upsertDraft(collection, identity, sessionId, draft, current, now));
  }
  return saved;
};

const upsertDraft = async (
  collection: Awaited<ReturnType<typeof collectionFor>>,
  identity: Identity,
  sessionId: string,
  draft: ActionDraft,
  current: ActionDocument | undefined,
  now: Date
) => {
  if (current) {
    await collection.updateOne(
      { _id: current._id, tenantId: identity.tenantId, userId: identity.userId },
      { $set: { title: draft.title, dueAt: draft.dueAt, updatedAt: now } }
    );
    return toPublicAction({ ...current, title: draft.title, dueAt: draft.dueAt, updatedAt: now });
  }
  const document: Omit<ActionDocument, "_id"> = {
    tenantId: identity.tenantId,
    userId: identity.userId,
    sessionId,
    actionKey: draft.actionKey,
    title: draft.title,
    status: "open",
    completedAt: null,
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

export const patchAction = async (
  identity: Identity,
  id: string,
  patch: ActionPatch,
  now = new Date()
): Promise<{ ok: true; action: ReturnType<typeof toPublicAction> } | { ok: false; error: string; status: number }> => {
  if (!ObjectId.isValid(id)) return { ok: false, error: "Invalid action id.", status: 400 };
  const collection = await collectionFor();
  const set: Record<string, unknown> = { updatedAt: now };
  if (patch.dueAt !== undefined) set.dueAt = patch.dueAt;
  if (patch.reminderEmail !== undefined) set.reminderEmail = patch.reminderEmail;
  if (patch.reminderAt !== undefined) {
    set.reminderAt = patch.reminderAt ? new Date(patch.reminderAt) : null;
    set.reminderSentAt = null;
    set.reminderLeaseUntil = null;
    set.reminderLastError = null;
  }
  if (patch.reminderEmail !== undefined) {
    set.reminderSentAt = null;
    set.reminderLeaseUntil = null;
    set.reminderLastError = null;
  }
  if (patch.status !== undefined) {
    set.status = patch.status;
    set.completedAt = patch.status === "done" ? now : null;
  }
  const result = await collection.findOneAndUpdate(
    { _id: new ObjectId(id), tenantId: identity.tenantId, userId: identity.userId },
    { $set: set },
    { returnDocument: "after" }
  );
  const updated = readUpdated(result);
  if (!updated) return { ok: false, error: "Action not found.", status: 404 };
  return { ok: true, action: toPublicAction(updated) };
};

export const setActionStatus = async (identity: Identity, id: string, status: ActionStatus, now = new Date()) =>
  patchAction(identity, id, { status }, now);


export type ClaimedReminder = {
  id: string;
  tenantId: string;
  userId: string;
  title: string;
  reminderEmail: string;
  reminderAt: string;
};

export const claimDueReminders = async (now = new Date(), limit = 50): Promise<ClaimedReminder[]> => {
  const collection = await collectionFor();
  const leaseUntil = new Date(now.getTime() + 5 * 60_000);
  const candidates = await collection.find({
    status: "open",
    reminderEmail: { $type: "string", $ne: "" },
    reminderAt: { $lte: now },
    reminderSentAt: null,
    $or: [
      { reminderLeaseUntil: null },
      { reminderLeaseUntil: { $exists: false } },
      { reminderLeaseUntil: { $lte: now } }
    ]
  }).sort({ reminderAt: 1 }).limit(Math.max(1, Math.min(limit, 100))).toArray();
  const claimed: ClaimedReminder[] = [];
  for (const candidate of candidates) {
    const result = await collection.findOneAndUpdate(
      {
        _id: candidate._id,
        status: "open",
        reminderSentAt: null,
        $or: [
          { reminderLeaseUntil: null },
          { reminderLeaseUntil: { $exists: false } },
          { reminderLeaseUntil: { $lte: now } }
        ]
      },
      { $set: { reminderLeaseUntil: leaseUntil, updatedAt: now } },
      { returnDocument: "after" }
    );
    const doc = readUpdated(result);
    if (!doc || typeof doc.reminderEmail !== "string" || !doc.reminderEmail || !doc.reminderAt) continue;
    const reminderAt = asIso(doc.reminderAt);
    if (!reminderAt) continue;
    claimed.push({
      id: doc._id.toString(),
      tenantId: doc.tenantId,
      userId: doc.userId,
      title: doc.title,
      reminderEmail: doc.reminderEmail,
      reminderAt
    });
  }
  return claimed;
};

export const completeClaimedReminder = async (id: string, now = new Date()) => {
  if (!ObjectId.isValid(id)) return;
  const collection = await collectionFor();
  await collection.updateOne(
    { _id: new ObjectId(id) },
    { $set: { reminderSentAt: now, reminderLeaseUntil: null, reminderLastError: null, updatedAt: now } }
  );
};

export const failClaimedReminder = async (id: string, error: string, now = new Date()) => {
  if (!ObjectId.isValid(id)) return;
  const collection = await collectionFor();
  await collection.updateOne(
    { _id: new ObjectId(id) },
    { $set: { reminderLeaseUntil: null, reminderLastError: error.slice(0, 240), updatedAt: now } }
  );
};

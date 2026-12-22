// MongoDB store for agreed coaching actions. Scoped by the same access identity as sessions.

import { coachingCollection } from "./preview-collections";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { draftsFromAgreed, type ActionDraft, type ActionPatch, type ActionStatus, type AgreedAction } from "../action-record";
import getMongoClient from "../mongodb";
import type { Identity } from "./identity";

const COLLECTION = "actions";

const dbName = () => process.env["MONGO_DB_NAME"]?.trim() || "coaching";

export type ActionDocument = {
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
  reminderJob?: {
    id: string;
    state: "pending" | "sending" | "sent" | "failed";
    nextAt: Date;
    expiresAt: Date;
    attempts: number;
    lease?: string;
  } | null;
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
  createdAt: asIso(doc.createdAt),
  updatedAt: asIso(doc.updatedAt)
});

export const collectionFor = async () => {
  const client = await getMongoClient();
  return client.db(dbName()).collection<ActionDocument>(coachingCollection(COLLECTION));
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
  const filter = { _id: new ObjectId(id), tenantId: identity.tenantId, userId: identity.userId };
  const set: Record<string, unknown> = { updatedAt: now };
  const changesReminder = patch.reminderEmail !== undefined || patch.reminderAt !== undefined;
  let previous: ActionDocument | null = null;
  if (changesReminder) {
    previous = await collection.findOne(filter);
    if (!previous) return { ok: false, error: "Action not found.", status: 404 };
    const email = patch.reminderEmail === undefined ? previous.reminderEmail : patch.reminderEmail;
    const at = patch.reminderAt === undefined ? asIso(previous.reminderAt) : patch.reminderAt;
    if (email && at && Date.parse(at) <= now.getTime()) {
      return { ok: false, error: "Choose a reminder time in the future.", status: 400 };
    }
    // Explicit save arms the job; unchanged values never reset an existing job.
    if (!email || !at || (patch.status ?? previous.status) !== "open") set.reminderJob = null;
    else if (!previous.reminderJob || previous.reminderEmail !== email || asIso(previous.reminderAt) !== at) {
      const nextAt = new Date(at);
      set.reminderJob = { id: randomUUID(), state: "pending", nextAt, expiresAt: new Date(+nextAt + 20 * 3600_000), attempts: 0 };
    }
  }
  if (patch.status === "done") set.reminderJob = null;
  if (patch.dueAt !== undefined) set.dueAt = patch.dueAt;
  if (patch.reminderEmail !== undefined) set.reminderEmail = patch.reminderEmail;
  if (patch.reminderAt !== undefined) set.reminderAt = patch.reminderAt ? new Date(patch.reminderAt) : null;
  if (patch.status !== undefined) {
    set.status = patch.status;
    set.completedAt = patch.status === "done" ? now : null;
  }
  const result = await collection.findOneAndUpdate(
    previous ? { ...filter, updatedAt: previous.updatedAt } : filter,
    { $set: set },
    { returnDocument: "after" }
  );
  const updated = readUpdated(result);
  if (!updated) return previous
    ? { ok: false, error: "This action changed. Refresh and try again.", status: 409 }
    : { ok: false, error: "Action not found.", status: 404 };
  return { ok: true, action: toPublicAction(updated) };
};

export const setActionStatus = async (identity: Identity, id: string, status: ActionStatus, now = new Date()) =>
  patchAction(identity, id, { status }, now);

import getMongoClient from "../mongodb";

const dbName = () => process.env["MONGO_DB_NAME"]?.trim() || "coaching";
let ensured = false;
let inFlight: Promise<void> | null = null;

export const ensureOperationalIndexes = async () => {
  if (ensured) return;
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const client = await getMongoClient();
    const db = client.db(dbName());
    await Promise.all([
      db.collection("sessions").createIndex({ tenantId: 1, userId: 1, createdAt: -1 }, { name: "owner_sessions_recent" }),
      db.collection("sessions").createIndex({ tenantId: 1, createdAt: -1 }, { name: "tenant_sessions_recent" }),
      db.collection("actions").createIndex({ tenantId: 1, userId: 1, createdAt: -1 }, { name: "owner_actions_recent" }),
      db.collection("actions").createIndex(
        { tenantId: 1, userId: 1, sessionId: 1, actionKey: 1 },
        { name: "action_session_key_unique", unique: true }
      ),
      db.collection("actions").createIndex(
        { status: 1, reminderSentAt: 1, reminderAt: 1, reminderLeaseUntil: 1 },
        { name: "due_reminders" }
      )
    ]);
    ensured = true;
  })().finally(() => { inFlight = null; });
  return inFlight;
};

export const __resetOperationalIndexesForTests = () => { ensured = false; inFlight = null; };

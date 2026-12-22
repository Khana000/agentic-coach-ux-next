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
    const sessions = db.collection("sessions") as any;
    const actions = db.collection("actions") as any;
    const rateLimits = db.collection("rate_limits") as any;
    const operationalEvents = db.collection("operational_events") as any;
    if (typeof sessions.createIndex !== "function" || typeof actions.createIndex !== "function") {
      ensured = true;
      return;
    }
    await Promise.all([
      sessions.createIndex({ tenantId: 1, userId: 1, createdAt: -1 }, { name: "owner_sessions_recent" }),
      sessions.createIndex({ tenantId: 1, createdAt: -1 }, { name: "tenant_sessions_recent" }),
      actions.createIndex({ tenantId: 1, userId: 1, createdAt: -1 }, { name: "owner_actions_recent" }),
      actions.createIndex(
        { tenantId: 1, userId: 1, sessionId: 1, actionKey: 1 },
        { name: "action_session_key_unique", unique: true }
      ),
      actions.createIndex(
        { status: 1, reminderSentAt: 1, reminderAt: 1, reminderLeaseUntil: 1 },
        { name: "due_reminders" }
      ),
      rateLimits.createIndex({ expiresAt: 1 }, { name: "rate_limit_ttl", expireAfterSeconds: 0 }),
      operationalEvents.createIndex({ at: -1 }, { name: "operational_events_recent" }),
      operationalEvents.createIndex({ expiresAt: 1 }, { name: "operational_events_ttl", expireAfterSeconds: 0 })
    ]);
    ensured = true;
  })().finally(() => { inFlight = null; });
  return inFlight;
};

export const __resetOperationalIndexesForTests = () => { ensured = false; inFlight = null; };

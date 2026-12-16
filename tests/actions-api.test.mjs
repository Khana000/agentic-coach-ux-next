// Run with: npm run test:boundary
import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptedVoicePlan, isVoiceEndApproval, acceptsPlan, isVoicePlanConfirmationQuestion, numberedVoicePlan, dateRequestActions, requestsActionTransfer, transferDueDates } from "../lib/agreement.ts";
import { reminderCompletionsToApply } from "../lib/action-record.ts";
import { ObjectId } from "mongodb";
import { __setMongoClientForTests } from "../lib/mongodb.ts";
import { GET as listSessions, POST as createSession } from "../app/api/sessions/route.ts";
import { GET as listActions } from "../app/api/actions/route.ts";
import { PATCH as updateAction } from "../app/api/actions/[id]/route.ts";

process.env.ACCESS_GATE_DISABLED = "true";
if (process.env.NODE_ENV === "production") {
  process.env.NODE_ENV = "test";
}

const secretUri = "mongodb+srv://coach:super-secret-password@cluster.example.net/coaching";

const createFakeMongo = ({ failActions = false, failActionNumber = 0, beforeActionInsert } = {}) => {
  let actionInsertions = 0;
  const buckets = new Map();
  const make = (name) => {
    const docs = [];
    const matches = (doc, query) => {
      if (!query) return true;
      if (query.ownerId && doc.ownerId !== query.ownerId) return false;
      if (typeof query.pendingAttempt === "string" && doc.pendingAttempt !== query.pendingAttempt) return false;
      if (query.pendingAttempt?.$exists === false && doc.pendingAttempt !== undefined) return false;
      if (query.sessionId && doc.sessionId !== query.sessionId) return false;
      if (query._id?.$in && !query._id.$in.some((id) => String(id) === String(doc._id))) return false;
      if (query._id && !query._id.$in && String(doc._id) !== String(query._id)) return false;
      return true;
    };
    return {
      async insertOne(doc) {
        if (name === "actions") {
          const seq = ++actionInsertions;
          await beforeActionInsert?.(seq);
          if (seq === failActionNumber || failActions) throw new Error(`connect ECONNREFUSED ${secretUri}`);
        }
        const _id = doc._id ?? new ObjectId();
        if (docs.some((row) => String(row._id) === String(_id))) throw Object.assign(new Error("duplicate"), {code:11000});
        docs.push({ ...doc, _id });
        return { insertedId: _id };
      },
      find(query) {
        let rows = docs.filter((doc) => matches(doc, query));
        const chain = {
          sort(spec) {
            const key = Object.keys(spec)[0];
            const dir = spec[key];
            rows = rows.slice().sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * dir);
            return chain;
          },
          limit(count) {
            rows = rows.slice(0, count);
            return chain;
          },
          async toArray() {
            return rows.map((row) => ({ ...row }));
          }
        };
        return chain;
      },
      async findOne(query) {
        const found = docs.find((doc) => matches(doc, query));
        return found ? { ...found } : null;
      },
      async updateMany(query, update) {
        const rows = docs.filter((doc) => matches(doc, query));
        for (const row of rows) for (const key of Object.keys(update.$unset ?? {})) delete row[key];
        return { matchedCount: rows.length };
      },
      async updateOne(query, update, options) {
        const doc = docs.find((item) => matches(item, query));
        if (!doc && options?.upsert) {
          docs.push({ ...query, ...update.$setOnInsert, ...update.$set });
          return { upsertedId: query._id };
        }
        if (!doc) return { matchedCount: 0 };
        Object.assign(doc, update.$set ?? {});
        return { matchedCount: 1 };
      },
      async findOneAndUpdate(query, update) {
        const doc = docs.find((item) => matches(item, query));
        if (!doc) return null;
        Object.assign(doc, update.$set ?? {});
        return { ...doc };
      },
      async deleteMany(query) {
        const matchesNow = docs.filter((doc) => matches(doc, query));
        for (const doc of matchesNow) docs.splice(docs.indexOf(doc), 1);
        return { deletedCount: matchesNow.length };
      },
      async deleteOne(query) {
        const index = docs.findIndex((doc) => matches(doc, query));
        if (index < 0) return { deletedCount: 0 };
        docs.splice(index, 1);
        return { deletedCount: 1 };
      }
    };
  };
  return {
    db() {
      return {
        collection(name) {
          if (!buckets.has(name)) buckets.set(name, make(name));
          return buckets.get(name);
        }
      };
    }
  };
};

const request = (url, { method = "GET", ip = "203.0.113.10", json } = {}) =>
  new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": ip
    },
    body: json === undefined ? undefined : JSON.stringify(json)
  });

const sampleMessages = [
  { role: "assistant", content: "Welcome. What outcome would make this coaching session most valuable for you today?" },
  { role: "user", content: "I want to lead the Monday meeting with a clearer ask." }
];

const saveBody = (extra = {}) => ({
  messages: sampleMessages,
  context: "leadership",
  style: "text",
  coachGender: "male",
  planConfirmed: true,
  plan: [
    { id: "a1", activity: "Send the agenda the day before", dueDate: "2026-12-16", time: null, durationMinutes: null },
    { id: "a2", activity: "Draft the opening line", dueDate: "2026-12-18", time: null, durationMinutes: null }
  ],
  ...extra
});

test("saving a session stores its agreed actions for that coachee only", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    const created = await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    assert.equal(created.status, 200);
    const saved = await created.json();

    const listed = await listActions(request("http://localhost/api/actions"));
    assert.equal(listed.status, 200);
    const body = await listed.json();
    assert.equal(body.actions.length, 2);
    assert.equal(body.actions[0].ownerId, undefined);
    assert.equal(body.actions[0].sessionId, saved.id);
    assert.equal(body.actions[0].status, "open");
    assert.equal(body.actions[0].completedAt, null);
    const titles = body.actions.map((action) => action.title).sort();
    assert.deepEqual(titles, ["Draft the opening line", "Send the agenda the day before"]);

    const stranger = await listActions(request("http://localhost/api/actions", { ip: "203.0.113.99" }));
    const strangerBody = await stranger.json();
    assert.equal(strangerBody.actions.length, 0);

    const unconfirmed = await createSession(
      request("http://localhost/api/sessions", {
        method: "POST",
        json: saveBody({ planConfirmed: false, actionHubItems: ["Book the Monday 1:1"], actionDueDates: { "Book the Monday 1:1": "2026-12-20" } })
      })
    );
    assert.equal(unconfirmed.status, 200);
    const afterHub = await listActions(request("http://localhost/api/actions"));
    const hubBody = await afterHub.json();
    assert.equal(hubBody.actions.some((action) => action.title === "Book the Monday 1:1" && action.dueAt === "2026-12-20"), true);
  } finally {
    __setMongoClientForTests(null);
  }
});

test("an action can be marked done and reopened by its owner", async () => {
  __setMongoClientForTests(createFakeMongo());
  try {
    await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    const listed = await listActions(request("http://localhost/api/actions"));
    const { actions } = await listed.json();
    const target = actions.find((action) => action.title === "Send the agenda the day before");

    const bad = await updateAction(request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { status: "completed" } }), {
      params: { id: target.id }
    });
    assert.equal(bad.status, 400);

    const invalid = await updateAction(request("http://localhost/api/actions/not-an-id", { method: "PATCH", json: { status: "done" } }), {
      params: { id: "not-an-id" }
    });
    assert.equal(invalid.status, 400);

    const stranger = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", ip: "203.0.113.99", json: { status: "done" } }),
      { params: { id: target.id } }
    );
    assert.equal(stranger.status, 404);

    const done = await updateAction(request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { status: "done" } }), {
      params: { id: target.id }
    });
    assert.equal(done.status, 200);
    const doneBody = await done.json();
    assert.equal(doneBody.action.status, "done");
    assert.equal(typeof doneBody.action.completedAt, "string");
    assert.equal(doneBody.action.ownerId, undefined);

    const reopened = await updateAction(
      request(`http://localhost/api/actions/${target.id}`, { method: "PATCH", json: { status: "open" } }),
      { params: { id: target.id } }
    );
    assert.equal(reopened.status, 200);
    const openBody = await reopened.json();
    assert.equal(openBody.action.status, "open");
    assert.equal(openBody.action.completedAt, null);
  } finally {
    __setMongoClientForTests(null);
  }
});

test("action storage failures are logged without the connection string and do not pretend the session was saved", async () => {
  process.env.MONGO_DB_CONNECTION_STRING = secretUri;
  const logs = [];
  const original = console.error;
  console.error = (...args) => {
    logs.push(args.map((part) => String(part)).join(" "));
  };
  __setMongoClientForTests(createFakeMongo({ failActions: true }));
  try {
    const created = await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    assert.equal(created.status, 503);
    const body = await created.json();
    assert.equal(body.error, "Action storage is temporarily unavailable.");
    assert.equal(body.id, undefined);
    assert.equal(JSON.stringify(body).includes("super-secret-password"), false);

    const listed = await listActions(request("http://localhost/api/actions"));
    assert.equal(listed.status, 200);
    const listBody = await listed.json();
    assert.equal(listBody.actions.length, 0);

    const logged = logs.join("\n");
    assert.match(logged, /\[actions\] save failed:/);
    assert.equal(logged.includes("super-secret-password"), false);
    assert.equal(logged.includes("cluster.example.net"), false);
    assert.match(logged, /mongodb:\/\/\[redacted\]/);
  } finally {
    console.error = original;
    delete process.env.MONGO_DB_CONNECTION_STRING;
    __setMongoClientForTests(null);
  }
});

test("a lost database connection is a 503 for the actions list and update, with the secret redacted", async () => {
  process.env.MONGO_DB_CONNECTION_STRING = secretUri;
  const logs = [];
  const original = console.error;
  console.error = (...args) => {
    logs.push(args.map((part) => String(part)).join(" "));
  };
  __setMongoClientForTests(null, new Error(`connect ECONNREFUSED ${secretUri}`));
  try {
    const listed = await listActions(request("http://localhost/api/actions"));
    assert.equal(listed.status, 503);
    const listBody = await listed.json();
    assert.equal(listBody.error, "Action storage is temporarily unavailable.");
    assert.equal(listBody.actions, undefined);

    const updated = await updateAction(
      request("http://localhost/api/actions/507f1f77bcf86cd799439011", { method: "PATCH", json: { status: "done" } }),
      { params: { id: "507f1f77bcf86cd799439011" } }
    );
    assert.equal(updated.status, 503);
    const updateBody = await updated.json();
    assert.equal(updateBody.action, undefined);
    assert.equal(JSON.stringify(updateBody).includes("super-secret-password"), false);

    const logged = logs.join("\n");
    assert.match(logged, /\[actions\] list failed:/);
    assert.match(logged, /\[actions\] update failed:/);
    assert.equal(logged.includes("super-secret-password"), false);
    assert.match(logged, /mongodb:\/\/\[redacted\]/);
  } finally {
    console.error = original;
    delete process.env.MONGO_DB_CONNECTION_STRING;
    __setMongoClientForTests(null);
  }
});

test("a failed action save rolls the session back", async () => {
  __setMongoClientForTests(createFakeMongo({ failActions: true }));
  try {
    const created = await createSession(request("http://localhost/api/sessions", { method: "POST", json: saveBody() }));
    assert.equal(created.status, 503);
    const listed = await listSessions(request("http://localhost/api/sessions"));
    assert.equal(listed.status, 200);
    const body = await listed.json();
    assert.equal(body.sessions.length, 0);
  } finally {
    __setMongoClientForTests(null);
  }
});

test("voice transfer accepts user intent, keeps the three January dates, and excludes hypothetical requests", () => {
  const voice = "For the first one, January the 10th, the second one is January the 20th, and then the last step is January the 30th. Could you put this into the Action Hub?";
  assert.equal(requestsActionTransfer(voice), true);
  const coach = "Could you commit to a date for the outline, a date for the trusted colleague run-through, and a date for your first recording? Then we can finalise the plan.";
  assert.deepEqual(dateRequestActions(coach), ["Outline", "Trusted colleague run-through", "First recording"]);
  assert.equal(requestsActionTransfer("How can I transfer these goals to the Action Hub?"), false);
  assert.deepEqual(transferDueDates(voice, 3, "2026-12-16"),
    ["2027-01-10", "2027-01-20", "2027-01-30"]);
});

test("transfer returns saved rows before ending, and ending or retrying never duplicates them", async () => {
  __setMongoClientForTests(createFakeMongo());
  const clientSessionId = new ObjectId().toString();
  const endpoint = "http://localhost/api/sessions";
  const save = async (extra) => createSession(request(endpoint, {
    method: "POST", json: saveBody({ clientSessionId, ...extra })
  }));
  try {
    const transferred = await save({ transferActionsOnly: true });
    assert.equal(transferred.status, 200);
    const sent = await transferred.json();
    assert.equal(sent.actions.length, 2);
    assert.equal(sent.actions[0].sessionId, clientSessionId);
    assert.equal(sent.actions[0].dueAt, "2026-12-16");
    assert.equal((await (await listSessions(request(endpoint))).json()).sessions.length, 0);
    assert.equal((await save({ transferActionsOnly: true })).status, 200);
    assert.equal((await save({})).status, 200);
    assert.equal((await save({})).status, 200);
    const actions = (await (await listActions(request("http://localhost/api/actions"))).json()).actions;
    assert.equal(actions.length, 2);
    assert.equal(actions[0].id, sent.actions[0].id);
    const other = (await (await listActions(request("http://localhost/api/actions", { ip: "203.0.113.99" }))).json()).actions;
    assert.equal(other.length, 0);
    assert.equal((await (await listSessions(request(endpoint))).json()).sessions.length, 1);
  } finally {
    __setMongoClientForTests(null);
  }
});

test("failure inserting the second action removes the first newly inserted action", async () => {
  __setMongoClientForTests(createFakeMongo({ failActionNumber: 2 }));
  try {
    const failed = await createSession(request("http://localhost/api/sessions", { method: "POST",json: saveBody() }));
    assert.equal(failed.status, 503);
    assert.equal((await (await listActions(request("http://localhost/api/actions"))).json()).actions.length, 0);
  } finally { __setMongoClientForTests(null); }
});

test("an old local completion does not override a newer Action Hub reopen", () => {
  const reminders = [{ action: "Prepare one outline", completedAt: "2026-12-14T14:00:00Z" }];
  const opened = [{ id: "a1", title: "Prepare one outline", status: "open", dueAt: null,
    createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-15T14:00:00Z" }];
  assert.deepEqual(reminderCompletionsToApply(reminders, opened), []);
});

test("overlapping successful transfer adopts a shared row before the first writer fails", async () => {
  let firstPaused;
  let releaseFirst;
  const waiting = new Promise((resolve) => { firstPaused = resolve; });
  const release = new Promise((resolve) => { releaseFirst = resolve; });
  __setMongoClientForTests(createFakeMongo({
    failActionNumber: 2, beforeActionInsert: async (seq) => {
      if (seq === 2) { firstPaused(); await release; }
    }
  }));
  const id = new ObjectId().toString();
  const url = "http://localhost/api/sessions";
  const save = () => createSession(request(url, { method: "POST",
    json: saveBody({ clientSessionId: id, transferActionsOnly: true }) }));
  try {
    const first = save();
    await waiting;
    const second = await save();
    assert.equal(second.status, 200);
    const authoritative = (await second.json()).actions;
    releaseFirst();
    assert.equal((await first).status, 503);
    const actions = (await (await listActions(request("http://localhost/api/actions"))).json()).actions;
    assert.equal(actions.length, 2);
    assert.deepEqual(new Set(actions.map(({id}) => id)), new Set(authoritative.map(({id}) => id)));
  } finally { releaseFirst(); __setMongoClientForTests(null); }
});

test("concurrent successful transfers racing the same insert return the same action IDs", async () => {
  let paused;
  let releaseFirst;
  const waiting = new Promise((resolve) => { paused = resolve; });
  const release = new Promise((resolve) => { releaseFirst = resolve; });
  __setMongoClientForTests(createFakeMongo({
    beforeActionInsert: async (seq) => {
      if (seq === 1) { paused(); await release; }
    }
  }));
  const clientSessionId = new ObjectId().toString();
  const save = () => createSession(request("http://localhost/api/sessions", {
    method: "POST", json: saveBody({clientSessionId, transferActionsOnly: true})
  }));
  try {
    const first = save();
    await waiting;
    const second = await save();
    assert.equal(second.status, 200);
    const expected = (await second.json()).actions.map(({id}) => id);
    releaseFirst();
    const original = await first;
    assert.equal(original.status, 200);
    assert.deepEqual((await original.json()).actions.map(({id}) => id), expected);
    const listed = (await (await listActions(request("http://localhost/api/actions"))).json()).actions;
    assert.equal(listed.length, 2);
  } finally { releaseFirst(); __setMongoClientForTests(null); }
});

test("ordinary spoken agreement saves numbered actions on ending without a transfer command", async () => {
  const planMessage = "Action one: Review the inventory checklist, owned by you, with a deadline of the end of next month, and the success signal is fewer gaps. Action two: Pilot the team rota in one department, owned by you, with a deadline of two months from now, and the success signal is handovers recorded.";
  const confirmation = "Does this work for you?";
  const assent = "Yeah, I’m fine with it.";
  assert.equal(isVoicePlanConfirmationQuestion(confirmation), true);
  assert.equal(acceptsPlan(assent), true);
  for (const disallowed of ["Yeah, I'm not fine with it.", "I'm fine with it if the team agrees.", "I guess I'm fine with it, but not yet.", "No, I am fine with the first one only."]) {
    assert.equal(acceptsPlan(disallowed), false);
  }
  assert.equal(acceptsPlan("Uh, yes, please."), true);
  const plan = numberedVoicePlan(planMessage, "2026-12-16");
  assert.deepEqual(plan.map(({activity,dueDate}) => [activity,dueDate]), [
    ["Review the inventory checklist","2027-01-31"],
    ["Pilot the team rota in one department","2027-02-16"],
  ]);
  const messages = [
    { role:"user", content:"I need a practical plan." },
    { role:"assistant", content:planMessage },
    { role:"assistant", content:confirmation },
    { role:"user", content:assent },
    { role:"assistant", content:"Would you like to end the coaching session now?" },
    { role:"user", content:"Uh, yes, please." },
  ];
  __setMongoClientForTests(createFakeMongo());
  try {
    const saved = await createSession(request("http://localhost/api/sessions", {
      method:"POST", json:saveBody({style:"voice", messages, planConfirmed:acceptsPlan(assent),plan})
    }));
    assert.equal(saved.status, 200);
    const response = await listActions(request("http://localhost/api/actions"));
    const {actions} = await response.json();
    assert.deepEqual(actions.map(({title,dueAt}) => [title,dueAt]), plan.map(({activity,dueDate}) => [activity,dueDate]));
  } finally { __setMongoClientForTests(null); }
});

test("natural ordinal voice plan survives contextual yes and close with chained due dates", async () => {
  const planText = "Here is a simple plan. First, you will draft a five-minute sketch of the inventory report by next Friday. Second, you will share the sketch with three trusted colleagues by the following Tuesday to see if it is useful. Does this work for you?";
  const accepted = [{role:"assistant",content:planText}, {role:"user",content:"Yes, it does."}];
  const closing = "Yes, please. Just make sure I can see it in the Action Hubs, please.";
  const messages = [...accepted, {role:"assistant",content:"Would you like to end the coaching session now?"}, {role:"user",content:closing}];
  assert.equal(isVoiceEndApproval(closing),true);
  assert.equal(isVoiceEndApproval("Yes, please, if those deadlines work."),false);
  assert.equal(isVoiceEndApproval("Yes, please, don't end yet."),false);
  const day = "2026-12-16";
  const plan = acceptedVoicePlan(accepted,day,true);
  assert.deepEqual(plan.map(({activity,dueDate}) => [activity,dueDate]), [
    ["draft a five-minute sketch of the inventory report","2026-12-25"],
    ["share the sketch with three trusted colleagues","2026-12-29"],
  ]);
  assert.deepEqual(acceptedVoicePlan(messages,day),plan);
  assert.equal(acceptedVoicePlan(messages,day,true).length,0);
  for (const content of ["Yes it does, if the team agrees.", "No, it doesn't.", "Maybe, I could check."]) {
    assert.deepEqual(acceptedVoicePlan([{role:"assistant",content:planText},{role:"user",content}],day), []);
  }
  assert.equal(acceptedVoicePlan([{role:"assistant",content:"First you will review it. Second you will tell me more."},{role:"user",content:"Yes, it does."}],day).length,0);
  const unresolved = numberedVoicePlan("Here is a plan. First, you will draft the sketch whenever you can. Second, you will share it by the following Tuesday. Does this work for you?",day);
  assert.deepEqual(unresolved.map(({dueDate}) => dueDate),[null,null]);
  const metadata = numberedVoicePlan("Action one, Outline the schedule owned by you with a deadline of the end of next month and the success signal is a clear draft. Action two Pilot the rota owned by you with a deadline of two months from now and the success signal is two handovers.",day);
  assert.deepEqual(metadata.map(({activity,dueDate}) => [activity,dueDate]),[
    ["Outline the schedule","2027-01-31"],["Pilot the rota","2027-02-16"]
  ]);
  __setMongoClientForTests(createFakeMongo());
  try {
    const saved = await createSession(request("http://localhost/api/sessions",{
      method:"POST",json:saveBody({style:"voice",messages,planConfirmed:true,plan})
    }));
    assert.equal(saved.status,200);
    const {actions} = await (await listActions(request("http://localhost/api/actions"))).json();
    assert.deepEqual(actions.map(({title,dueAt}) => [title,dueAt]), plan.map(({activity,dueDate}) => [activity,dueDate]));
  } finally { __setMongoClientForTests(null); }
});

// Run with: npm run test:boundary
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  actionsClaimedDone,
  agreedActionsFromSession,
  buildActionCheckIn,
  formatPreviousActionsVariable,
  formatPriorActionsForCoach,
  PREVIOUS_ACTIONS_NONE,
  parseActionStatusPatch,
  reminderCompletionsToApply,
  reminderMatchesAction,
  sessionActionProgress
} from "../lib/action-record.ts";

const TODAY = "2026-12-14";

test("agreed actions come from a confirmed plan or the action hub, not an unconfirmed draft", () => {
  const draft = agreedActionsFromSession({
    planConfirmed: false,
    plan: [{ activity: "Send the agenda the day before", dueDate: "2026-12-16" }]
  });
  assert.deepEqual(draft, []);

  const confirmed = agreedActionsFromSession({
    planConfirmed: true,
    plan: [
      { activity: "Send the agenda the day before", dueDate: "2026-12-16" },
      { activity: "Send the agenda the day before", dueDate: "2026-12-16" },
      { activity: "Call the Samaritans on 116 123", dueDate: "2026-12-16" },
      { activity: "Draft the opening line", dueDate: "not-a-date" }
    ]
  });
  assert.equal(confirmed.length, 2);
  assert.equal(confirmed[0].title, "Send the agenda the day before");
  assert.equal(confirmed[0].dueAt, "2026-12-16");
  assert.equal(confirmed[1].dueAt, null);

  const hub = agreedActionsFromSession({
    actionHubItems: ["Book the Monday 1:1"],
    actionDueDates: { "book the monday 1:1": "2026-12-15" }
  });
  assert.deepEqual(hub, [{ title: "Book the Monday 1:1", dueAt: "2026-12-15" }]);
});

test("a new text session opens by checking on open and recently finished actions", () => {
  assert.equal(buildActionCheckIn([], TODAY), null);

  const overdue = buildActionCheckIn(
    [{ title: "Send the agenda the day before", status: "open", dueAt: "2026-12-01", completedAt: null }],
    TODAY
  );
  assert.match(overdue, /Welcome back/);
  assert.match(overdue, /Send the agenda the day before/);
  assert.match(overdue, /overdue/);
  assert.match(overdue, /How did it go/);

  const mixed = buildActionCheckIn(
    [
      { title: "Draft the opening line", status: "done", dueAt: "2026-12-10", completedAt: "2026-12-11T09:00:00.000Z" },
      { title: "Book the Monday 1:1", status: "open", dueAt: "2026-12-20", completedAt: null }
    ],
    TODAY
  );
  assert.match(mixed, /finished/);
  assert.match(mixed, /Draft the opening line/);
  assert.match(mixed, /Book the Monday 1:1/);

  const ancient = buildActionCheckIn(
    [{ title: "Draft the opening line", status: "done", dueAt: "2026-01-02", completedAt: "2026-01-02T09:00:00.000Z" }],
    TODAY
  );
  assert.equal(ancient, null);

  const note = formatPriorActionsForCoach(
    [{ title: "Send the agenda the day before", status: "open", dueAt: "2026-12-01", completedAt: null }],
    TODAY
  );
  assert.match(note, /Overdue: Send the agenda the day before/);
  assert.match(note, /Never say you updated or saved their record/);
});

test("completion claims name the action and ignore a bare denial", () => {
  const open = [
    { id: "a1", title: "Send the agenda the day before", status: "open" },
    { id: "a2", title: "Book the Monday 1:1", status: "open" }
  ];
  assert.deepEqual(actionsClaimedDone("I finished sending the agenda the day before", open), [
    { id: "a1", title: "Send the agenda the day before" }
  ]);
  assert.deepEqual(actionsClaimedDone("I finished booking the Monday 1:1", open), [
    { id: "a2", title: "Book the Monday 1:1" }
  ]);
  assert.deepEqual(actionsClaimedDone("I haven't done the agenda yet", open), []);
  assert.deepEqual(actionsClaimedDone("I did it", open), []);
  assert.deepEqual(actionsClaimedDone("I did it", [open[0]]), [{ id: "a1", title: "Send the agenda the day before" }]);
  assert.deepEqual(actionsClaimedDone("I did it", [{ ...open[0], status: "done" }]), []);
});

test("a done local reminder migrates only when the title and due date match an open action", () => {
  const actions = [
    { id: "a1", title: "Send the agenda the day before", status: "open", dueAt: "2026-12-01" },
    { id: "a2", title: "Draft the opening line", status: "done", dueAt: "2026-12-10" }
  ];
  assert.equal(
    reminderMatchesAction(
      { action: "Send the agenda the day before", dueAt: "2026-12-01T09:00:00.000Z" },
      actions[0]
    ),
    true
  );
  assert.equal(
    reminderMatchesAction(
      { action: "Send the agenda the day before", dueAt: "2026-12-20T09:00:00.000Z" },
      actions[0]
    ),
    false
  );
  const applied = reminderCompletionsToApply(
    [
      { action: "Send the agenda the day before", dueAt: "2026-12-01T09:00:00.000Z", completedAt: "2026-12-02T09:00:00.000Z" },
      { action: "Draft the opening line", dueAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-11T09:00:00.000Z" },
      { action: "Something else entirely", dueAt: "2026-12-01T09:00:00.000Z", completedAt: "2026-12-02T09:00:00.000Z" }
    ],
    actions
  );
  assert.deepEqual(applied, [{ actionId: "a1", completedAt: "2026-12-02T09:00:00.000Z" }]);
});

test("the voice variable lists up to five open or overdue actions and is none otherwise", () => {
  assert.equal(formatPreviousActionsVariable([], TODAY), PREVIOUS_ACTIONS_NONE);
  assert.equal(
    formatPreviousActionsVariable(
      [{ title: "Draft the opening line", status: "done", dueAt: "2026-12-10", completedAt: "2026-12-11T09:00:00.000Z" }],
      TODAY
    ),
    PREVIOUS_ACTIONS_NONE
  );

  const summary = formatPreviousActionsVariable(
    [
      { title: "Send the agenda the day before", status: "open", dueAt: "2026-12-01" },
      { title: "Book the Monday 1:1", status: "open", dueAt: "2026-12-20" },
      { title: "Draft the opening line", status: "done", dueAt: "2026-12-10", completedAt: "2026-12-11T09:00:00.000Z" },
      ...["one", "two", "three", "four"].map((name) => ({
        title: `Extra action ${name}`,
        status: "open",
        dueAt: null
      }))
    ],
    TODAY
  );
  const parts = summary.split("; ");
  assert.equal(parts.length, 5);
  assert.match(parts[0], /^Overdue: Send the agenda the day before, due /);
  assert.match(parts[1], /^Open: Book the Monday 1:1, due /);
  assert.equal(summary.includes("Draft the opening line"), false);
  assert.equal(summary.includes("Extra action four"), false);
});

test("progress counts are per session and status updates only accept open or done", () => {
  const progress = sessionActionProgress(
    [
      { sessionId: "s1", status: "done" },
      { sessionId: "s1", status: "open" },
      { sessionId: "s1", status: "done" },
      { sessionId: "s2", status: "open" }
    ],
    "s1"
  );
  assert.deepEqual(progress, { done: 2, total: 3 });
  assert.equal(sessionActionProgress([], "s1"), null);

  const bad = parseActionStatusPatch({ status: "completed" });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
  const good = parseActionStatusPatch({ status: "done" });
  assert.equal(good.ok, true);
  if (good.ok) assert.equal(good.status, "done");
});

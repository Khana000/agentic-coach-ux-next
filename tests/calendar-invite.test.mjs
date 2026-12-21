// Calendar invites: ICS shape is also covered in action-plan.test.mjs. This file checks the
// raw MIME, the Resend payload, start-time validation, allow-lists and per-recipient limits.
// Nothing is sent: these tests never call Resend.
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { buildPlanIcs } from "../lib/action-plan.ts";
import { buildCalendarInviteDelivery, parseMailbox, validateInviteWindow } from "../lib/server/calendar-invite-message.ts";
import { prepareCalendarInvite } from "../lib/server/prepare-calendar-invite.ts";
import { prepareActionPlanEmail } from "../lib/server/prepare-action-plan-email.ts";
import { beginDelivery, completeDelivery, failDelivery, __resetDeliveryIdempotencyForTests } from "../lib/server/delivery-idempotency.ts";

process.env.NODE_ENV = "test";
process.env.RESEND_API_KEY = "re_test_not_a_real_key";
process.env.CALENDAR_FROM_EMAIL = "Agentic Coach <coach@agenticcoach.org>";
process.env.ACTION_PLAN_FROM_EMAIL = "Agentic Coach <coach@agenticcoach.org>";

const FUTURE = "2099-06-01T10:00:00.000Z";
const FUTURE_END = "2099-06-01T10:30:00.000Z";

const clearLists = () => {
  delete process.env.DELIVERY_ALLOWED_RECIPIENTS;
  delete process.env.DELIVERY_ALLOWED_RECIPIENT_DOMAINS;
  delete process.env.CALENDAR_ALLOWED_RECIPIENT_DOMAINS;
  delete process.env.DELIVERY_RATE_LIMIT_PER_RECIPIENT;
  delete process.env.DELIVERY_RATE_LIMIT_PER_RECIPIENT_WINDOW_MINUTES;
};

beforeEach(() => {
  clearLists();
  process.env.RESEND_API_KEY = "re_test_not_a_real_key";
  process.env.CALENDAR_FROM_EMAIL = "Agentic Coach <coach@agenticcoach.org>";
  process.env.ACTION_PLAN_FROM_EMAIL = "Agentic Coach <coach@agenticcoach.org>";
});

afterEach(() => {
  clearLists();
});

const inviteBody = (overrides = {}) => ({
  toEmail: "coachee@example.com",
  coacheeName: "Doe, Jane",
  actionText: "Send the update",
  startAt: FUTURE,
  endAt: FUTURE_END,
  ...overrides
});

const postJson = (body) =>
  new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });

describe("invite window", { concurrency: false }, () => {
  const now = new Date("2026-12-09T10:00:00Z");

  test("rejects a missing or blank start instead of defaulting to now", () => {
    for (const startAt of [undefined, "", "   "]) {
      const result = validateInviteWindow({ startAt, now });
      assert.equal(result.ok, false);
      assert.equal(result.status, 400);
      assert.equal(result.code, "missing_start");
      assert.match(result.error, /start time is required/i);
    }
  });

  test("rejects an unparseable start, a past start, and an end that is not after the start", () => {
    assert.equal(validateInviteWindow({ startAt: "tomorrow", now }).code, "invalid_start");
    const past = validateInviteWindow({ startAt: "2020-01-01T10:00:00.000Z", now });
    assert.equal(past.code, "start_in_past");
    assert.equal(past.status, 400);
    assert.equal(validateInviteWindow({ startAt: FUTURE, endAt: "2099-06-01T09:00:00.000Z", now }).code, "invalid_end");
    const ok = validateInviteWindow({ startAt: FUTURE, now });
    assert.equal(ok.ok, true);
    assert.equal(ok.end.getTime() - ok.start.getTime(), 30 * 60 * 1000);
  });
});

describe("iMIP message", { concurrency: false }, () => {
  test("raw MIME has an inline method=REQUEST part and a typed attachment", () => {
    const ics = buildPlanIcs(
      [{ id: "a1", activity: "Send the update", dueDate: "2099-06-01", time: "11:00", durationMinutes: 30 }],
      {
        now: new Date("2026-12-09T10:00:00Z"),
        method: "REQUEST",
        attendeeEmail: "coachee@example.com",
        attendeeName: "Doe, Jane",
        organizerEmail: "coach@agenticcoach.org",
        organizerName: "Agentic Coach",
        sequence: 0
      }
    );
    const delivery = buildCalendarInviteDelivery({
      from: "Agentic Coach <coach@agenticcoach.org>",
      toEmail: "coachee@example.com",
      toName: "Doe, Jane",
      actionText: "Send the update",
      ics
    });
    const altEnd = delivery.mime.indexOf("--ac-alt-7f3a--");
    const alternative = delivery.mime.slice(0, altEnd);
    const filePart = delivery.mime.slice(altEnd);
    assert.ok(altEnd > 0, "alternative part is closed");
    assert.match(alternative, /Content-Type: multipart\/alternative/);
    assert.match(alternative, /Content-Type: text\/plain; charset=UTF-8/);
    assert.match(alternative, /Content-Type: text\/calendar; charset="UTF-8"; method=REQUEST/);
    assert.match(alternative, /Content-Disposition: inline; filename="invite\.ics"/);
    assert.match(alternative, /METHOD:REQUEST/);
    assert.match(alternative, /ORGANIZER;CN=Agentic Coach:mailto:coach@agenticcoach.org/);
    assert.match(alternative, /SEQUENCE:0/);
    assert.match(alternative, /CN="Doe, Jane"/);
    assert.match(alternative, /TRIGGER:-PT30M/);
    assert.doesNotMatch(alternative, /Content-Disposition: attachment/);
    assert.match(filePart, /Content-Disposition: attachment; filename="agentic-coach-action\.ics"/);
    assert.match(filePart, /text\/calendar; charset="UTF-8"; method=REQUEST/);

    assert.equal(delivery.payload.attachments.length, 2);
    assert.equal(delivery.payload.attachments[0].content_id, "agentic-coach-invite");
    assert.equal(delivery.payload.attachments[0].content_type, 'text/calendar; charset="UTF-8"; method=REQUEST');
    assert.equal(delivery.payload.attachments[1].content_id, undefined);
    assert.equal(delivery.payload.attachments[1].content_type, delivery.payload.attachments[0].content_type);
    const decoded = Buffer.from(delivery.payload.attachments[1].content, "base64").toString("utf8");
    assert.match(decoded, /ORGANIZER;CN=Agentic Coach:mailto:coach@agenticcoach.org/);
    assert.match(decoded, /BEGIN:VALARM/);
    assert.equal(parseMailbox("Agentic Coach <coach@agenticcoach.org>").email, "coach@agenticcoach.org");
    assert.equal(parseMailbox("coach@agenticcoach.org").name, "Agentic Coach");
    assert.equal(parseMailbox("not an email"), null);
  });
});

describe("calendar invite preparation", { concurrency: false }, () => {
  test("returns 400 for a missing, invalid or past start", async () => {
    for (const startAt of [undefined, "tomorrow", "2020-01-02T09:00:00.000Z"]) {
      const result = await prepareCalendarInvite(postJson(inviteBody({ startAt })));
      assert.equal(result.ok, false);
      assert.equal(result.status, 400);
    }
    const missing = await prepareCalendarInvite(postJson(inviteBody({ startAt: undefined })));
    assert.equal(missing.body.code, "missing_start");
    assert.match(missing.body.error, /start time is required/i);
    const past = await prepareCalendarInvite(postJson(inviteBody({ startAt: "2020-01-02T09:00:00.000Z" })));
    assert.equal(past.body.code, "start_in_past");

    delete process.env.RESEND_API_KEY;
    const stillMissing = await prepareCalendarInvite(postJson(inviteBody({ startAt: undefined })));
    assert.equal(stillMissing.status, 400);
    assert.equal(stillMissing.body.code, "missing_start");
  });

  test("builds a method=REQUEST invite with the sender as organizer", async () => {
    const result = await prepareCalendarInvite(postJson(inviteBody()));
    assert.equal(result.ok, true);
    const payload = result.payload;
    assert.equal(payload.from, "Agentic Coach <coach@agenticcoach.org>");
    assert.deepEqual(payload.to, ["coachee@example.com"]);
    assert.equal(payload.attachments[0].content_type.includes("method=REQUEST"), true);
    assert.equal(payload.attachments[0].content_id, "agentic-coach-invite");
    assert.equal(payload.attachments[1].content_type.includes("method=REQUEST"), true);
    assert.equal("content_id" in payload.attachments[1], false);
    const ics = Buffer.from(payload.attachments[0].content, "base64").toString("utf8");
    assert.match(ics, /METHOD:REQUEST/);
    assert.match(ics, /ORGANIZER;CN=Agentic Coach:mailto:coach@agenticcoach.org/);
    assert.match(ics, /SEQUENCE:0/);
    assert.match(ics, /CN="Doe, Jane"/);
    assert.match(ics, /DTSTART;TZID=Europe\/London:20990601T110000/);
    assert.match(ics, /TRIGGER:-PT30M/);
    assert.doesNotMatch(ics, /CN=Doe\\,/);
  });

  test("enforces an address allow-list only when it is set", async () => {
    const open = await prepareCalendarInvite(postJson(inviteBody({ toEmail: "anyone@gmail.com", coacheeName: "Any" })));
    assert.equal(open.ok, true);

    process.env.DELIVERY_ALLOWED_RECIPIENTS = "only@example.com";
    const blocked = await prepareCalendarInvite(postJson(inviteBody()));
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, "recipient_not_allowed");
    const allowed = await prepareCalendarInvite(postJson(inviteBody({ toEmail: "only@example.com", coacheeName: "Only" })));
    assert.equal(allowed.ok, true);
  });

  test("enforces a domain allow-list, including the older env name", async () => {
    process.env.DELIVERY_ALLOWED_RECIPIENT_DOMAINS = "agenticcoach.org";
    const blocked = await prepareCalendarInvite(postJson(inviteBody({ toEmail: "coachee@gmail.com" })));
    assert.equal(blocked.status, 403);

    delete process.env.DELIVERY_ALLOWED_RECIPIENT_DOMAINS;
    process.env.CALENDAR_ALLOWED_RECIPIENT_DOMAINS = "example.com";
    const allowed = await prepareCalendarInvite(postJson(inviteBody({ toEmail: "person@team.example.com", coacheeName: "Pat" })));
    assert.equal(allowed.ok, true);
  });

  test("rate-limits repeated sends to the same recipient", async () => {
    process.env.DELIVERY_RATE_LIMIT_PER_RECIPIENT = "2";
    process.env.DELIVERY_RATE_LIMIT_PER_RECIPIENT_WINDOW_MINUTES = "60";
    const email = "rate-limit-target@example.com";
    const body = inviteBody({ toEmail: email, coacheeName: "Rate" });
    const first = await prepareCalendarInvite(postJson(body));
    const second = await prepareCalendarInvite(postJson(body));
    const third = await prepareCalendarInvite(postJson(body));
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(third.status, 429);
    assert.equal(third.body.code, "recipient_rate_limited");
    assert.ok(third.headers["Retry-After"]);
  });
});

describe("action-plan email preparation", { concurrency: false }, () => {
  test("uses the same allow-list and does not attach a calendar", async () => {
    process.env.DELIVERY_ALLOWED_RECIPIENTS = "plan@example.com";
    const blocked = await prepareActionPlanEmail(
      postJson({ toEmail: "other@example.com", summary: "A plan", actions: ["Send the update"] })
    );
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, "recipient_not_allowed");

    const allowed = await prepareActionPlanEmail(
      postJson({ toEmail: "plan@example.com", coacheeName: "Pat", summary: "A plan", actions: ["Send the update"] })
    );
    assert.equal(allowed.ok, true);
    assert.equal(allowed.payload.attachments, undefined);
    assert.match(allowed.payload.text, /Send the update/);
    assert.equal(allowed.payload.from, "Agentic Coach <coach@agenticcoach.org>");
  });
});

describe("delivery idempotency", { concurrency: false }, () => {
  test("blocks a duplicate while pending and after success", () => {
    __resetDeliveryIdempotencyForTests();
    assert.equal(beginDelivery("owner:calendar:key").ok, true);
    const pendingDuplicate = beginDelivery("owner:calendar:key");
    assert.equal(pendingDuplicate.ok, false);
    assert.equal(pendingDuplicate.state, "pending");
    completeDelivery("owner:calendar:key");
    const sentDuplicate = beginDelivery("owner:calendar:key");
    assert.equal(sentDuplicate.ok, false);
    assert.equal(sentDuplicate.state, "sent");
  });

  test("a failed delivery can be retried and identities do not collide", () => {
    __resetDeliveryIdempotencyForTests();
    assert.equal(beginDelivery("owner-a:email:key").ok, true);
    assert.equal(beginDelivery("owner-b:email:key").ok, true);
    failDelivery("owner-a:email:key");
    assert.equal(beginDelivery("owner-a:email:key").ok, true);
    const ownerBDuplicate = beginDelivery("owner-b:email:key");
    assert.equal(ownerBDuplicate.ok, false);
  });

  test("expired keys can be delivered again", () => {
    __resetDeliveryIdempotencyForTests();
    assert.equal(beginDelivery("owner:calendar:old", 1000, 100).ok, true);
    completeDelivery("owner:calendar:old", 1000, 100);
    assert.equal(beginDelivery("owner:calendar:old", 1050, 100).ok, false);
    assert.equal(beginDelivery("owner:calendar:old", 1101, 100).ok, true);
  });
});

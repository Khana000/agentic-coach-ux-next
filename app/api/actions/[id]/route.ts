import { measureOperation } from "../../../../lib/server/operations";
import { NextResponse } from "next/server";
import { ACTION_STORAGE_ERROR, parseActionStatusPatch } from "../../../../lib/action-record";
import { DELIVERY_LIMITS, requireAccess } from "../../../../lib/server/access";
import { validClock } from "../../../../lib/action-record";
import { londonStart, isIsoDate, isValidRecipientEmail } from "../../../../lib/action-plan";
import { recipientAllowListBlock } from "../../../../lib/server/delivery-guard";
import { scheduleAction, setActionStatus } from "../../../../lib/server/action-storage";
import { errorPayload, readJsonBody, successOf } from "../../../../lib/server/request-validation";
import { logActionStorageError } from "../../../../lib/server/session-storage";

import { deliverReminders } from "../../../../lib/server/reminder-job";

export const dynamic = "force-dynamic";

const storageFailure = (error: unknown) => {
  logActionStorageError("update", error);
  return NextResponse.json({ error: ACTION_STORAGE_ERROR }, { status: 503 });
};

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const access = requireAccess(request);
  if (!access.ok) {
    return access.response;
  }

  const parsed = await readJsonBody(request);
  const parsedError = errorPayload(parsed);
  if (parsedError) {
    return NextResponse.json({ error: parsedError.error }, { status: parsedError.status });
  }

  const body = successOf(parsed).value as Record<string, unknown>;
  if (body && Object.hasOwn(body, "dueAt")) {
    const { dueAt, dueTime = null, reminderEmail = null } = body;
    if (
      (dueAt !== null && !isIsoDate(dueAt)) ||
      (dueTime !== null && (!dueAt || !validClock(dueTime) || !londonStart(String(dueAt), dueTime))) ||
      (reminderEmail !== null &&
        (!dueAt ||
          typeof reminderEmail !== "string" ||
          !isValidRecipientEmail(reminderEmail) ||
          recipientAllowListBlock(reminderEmail)))
    ) {
      return NextResponse.json({ error: "Check date, time and permitted email address." }, { status: 400 });
    }
    try {
      const action = await scheduleAction(access.sid, params.id, {
        dueAt: dueAt as string | null,
        dueTime: dueTime as string | null,
        reminderEmail: reminderEmail as string | null,
      });
      return action
        ? NextResponse.json({ action })
        : NextResponse.json({ error: "Action not found." }, { status: 404 });
    } catch (error) {
      return storageFailure(error);
    }
  }
  const statusResult = parseActionStatusPatch(successOf(parsed).value);
  const statusError = errorPayload(statusResult);
  if (statusError) {
    return NextResponse.json({ error: statusError.error }, { status: statusError.status });
  }
  const status = successOf(statusResult).status;

  try {
    const updated = await setActionStatus(access.sid, params.id, status);
    const updatedError = errorPayload(updated);
    if (updatedError) {
      return NextResponse.json({ error: updatedError.error }, { status: updatedError.status });
    }
    return NextResponse.json({ action: successOf(updated).action });
  } catch (error) {
    return storageFailure(error);
  }
}


export async function POST(request: Request, { params }: { params: { id: string } }) {
  return measureOperation("calendar", request, () => sendActionInvite(request, params));
}

async function sendActionInvite(request: Request, params: { id: string }) {
  const access = requireAccess(request, DELIVERY_LIMITS());
  if (!access.ok) return access.response;
  const parsed = await readJsonBody(request);
  const parseError = errorPayload(parsed);
  if (parseError) return NextResponse.json({ error: parseError.error }, { status: parseError.status });
  const body = successOf(parsed).value as Record<string, unknown>;
  const expected = typeof body?.updatedAt === "string" ? new Date(body.updatedAt) : new Date(NaN);
  if (!Number.isFinite(expected.getTime())) return NextResponse.json({ error: "Reload the saved schedule." }, { status: 400 });
  try {
    const result = await deliverReminders(new Date(), fetch, { id: params.id, ownerId: access.sid, expected });
    if (result.stale) return NextResponse.json({ error: "The saved schedule changed. Reload before sending." }, { status: 409 });
    if (result.retryAfterSeconds) return NextResponse.json({ error: "Too many invites to this address. Try again later." }, {
      status: 429, headers: { "Retry-After": String(result.retryAfterSeconds) }
    });
    if (result.failed) return NextResponse.json({ error: "Calendar invite delivery failed." }, { status: 502 });
    if (result.sent || result.alreadySent) return NextResponse.json({ ok: true, alreadySent: !!result.alreadySent });
    return NextResponse.json({ error: "No eligible future schedule found. Save a date and approved email first." }, { status: 404 });
  } catch (error) {
    logActionStorageError("update", error);
    return NextResponse.json({ error: "Calendar invites are unavailable." }, { status: 503 });
  }
}

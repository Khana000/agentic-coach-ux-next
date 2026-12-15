import { NextResponse } from "next/server";
import { ACTION_STORAGE_ERROR, parseActionStatusPatch } from "../../../../lib/action-record";
import { requireAccess } from "../../../../lib/server/access";
import { validClock } from "../../../../lib/action-record";
import { londonStart, isIsoDate, isValidRecipientEmail } from "../../../../lib/action-plan";
import { recipientAllowListBlock } from "../../../../lib/server/delivery-guard";
import { scheduleAction, setActionStatus } from "../../../../lib/server/action-storage";
import { errorPayload, readJsonBody, successOf } from "../../../../lib/server/request-validation";
import { logActionStorageError } from "../../../../lib/server/session-storage";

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

import { NextResponse } from "next/server";
import { ACTION_STORAGE_ERROR, parseActionStatusPatch } from "../../../../lib/action-record";
import { requireAccess } from "../../../../lib/server/access";
import { setActionStatus } from "../../../../lib/server/action-storage";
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

  const statusResult = parseActionStatusPatch(successOf(parsed).value);
  const statusError = errorPayload(statusResult);
  if (statusError) {
    return NextResponse.json({ error: statusError.error }, { status: statusError.status });
  }
  const status = successOf(statusResult).status;

  try {
    const updated = await setActionStatus(access.identity, params.id, status);
    const updatedError = errorPayload(updated);
    if (updatedError) {
      return NextResponse.json({ error: updatedError.error }, { status: updatedError.status });
    }
    return NextResponse.json({ action: successOf(updated).action });
  } catch (error) {
    return storageFailure(error);
  }
}

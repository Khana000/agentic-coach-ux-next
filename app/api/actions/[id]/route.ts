import { NextResponse } from "next/server";
import { ACTION_STORAGE_ERROR, parseActionPatch } from "../../../../lib/action-record";
import { requireAccess } from "../../../../lib/server/access";
import { patchAction } from "../../../../lib/server/action-storage";
import { errorPayload, readJsonBody, successOf } from "../../../../lib/server/request-validation";
import { logActionStorageError } from "../../../../lib/server/session-storage";

export const dynamic = "force-dynamic";

const storageFailure = (error: unknown) => {
  logActionStorageError("update", error);
  return NextResponse.json({ error: ACTION_STORAGE_ERROR }, { status: 503 });
};

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await requireAccess(request);
  if (!access.ok) {
    return access.response;
  }

  const parsed = await readJsonBody(request);
  const parsedError = errorPayload(parsed);
  if (parsedError) {
    return NextResponse.json({ error: parsedError.error }, { status: parsedError.status });
  }

  const patchResult = parseActionPatch(successOf(parsed).value);
  const patchError = errorPayload(patchResult);
  if (patchError) {
    return NextResponse.json({ error: patchError.error }, { status: patchError.status });
  }
  const patch = successOf(patchResult).patch;

  try {
    const updated = await patchAction(access.identity, id, patch);
    const updatedError = errorPayload(updated);
    if (updatedError) {
      return NextResponse.json({ error: updatedError.error }, { status: updatedError.status });
    }
    return NextResponse.json({ action: successOf(updated).action });
  } catch (error) {
    return storageFailure(error);
  }
}

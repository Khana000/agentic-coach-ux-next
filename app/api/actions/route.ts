import { NextResponse } from "next/server";
import { ACTION_STORAGE_ERROR } from "../../../lib/action-record";
import { requireAccess } from "../../../lib/server/access";
import { listOwnerActions } from "../../../lib/server/action-storage";
import { logActionStorageError } from "../../../lib/server/session-storage";

export const dynamic = "force-dynamic";

const storageFailure = (error: unknown) => {
  logActionStorageError("list", error);
  return NextResponse.json({ error: ACTION_STORAGE_ERROR }, { status: 503 });
};

export async function GET(request: Request) {
  const access = await requireAccess(request);
  if (!access.ok) {
    return access.response;
  }

  try {
    const { searchParams } = new URL(request.url);
    const limitParam = Number(searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.floor(limitParam), 1), 100) : 50;
    const actions = await listOwnerActions(access.identity, limit);
    return NextResponse.json({ actions });
  } catch (error) {
    return storageFailure(error);
  }
}

import { NextResponse } from "next/server";
import type { AppRole } from "./identity";
import { requireRole } from "./access";

export const ROLE_HOME: Record<AppRole, string> = {
  USER: "/coach",
  ADMIN: "/admin",
  OPERATIONS: "/operations"
};

export const roleForArea = (pathname: string): AppRole | null => {
  if (pathname === "/coach" || pathname.startsWith("/coach/")) return "USER";
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return "ADMIN";
  if (pathname === "/operations" || pathname.startsWith("/operations/")) return "OPERATIONS";
  return null;
};

export const requireAreaRole = (request: Request, role: AppRole) => requireRole(request, [role]);

export const forbiddenAreaResponse = () =>
  NextResponse.json({ error: "You do not have permission to access this area.", code: "forbidden" }, { status: 403 });

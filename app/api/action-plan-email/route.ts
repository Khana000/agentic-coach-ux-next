import { NextResponse } from "next/server";
import { DELIVERY_LIMITS, requireAccess } from "../../../lib/server/access";
import { prepareActionPlanEmail } from "../../../lib/server/prepare-action-plan-email";

export async function POST(request: Request) {
  const access = requireAccess(request, DELIVERY_LIMITS());
  if (!access.ok) {
    return access.response;
  }

  const prepared = await prepareActionPlanEmail(request);
  if (!prepared.ok) {
    return NextResponse.json(prepared.body, { status: prepared.status, headers: prepared.headers });
  }

  const emailResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(prepared.payload)
  });

  if (!emailResponse.ok) {
    const errorText = await emailResponse.text();
    console.error(`[action-plan-email] Resend responded ${emailResponse.status}: ${errorText.slice(0, 500)}`);
    return NextResponse.json({ error: "Action plan email failed.", code: "delivery_failed" }, { status: 502 });
  }

  return NextResponse.json({ ok: true });
}

import { NextResponse } from "next/server";
import { DELIVERY_LIMITS, enforceDistributedLimit, requireAccess } from "../../../lib/server/access";
import { beginDelivery, completeDelivery, failDelivery } from "../../../lib/server/delivery-idempotency";
import { prepareCalendarInvite } from "../../../lib/server/prepare-calendar-invite";

export async function POST(request: Request) {
  const access = requireAccess(request);
  if (access.ok) { const limited = await enforceDistributedLimit(request, access, DELIVERY_LIMITS()); if (limited) return limited; }
  if (!access.ok) {
    return access.response;
  }

  const prepared = await prepareCalendarInvite(request);
  if (!prepared.ok) {
    return NextResponse.json(prepared.body, { status: prepared.status, headers: prepared.headers });
  }

  const deliveryKey = request.headers.get("idempotency-key")?.trim();
  if (deliveryKey) {
    const started = beginDelivery(`${access.identity.tenantId}:${access.identity.userId}:calendar:${deliveryKey}`);
    if (!started.ok) {
      return NextResponse.json({ ok: true, duplicate: true });
    }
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
    console.error(`[calendar-invite] Resend responded ${emailResponse.status}: ${errorText.slice(0, 500)}`);
    if (deliveryKey) failDelivery(`${access.identity.tenantId}:${access.identity.userId}:calendar:${deliveryKey}`);
    return NextResponse.json({ error: "Calendar invite email failed.", code: "delivery_failed" }, { status: 502 });
  }

  if (deliveryKey) completeDelivery(`${access.identity.tenantId}:${access.identity.userId}:calendar:${deliveryKey}`);
  return NextResponse.json({ ok: true });
}

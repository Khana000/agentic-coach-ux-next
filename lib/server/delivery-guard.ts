import { isRecipientAddressAllowed, isRecipientAllowed } from "../action-plan.ts";
import { rateLimit } from "./rate-limit.ts";

/**
 * Safeguards for action-plan emails and calendar invites.
 *
 * - DELIVERY_ALLOWED_RECIPIENTS: optional comma-separated addresses. Enforced only when set.
 * - DELIVERY_ALLOWED_RECIPIENT_DOMAINS: optional comma-separated domains. Enforced only when set.
 *   CALENDAR_ALLOWED_RECIPIENT_DOMAINS is still read when the newer name is unset.
 * - DELIVERY_RATE_LIMIT_PER_RECIPIENT / DELIVERY_RATE_LIMIT_PER_RECIPIENT_WINDOW_MINUTES:
 *   how many messages one address can receive in the window (default 20 per 60 minutes).
 *   In-memory per server instance, same brake as the other limits.
 */

export type DeliveryBlock = {
  status: 403 | 429;
  error: string;
  code: "recipient_not_allowed" | "recipient_rate_limited";
  retryAfterSeconds?: number;
};

const firstSet = (...values: Array<string | undefined>) =>
  values.find((value) => value != null && value.trim() !== "");

const positiveInt = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
};

export const domainAllowList = () =>
  firstSet(process.env.DELIVERY_ALLOWED_RECIPIENT_DOMAINS, process.env.CALENDAR_ALLOWED_RECIPIENT_DOMAINS);

/** Reject when an allow-list is configured and this address is not on it. Unset lists allow the address. */
export const recipientAllowListBlock = (email: string): DeliveryBlock | null => {
  const addressList = process.env.DELIVERY_ALLOWED_RECIPIENTS;
  const domains = domainAllowList();
  if (!isRecipientAddressAllowed(email, addressList) || !isRecipientAllowed(email, domains)) {
    return {
      status: 403,
      error: "That address isn't approved for delivery.",
      code: "recipient_not_allowed"
    };
  }
  return null;
};

/** Count one send to this address. Call only after the request is otherwise valid, and before calling Resend. */
export const recipientRateLimitBlock = (email: string): DeliveryBlock | null => {
  const limit = positiveInt("DELIVERY_RATE_LIMIT_PER_RECIPIENT", 20);
  const windowMinutes = positiveInt("DELIVERY_RATE_LIMIT_PER_RECIPIENT_WINDOW_MINUTES", 60);
  const result = rateLimit(`delivery:recipient:${email.trim().toLowerCase()}`, limit, windowMinutes * 60_000);
  if (!result.ok) {
    return {
      status: 429,
      error: "Too many messages to this address. Please wait and try again.",
      code: "recipient_rate_limited",
      retryAfterSeconds: result.retryAfterSeconds
    };
  }
  return null;
};

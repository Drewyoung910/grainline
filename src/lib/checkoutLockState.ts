import { isDefinitiveStripeRefundRejection } from "./stripeRefundProviderErrors.ts";
import { clientSecretMatchesSession } from "./checkoutSessionHandle.ts";

export const CHECKOUT_LOCK_TTL_SECONDS = 32 * 60;

export type CheckoutLock = {
  state: "preparing" | "ready";
  payloadHash: string;
  ownerToken?: string;
  createdAt: number;
  sessionId?: string;
  clientSecret?: string | null;
};

// Redis can return a decoded value or JSON text. A cache miss alone does
// not rule out a reservation. Never include the raw value in a parse error.
export function readCheckoutLock(raw: unknown): CheckoutLock | null {
  if (raw === null) return null;
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error("Unreadable checkout lock");
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const lock = value as CheckoutLock;
    if (typeof lock.payloadHash === "string" && /^[A-Za-z0-9_-]{32}$/.test(lock.payloadHash) &&
        Number.isSafeInteger(lock.createdAt) && lock.createdAt > 0) {
      if (lock.state === "preparing" && !lock.sessionId && !lock.clientSecret) return lock;
      if (lock.state === "ready" && typeof lock.sessionId === "string" &&
          clientSecretMatchesSession(lock.sessionId, lock.clientSecret)) return lock;
    }
  }
  throw new Error("Invalid checkout lock");
}

export const MARK_CHECKOUT_LOCK_READY_SCRIPT = `
local raw = redis.call("GET", KEYS[1])
if not raw then
  return 0
end

local ok, current = pcall(cjson.decode, raw)
if not ok then
  return 0
end

if current["state"] ~= "preparing"
   or current["payloadHash"] ~= ARGV[1]
   or current["ownerToken"] ~= ARGV[2] then
  return 0
end

redis.call("SET", KEYS[1], ARGV[3], "EX", ARGV[4])
return 1
`;

export const RELEASE_CHECKOUT_LOCK_SCRIPT = `
local raw = redis.call("GET", KEYS[1])
if not raw then
  return 0
end

local ok, current = pcall(cjson.decode, raw)
if not ok then
  return 0
end

if current["sessionId"] == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end

return 0
`;

export const RELEASE_PREPARING_CHECKOUT_LOCK_SCRIPT = `
local raw = redis.call("GET", KEYS[1])
if not raw then
  return 0
end

local ok, current = pcall(cjson.decode, raw)
if not ok then
  return 0
end

if current["state"] == "preparing" and current["ownerToken"] == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end

return 0
`;

export function checkoutLockCanMarkReady(
  lock: CheckoutLock | null,
  payloadHash: string,
  ownerToken: string,
) {
  return lock?.state === "preparing"
    && lock.payloadHash === payloadHash
    && lock.ownerToken === ownerToken;
}

export function checkoutLockCanRelease(lock: CheckoutLock | null, expectedSessionId: string) {
  return lock?.sessionId === expectedSessionId;
}

export function checkoutLockCanReleasePreparing(lock: CheckoutLock | null, ownerToken: string) {
  return lock?.state === "preparing" && lock.ownerToken === ownerToken;
}

export function checkoutSessionCreateIdempotencyKey(ownerToken: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerToken)) {
    throw new Error("Checkout session idempotency owner token is invalid");
  }
  return `grainline-checkout-session-v1:${ownerToken}`;
}

// Stripe rejected the request (400 or 404, without asking for a retry), so it
// created no session. Anything else, including a 429, may follow an earlier SDK
// attempt that did create one, so it keeps the hold. Same rule as refunds.
export function stripeRefusedCheckoutSessionCreate(error: unknown) {
  return isDefinitiveStripeRefundRejection(error);
}

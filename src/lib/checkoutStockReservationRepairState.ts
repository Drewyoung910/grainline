import { isCheckoutSessionId } from "./checkoutSessionHandle.ts";

export type CheckoutStockReservationRepairAction =
  | "restore"
  | "expire_and_restore"
  | "skip_paid_or_complete"
  | "skip_unrecognized";

type SessionState = {
  status?: string | null;
  payment_status?: string | null;
};

export function checkoutStockReservationRepairAction(
  session: SessionState,
): CheckoutStockReservationRepairAction {
  if (session.payment_status === "paid" || session.status === "complete")
    return "skip_paid_or_complete";
  if (session.payment_status !== "unpaid") return "skip_unrecognized";
  if (session.status === "expired") return "restore";
  if (session.status === "open") return "expire_and_restore";
  return "skip_unrecognized";
}

// A resolved provider call alone is insufficient evidence to return stock.
// Let each caller's normal expiry failure path retain the reservation.
export function requireUnpaidExpiry(
  expectedId: string,
  reply: (SessionState & { id: string }) | null | undefined,
) {
  if (!isCheckoutSessionId(expectedId) || reply?.id !== expectedId ||
      checkoutStockReservationRepairAction(reply) !== "restore") {
    throw new Error("Checkout session expiry is unresolved");
  }
}

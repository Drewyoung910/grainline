import type Stripe from "stripe";

type Session = Stripe.Checkout.Session;

// Both checkout routes bind the reservation before handing off to the buyer.
// Validate the echo on both reads and expiry replies. Never take an action
// based on an unrelated Session or an unknown payment state.
export function matchesPaymentSession(
  session: Session | null | undefined,
  sessionId: string,
): session is Session {
  return !!session && session.id === sessionId && session.mode === "payment"
    && typeof session.livemode === "boolean"
    && (!sessionId.startsWith("cs_live_") || session.livemode)
    && (!sessionId.startsWith("cs_test_") || !session.livemode);
}

export function matchesReservedSession(
  session: Session | null | undefined,
  sessionId: string,
  reservationId: string,
): session is Session {
  return matchesPaymentSession(session, sessionId)
    && typeof reservationId === "string" && reservationId.length > 0
    && session.metadata?.checkoutReservationId === reservationId;
}

export function checkoutStockReservationRepairAction(session: {
  status?: string | null;
  payment_status?: string | null;
}) {
  if (session.payment_status === "paid") return "paid";
  if (session.payment_status !== "unpaid") return "skip_unrecognized";
  if (session.status === "complete") return "completed_unpaid";
  if (session.status === "expired") return "restore";
  if (session.status === "open") return "expire_and_restore";
  return "skip_unrecognized";
}

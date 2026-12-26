import type { OrderPaymentPresentationState } from "./orderPaymentPresentation.ts";
import { orderReceiptConfirmationTransition, type OrderReceiptConfirmationInput } from "./orderReceiptConfirmationState.ts";

export function canOfferBuyerReceiptConfirmation(input: OrderReceiptConfirmationInput & {
  caseStatus: string | null | undefined;
  paymentState: OrderPaymentPresentationState;
}): boolean {
  // This is a presentation gate. The locked database transition remains the
  // authority for dispute and stock-restoration evidence that this page does
  // not project.
  if (input.caseStatus != null && input.caseStatus !== "RESOLVED" && input.caseStatus !== "CLOSED") return false;
  if (input.paymentState !== "PAID" && input.paymentState !== "PARTIALLY_REFUNDED") {
    return false;
  }
  return orderReceiptConfirmationTransition(input) !== null;
}

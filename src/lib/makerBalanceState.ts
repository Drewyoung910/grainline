// What a maker owes Grainline, and why. Positive entries add to the debt and
// negative ones pay it down. The balance is always the sum of the entries.
export type MakerBalanceEntry = Readonly<{
  id: string;
  kind: string;
  amountCents: number;
  orderId: string | null;
  note: string | null;
  createdAt: Date;
}>;

export type MakerBalance = Readonly<{
  owedCents: number;
  currency: string;
  entries: readonly MakerBalanceEntry[];
  next: MakerBalanceCursor | null;
}>;

export type StaffMakerBalance = Readonly<{
  sellerProfileId: string;
  displayName: string;
  owedCents: number;
  currency: string;
  // Start of the current unpaid stretch.
  owedSince: Date;
  lastPaidAt: Date | null;
}>;

export type MakerBalanceCursor = Readonly<{ at: Date; id: string }>;

const LABELS: Record<string, string> = {
  REFUND_CARD_FEE: "Card fee Stripe kept on a refunded order",
  FEE_UNPAID: "Stripe’s card and tax costs from an order",
  DISPUTE_CARD_FEE: "Card fee Stripe kept on a disputed order",
  DISPUTE_FEE: "Stripe’s chargeback fee",
  SHORTFALL: "Costs above your share of the order",
  COLLECTION: "Paid from a sale",
  COLLECTION_UNDONE: "That sale was refunded, so its payment here was undone",
  DISPUTE_WON: "Chargeback decided in your favor",
  PAYMENT: "Your card payment",
  CANCELED: "Canceled by Grainline",
};

// A kind the database learns first must not take the page down.
export function makerBalanceLabel(entry: Pick<MakerBalanceEntry, "kind" | "amountCents">) {
  return Object.hasOwn(LABELS, entry.kind) ? LABELS[entry.kind] : entry.amountCents < 0 ? "Credit" : "Adjustment";
}

const CURSOR_ID = /^[A-Za-z0-9._:-]{1,191}$/;

export function makerBalanceCursorParam(cursor: MakerBalanceCursor) {
  return `${cursor.at.getTime()}~${cursor.id}`;
}

export function parseMakerBalanceCursor(value: string | string[] | undefined): MakerBalanceCursor | null {
  if (typeof value !== "string") return null;
  const split = value.indexOf("~");
  const time = value.slice(0, split);
  const id = value.slice(split + 1);
  if (split < 1 || !/^\d{1,13}$/.test(time) || !CURSOR_ID.test(id)) return null;
  const at = new Date(Number(time));
  return Number.isFinite(at.getTime()) ? { at, id } : null;
}

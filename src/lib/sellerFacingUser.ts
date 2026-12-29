export function sellerFacingUserLabel(
  user: { name?: string | null; deletedAt?: Date | string | null } | null | undefined,
  fallback: string,
) {
  if (!user || user.deletedAt) return fallback;
  return user.name ?? fallback;
}

export function sellerFacingOrderBuyerLabel(
  order: {
    buyerName?: string | null;
    buyerDataPurgedAt?: Date | string | null;
    buyerDeletedAt?: Date | string | null;
    buyer?: { deletedAt?: Date | string | null } | null;
  },
  fallback: string,
  missingName?: string,
) {
  if (
    order.buyerDataPurgedAt
    || order.buyerDeletedAt
    || order.buyer?.deletedAt
  ) {
    return fallback;
  }
  if (missingName !== undefined && !order.buyerName?.trim()) return missingName;
  return order.buyerName ?? fallback;
}

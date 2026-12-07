// The estimated delivery date is set once, at checkout. It stays as history,
// but once a later date has been reached (the order shipped after it, or
// today is past it) it is no longer a forecast and must not read as one.
// Compared by UTC calendar day: an estimate of today has not passed.
export function deliveryEstimatePassed(
  estimate: string | Date | null | undefined,
  reference: string | Date | null | undefined,
): boolean {
  if (!estimate || !reference) return false;
  const estimateDay = new Date(estimate);
  const referenceDay = new Date(reference);
  if (Number.isNaN(estimateDay.getTime()) || Number.isNaN(referenceDay.getTime())) return false;
  return estimateDay.toISOString().slice(0, 10) < referenceDay.toISOString().slice(0, 10);
}

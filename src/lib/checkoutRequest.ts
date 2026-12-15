// Keep lifetime cancellation separate from a stalled request. Callers ignore
// a closed screen, but must recover a timed-out write as an unknown outcome.
export function checkoutSignal(kind: "standard" | "payment", lifetime?: AbortSignal) {
  if (lifetime?.aborted || (lifetime && !AbortSignal.any)) return lifetime;
  const deadline = AbortSignal.timeout?.(kind === "payment" ? 75_000 : 45_000);
  return lifetime && deadline ? AbortSignal.any([lifetime, deadline]) : deadline ?? lifetime;
}

import { HTTP_STATUS } from "./httpStatus.ts";
import { privateJson } from "./privateResponse.ts";

// The server still authorizes every operation using Clerk. The header can
// only refuse stale work. Never put the viewer in a URL or provider payload.
const VIEWER_HEADER = "X-Checkout-Viewer";

export function checkoutViewerHeaders(viewerId: string | null) {
  return { [VIEWER_HEADER]: viewerId ?? "" };
}

export function checkoutAccountConflict(req: Request, userId: string) {
  const expected = req.headers.get(VIEWER_HEADER);
  // Older tabs and existing status probes do not send this precondition.
  if (expected === null || expected === userId) return null;
  return privateJson(
    { code: "ACCOUNT_CHANGED", error: "Your account changed. Reload this page before continuing." },
    { status: HTTP_STATUS.CONFLICT },
  );
}

// Keep lifetime cancellation separate from a stalled request. Callers ignore
// a closed screen, but must recover a timed-out write as an unknown outcome.
export function checkoutSignal(kind: "standard" | "payment", lifetime?: AbortSignal) {
  if (lifetime?.aborted || (lifetime && !AbortSignal.any)) return lifetime;
  const deadline = AbortSignal.timeout?.(kind === "payment" ? 75_000 : 45_000);
  return lifetime && deadline ? AbortSignal.any([lifetime, deadline]) : deadline ?? lifetime;
}

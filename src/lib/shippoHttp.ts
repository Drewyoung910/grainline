// Checkout can use an outage price for a timeout or unavailable carrier.
// Receiving invalid evidence or a rejected request is a different outcome.
export class InvalidShippoResponse extends Error {}

// Used by checkout, label purchase/download and the protected recovery tools.
// A successful status alone cannot prove what the carrier did. Read to EOF
// within one deadline and never retry a transaction here.
export async function shippoJson<T = unknown>(
  url: string,
  init: RequestInit,
  { timeoutMs, maxBytes = 2 * 1024 * 1024 }: { timeoutMs: number; maxBytes?: number },
  request: typeof fetch = fetch,
): Promise<T> {
  const target = new URL(url);
  if (target.origin !== "https://api.goshippo.com" || target.username || target.password || target.hash) {
    throw new Error("Unexpected Shippo endpoint");
  }
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
  const response = await request(url, { ...init, signal, cache: "no-store", redirect: "error" });
  const reader = response.body?.getReader();
  if (response.status !== 200 && !(init.method === "POST" && response.status === 201)) {
    void reader?.cancel().catch(() => {});
    const transient = response.status === 408 || response.status === 429 || response.status >= 500;
    const Failure = transient ? Error : InvalidShippoResponse;
    throw new Failure(`Shippo request failed with HTTP ${response.status}`);
  }
  if (!reader) throw new InvalidShippoResponse("Missing Shippo response");
  // Also cancel a body supplied by a wrapper that no longer observes the
  // fetch signal. Never wait on a stalled transport to acknowledge cancel.
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
      throw new InvalidShippoResponse("Shippo response exceeded its size bound");
    }
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let received = 0;
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) throw new InvalidShippoResponse("Shippo response exceeded its size bound");
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as T;
  } catch (error) {
    cancel();
    signal.throwIfAborted();
    if (error instanceof InvalidShippoResponse) throw error;
    // Parsing and stream errors may include addresses or private label URLs.
    throw new InvalidShippoResponse("Invalid Shippo JSON response");
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

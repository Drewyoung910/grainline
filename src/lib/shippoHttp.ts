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
  if (!reader) throw new Error("Missing Shippo response");
  // Also cancel a body supplied by a wrapper that no longer observes the
  // fetch signal. Never wait on a stalled transport to acknowledge cancel.
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (response.status !== 200 && !(init.method === "POST" && response.status === 201)) {
      throw new Error(`Shippo request failed with HTTP ${response.status}`);
    }
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
      throw new Error("Shippo response exceeded its size bound");
    }
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let received = 0;
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) throw new Error("Shippo response exceeded its size bound");
      text += decoder.decode(value, { stream: true });
    }
    try {
      return JSON.parse(text + decoder.decode()) as T;
    } catch {
      // JSON.parse errors may quote addresses or private label URLs.
      throw new Error("Invalid Shippo JSON response");
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

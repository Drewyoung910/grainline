"use client";

import { useSellerOrderActions } from "@/components/SellerOrderActions";
import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { TRACKING_NUMBER_RE, TRACKING_FORMAT_HINT } from "@/lib/carrierTracking";
import { readApiErrorMessage } from "@/lib/apiError";

// Match the package writer's comparison. Hyphens can distinguish numbers.
function trackingKey(number: string) {
  return number.replaceAll(" ", "").toUpperCase();
}

// Posts with fetch so a refusal (an open case or dispute, a bad tracking
// number) shows here on the order page instead of a raw JSON page.
export default function FulfillmentActionForm({
  orderId,
  action,
  packageId,
  usedTracking = [],
  replacement = false,
}: {
  orderId: string;
  packageId?: string;
  usedTracking?: readonly string[];
  replacement?: boolean;
  action: "shipped" | "ready_for_pickup";
}) {
  const actions = useSellerOrderActions();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  // Show validation beside the fields rather than in the
  // browser's own "select an item in the list" bubble, which flickers over
  // the menu it points at.
  const [missing, setMissing] = useState<"carrier" | "number" | "format" | "duplicate" | null>(null);
  const carrierRef = useRef<HTMLSelectElement>(null);
  const numberRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<"saved" | "unknown" | "conflict" | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (actions.busy) return;
    const form = new FormData(event.currentTarget);
    setError(null);
    const trackingNumber = String(form.get("trackingNumber") ?? "").trim();
    if (action === "shipped") {
      const gap = !form.get("trackingCarrier") ? "carrier"
        : !trackingNumber ? "number"
        : !TRACKING_NUMBER_RE.test(trackingNumber) ? "format"
        : usedTracking.some(value => trackingKey(value) === trackingKey(trackingNumber)) ? "duplicate" : null;
      setMissing(gap);
      if (gap) {
        (gap === "carrier" ? carrierRef : numberRef).current?.focus();
        return;
      }
    }
    if (!actions.begin()) return;
    setPending(true);
    const requestedAction = replacement ? "replace_tracking" : action;
    try {
      const res = await fetch(`/api/orders/${orderId}/fulfillment`, {
        method: "POST",
        signal: AbortSignal.timeout?.(45_000),
        headers: { "Content-Type": "application/json", "X-Grainline-Receipt": "1" },
        redirect: "manual",
        body: JSON.stringify({
          action: requestedAction,
          packageId,
          trackingCarrier: form.get("trackingCarrier") ?? undefined,
          trackingNumber: trackingNumber || undefined,
        }),
      });
      if (res.status >= 400 && res.status < 500 && res.status !== 408) {
        setError(await readApiErrorMessage(res, "This order could not be updated."));
        if (res.status === 409) {
          setResult("conflict");
          return;
        }
        actions.release();
        setPending(false);
        return;
      }
      const receipt = res.status === 200 ? await res.json() : null;
      if (receipt?.ok !== true || receipt.orderId !== orderId ||
          receipt.action !== requestedAction || receipt.packageId !== (packageId ?? null)) {
        setResult("unknown");
        return;
      }
      setResult("saved");
    } catch {
      setResult("unknown");
      return;
    }
    router.refresh();
  }

  if (result) {
    return (
      <div className="space-y-2 text-sm" role="status">
        <p>{result === "saved" ? "Update saved. Refreshing the order…"
          : result === "conflict" ? error
          : "We couldn’t confirm the update. Check the order before trying again."}</p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.location.reload()}>
          Check order status
        </button>
      </div>
    );
  }

  const numberInvalid = missing !== null && missing !== "carrier";
  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-2">
      {action === "shipped" ? (
        <div className="flex flex-wrap gap-2">
          <select
            ref={carrierRef}
            name="trackingCarrier"
            aria-label="Carrier"
            disabled={actions.busy}
            aria-required="true"
            aria-invalid={missing === "carrier" || undefined}
            aria-describedby={missing === "carrier" ? errorId : undefined}
            onChange={() => setMissing((current) => (current === "carrier" ? null : current))}
            className={`rounded-md border bg-white px-3 py-2 text-sm ${missing === "carrier" ? "border-red-600!" : "border-neutral-200"}`}
            defaultValue=""
          >
            <option value="" disabled>Carrier</option>
            <option value="UPS">UPS</option>
            <option value="USPS">USPS</option>
            <option value="FedEx">FedEx</option>
            <option value="DHL">DHL</option>
            <option value="Other">Other</option>
          </select>
          <input
            ref={numberRef}
            name="trackingNumber"
            placeholder="Tracking number"
            aria-label="Tracking number"
            disabled={actions.busy}
            aria-required="true"
            aria-invalid={numberInvalid || undefined}
            aria-describedby={numberInvalid ? errorId : undefined}
            onChange={() => setMissing((current) => (current === "carrier" ? current : null))}
            className={`rounded-md border bg-white px-3 py-2 text-sm ${numberInvalid ? "border-red-600!" : "border-neutral-200"}`}
          />
          <button type="submit" className="btn btn-secondary btn-sm" disabled={actions.busy}>
            {pending ? "Saving…" : replacement ? "Save replacement tracking" : packageId ? "Save package tracking" : "Mark shipped"}
          </button>
        </div>
      ) : (
        <button type="submit" className="btn btn-secondary btn-sm" disabled={actions.busy}>
          {pending ? "Saving…" : "Mark ready for pickup"}
        </button>
      )}
      {missing && (
        <p id={errorId} role="alert" className="text-sm text-red-700">
          {missing === "carrier" ? "Choose the carrier."
            : missing === "duplicate" ? "This tracking number is already on the order. Enter a different number for this package."
            : missing === "format" ? TRACKING_FORMAT_HINT : "Enter the tracking number."}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">{error}</p>
      )}
    </form>
  );
}

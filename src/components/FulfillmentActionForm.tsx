"use client";

import { useSellerOrderActions } from "@/components/SellerOrderActions";
import { useId, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { readApiErrorMessage } from "@/lib/apiError";

// Keep drafts editable before hydration. Outside a dialog the form's
// native submit cannot navigate with named fields in the URL.
const subscribe = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

// Posts with fetch so a refusal (an open case or dispute, a bad tracking
// number) shows here on the order page instead of a raw JSON page.
export default function FulfillmentActionForm({
  orderId,
  action,
}: {
  orderId: string;
  action: "shipped" | "ready_for_pickup";
}) {
  const router = useRouter();
  const ready = useSyncExternalStore(subscribe, clientReady, serverReady);
  const actions = useSellerOrderActions();
  const [result, setResult] = useState<"saved" | "unknown" | "conflict" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What the seller left out. Shown beside the fields rather than in the
  // browser's own "select an item in the list" bubble, which flickers over
  // the menu it points at.
  const [missing, setMissing] = useState<"carrier" | "number" | null>(null);
  const carrierRef = useRef<HTMLSelectElement>(null);
  const numberRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState<{ orderId: string; carrier: string; number: string } | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || actions.busy) return;
    const form = new FormData(event.currentTarget);
    const tracking = action === "shipped" ? {
      trackingCarrier: String(form.get("trackingCarrier") ?? ""),
      trackingNumber: String(form.get("trackingNumber") ?? "").trim(),
    } : null;
    if (tracking) {
      const gap = !tracking.trackingCarrier ? "carrier" : !tracking.trackingNumber ? "number" : null;
      setMissing(gap);
      if (gap) {
        setError(null);
        (gap === "carrier" ? carrierRef : numberRef).current?.focus();
        return;
      }
      // Match the fulfillment route before showing the number in the confirmation.
      if (!/^[A-Za-z0-9][A-Za-z0-9 -]{4,99}$/.test(tracking.trackingNumber)) {
        setError("Check the tracking number. Use 5–100 letters, digits, spaces or hyphens, starting with a letter or digit.");
        numberRef.current?.focus();
        return;
      }
    }
    if (!actions.begin()) return;
    const question = tracking
      ? `Mark this order as shipped?\n\n${tracking.trackingCarrier} · ${tracking.trackingNumber}\n\nThe buyer will see these details. You can’t change them here afterward.`
      : "Mark this order as ready for pickup? The buyer will see that they can collect it. You can’t undo this here.";
    if (!window.confirm(question)) {
      actions.release();
      return;
    }
    setError(null);
    if (tracking) {
      setSubmitted({ orderId, carrier: tracking.trackingCarrier, number: tracking.trackingNumber });
    }
    setPending(true);
    try {
      const res = await fetch(`/api/orders/${orderId}/fulfillment`, {
        method: "POST",
        signal: AbortSignal.timeout?.(45_000),
        headers: { "Content-Type": "application/json", "X-Grainline-Receipt": "1" },
        redirect: "manual",
        body: JSON.stringify({ action, ...tracking }),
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
          receipt.action !== action || receipt.packageId !== null) {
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
        {result !== "saved" && action === "shipped" && submitted?.orderId === orderId ? (
          <>
            <p className="wrap-anywhere">
              Entered tracking · {submitted.carrier} · <span className="select-all">{submitted.number}</span>
              <br />Check whether this number is already on the order before entering it again.
            </p>
            <a href={`/dashboard/sales/${encodeURIComponent(orderId)}`} target="_blank" rel="noopener noreferrer" className="underline">
              Check order status (opens in a new tab)
            </a>
          </>
        ) : (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.location.reload()}>
            Check order status
          </button>
        )}
      </div>
    );
  }

  return (
    <form method="dialog" onSubmit={handleSubmit} noValidate className="space-y-2">
      {action === "shipped" ? (
        <div className="flex flex-wrap gap-2">
          <select
            ref={carrierRef}
            disabled={actions.busy}
            name="trackingCarrier"
            aria-label="Carrier"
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
            disabled={actions.busy}
            name="trackingNumber"
            placeholder="Tracking number"
            aria-label="Tracking number"
            aria-required="true"
            aria-invalid={missing === "number" || undefined}
            aria-describedby={missing === "number" ? errorId : undefined}
            onChange={() => setMissing((current) => (current === "number" ? null : current))}
            className={`rounded-md border bg-white px-3 py-2 text-sm ${missing === "number" ? "border-red-600!" : "border-neutral-200"}`}
          />
          <button type="submit" className="btn btn-secondary btn-sm" disabled={!ready || actions.busy}>
            {pending ? "Saving…" : "Mark shipped"}
          </button>
        </div>
      ) : (
        <button type="submit" className="btn btn-secondary btn-sm" disabled={!ready || actions.busy}>
          {pending ? "Saving…" : "Mark ready for pickup"}
        </button>
      )}
      {missing && (
        <p id={errorId} role="alert" className="text-sm text-red-700">
          {missing === "carrier" ? "Choose the carrier." : "Enter the tracking number."}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">{error}</p>
      )}
    </form>
  );
}

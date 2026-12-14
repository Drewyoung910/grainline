"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";
import { acknowledgeInventoryStockAttempt, prepareInventoryStockAttempt, readInventoryStockAttempt, restoreRecoveredInventoryStockAttempt, type InventoryStockAttempt } from "@/lib/inventoryStockAttempt";

// The cart's quantity stepper, with a number that can also be typed.
const STEP_CLASS =
  "inline-flex size-9 shrink-0 touch-manipulation items-center justify-center rounded-full text-base text-neutral-700 transition-[background-color,scale] hover:bg-[#EFEAE0] focus-visible:outline-offset-[-2px] aria-disabled:cursor-not-allowed aria-disabled:text-neutral-300 aria-disabled:hover:bg-transparent [@media(pointer:coarse)]:size-11";

export default function InventoryQuantityControl({ listing, actorScope }: {
  listing: { id: string; stockQuantity: number | null }; actorScope: string;
}) {
  const router = useRouter();
  const { pending: contentPending } = useFormStatus();
  const [qty, setQty] = React.useState<string>(String(listing.stockQuantity ?? 0));
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const savingRef = React.useRef(false);
  const expectedQuantityRef = React.useRef(listing.stockQuantity ?? 0);
  const [pendingAttempt, setPendingAttempt] = React.useState(false);
  const [journalReady, setJournalReady] = React.useState(false);
  // The pending attempt this view recovered from the journal, kept so a retry
  // reuses its mutation id even after another view clears the journal.
  const recoveredAttemptRef = React.useRef<InventoryStockAttempt | null>(null);
  const journalKey = `grainline-stock:${actorScope}:${listing.id}`;

  React.useEffect(() => {
    try {
      const pending = readInventoryStockAttempt(sessionStorage, journalKey);
      setPendingAttempt(Boolean(pending));
      setJournalReady(true);
      if (pending) {
        recoveredAttemptRef.current = pending;
        expectedQuantityRef.current = pending.expectedQuantity;
        setQty(String(pending.quantity));
        setError("A stock save is pending. Retry it before entering another adjustment.");
        return;
      }
    } catch {
      setJournalReady(false);
      setError("Cannot recover stock save state. Check browser storage or contact support before adjusting stock.");
      return;
    }
    expectedQuantityRef.current = listing.stockQuantity ?? 0;
    setQty(String(listing.stockQuantity ?? 0));
  }, [journalKey, listing.stockQuantity]);

  async function handleSave() {
    if (savingRef.current || !journalReady || contentPending) return;
    const quantity = /^\d+$/.test(qty) ? Number(qty) : NaN;
    if (!Number.isSafeInteger(quantity) || quantity < 0) {
      setError("Enter a valid quantity (0 or more).");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const recovered = recoveredAttemptRef.current;
      if (recovered && recovered.quantity === quantity) {
        restoreRecoveredInventoryStockAttempt(sessionStorage, journalKey, recovered);
      }
      const attempt = prepareInventoryStockAttempt(sessionStorage, journalKey, quantity, expectedQuantityRef.current);
      setPendingAttempt(true);
      const res = await fetch(`/api/listings/${listing.id}/stock/adjustments`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(attempt),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (res.status === 409 && data?.mutationNotApplied === true) {
          // Only an engine-serialized, absent-receipt rejection permits a new
          // attempt. A timeout, generic error or mismatched result never does.
          const currentQuantity = acknowledgeInventoryStockAttempt(sessionStorage, journalKey, attempt.mutationId, data);
          recoveredAttemptRef.current = null;
          setPendingAttempt(false);
          expectedQuantityRef.current = currentQuantity;
          setQty(String(currentQuantity));
          router.refresh();
        }
        throw new Error(data?.error || "Save failed");
      }
      const data: unknown = await res.json().catch(() => null);
      const committedQuantity = acknowledgeInventoryStockAttempt(sessionStorage, journalKey, attempt.mutationId, data);
      recoveredAttemptRef.current = null;
      setPendingAttempt(false);
      expectedQuantityRef.current = committedQuantity;
      setQty(String(committedQuantity));
      setSaved(true);
      router.refresh();
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const locked = saving || pendingAttempt || !journalReady || contentPending;
  const current = /^\d+$/.test(qty) ? Number(qty) : null;
  const changed = pendingAttempt || current !== (listing.stockQuantity ?? 0);
  const step = (by: number) => {
    if (locked) return;
    setQty(String(Math.max(0, (current ?? 0) + by)));
    setSaved(false);
    setError(null);
  };

  return (
      <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
        {error && <span role="alert" className="text-xs text-red-600">{error}</span>}
        {saved && <span role="status" className="text-xs text-green-700">Saved</span>}
        <div
          role="group"
          aria-label="Stock"
          className={`inline-flex shrink-0 items-center rounded-full border border-[#78716c]/40 bg-white field-shell ${locked ? "opacity-60" : ""}`}
        >
          <button
            type="button"
            aria-label="One fewer in stock"
            aria-disabled={locked || current === 0 || undefined}
            onClick={() => { if (current !== 0) step(-1); }}
            className={STEP_CLASS}
          >
            <span aria-hidden="true">−</span>
          </button>
          <input
            type="number"
            inputMode="numeric"
            min="0"
            step="1"
            value={qty}
            disabled={locked}
            onChange={(e) => { setQty(e.target.value); setSaved(false); setError(null); }}
            className="h-9 w-12 border-0 bg-transparent p-0 text-center text-sm font-medium tabular-nums text-neutral-900 [appearance:textfield] focus-visible:shadow-none focus-visible:outline-none [@media(pointer:coarse)]:h-11 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            aria-label="Stock quantity"
          />
          <button
            type="button"
            aria-label="One more in stock"
            aria-disabled={locked || undefined}
            onClick={() => step(1)}
            className={STEP_CLASS}
          >
            <span aria-hidden="true">+</span>
          </button>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || !journalReady || contentPending}
          className={`btn btn-sm ${changed ? "btn-primary" : "btn-secondary"}`}
        >
          {saving ? "Saving…" : pendingAttempt ? "Retry save" : "Save stock"}
        </button>
      </div>
  );
}

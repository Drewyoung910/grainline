"use client";
import * as React from "react";
import { MAX_MANUAL_STOCK_QUANTITY } from "@/lib/stockMutationState";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";
import { acknowledgeInventoryStockAttempt, prepareInventoryStockAttempt, readInventoryStockAttempt, restoreRecoveredInventoryStockAttempt, type ConfirmedInventoryStockState, type InventoryStockAttempt } from "@/lib/inventoryStockAttempt";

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
  const [expectedQuantity, setExpectedQuantity] = React.useState(listing.stockQuantity ?? 0);
  const [refreshedQuantity, setRefreshedQuantity] = React.useState<number | null>(null);
  const editing = React.useRef(false);
  const [pendingAttempt, setPendingAttempt] = React.useState(false);
  const [journalReady, setJournalReady] = React.useState(false);
  const [manualStockAvailable, setManualStockAvailable] = React.useState(true);
  // Keep the pending attempt this view created or recovered so a retry
  // reuses its mutation id even after another view clears the journal.
  const pendingStockRef = React.useRef<InventoryStockAttempt | null>(null);
  const journalKey = `grainline-stock:${actorScope}:${listing.id}`;

  React.useEffect(() => {
    // The parents key the control by actor and listing. A late refresh cannot
    // replace that view's pending save or the baseline for its next adjustment.
    if (pendingStockRef.current) return;
    if (editing.current) {
      setRefreshedQuantity(listing.stockQuantity ?? 0);
      return;
    }
    setRefreshedQuantity(null);
    try {
      const pending = readInventoryStockAttempt(sessionStorage, journalKey);
      setPendingAttempt(Boolean(pending));
      setJournalReady(true);
      if (pending) {
        pendingStockRef.current = pending;
        setExpectedQuantity(pending.expectedQuantity);
        setQty(String(pending.quantity));
        setError("A stock save is pending. Retry it before entering another adjustment.");
        return;
      }
    } catch {
      setJournalReady(false);
      setError("Cannot recover stock save state. Check browser storage or contact support before adjusting stock.");
      return;
    }
    pendingStockRef.current = null;
    setExpectedQuantity(listing.stockQuantity ?? 0);
    setQty(String(listing.stockQuantity ?? 0));
  }, [journalKey, listing.stockQuantity]);

  async function handleSave() {
    if (!changed || savingRef.current || !journalReady || contentPending) return;
    const quantity = /^\d+$/.test(qty) ? Number(qty) : NaN;
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > MAX_MANUAL_STOCK_QUANTITY) {
      setError("Enter a whole number from 0 to 1,000,000.");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const recovered = pendingStockRef.current;
      if (recovered) {
        restoreRecoveredInventoryStockAttempt(sessionStorage, journalKey, recovered);
        const saved = readInventoryStockAttempt(sessionStorage, journalKey);
        // The same target can be a different adjustment if the starting stock changed.
        if (saved?.mutationId !== recovered.mutationId || saved.issuedAt !== recovered.issuedAt
          || saved.expectedQuantity !== recovered.expectedQuantity || saved.quantity !== recovered.quantity
          || recovered.quantity !== quantity) {
          throw new Error("The pending stock save changed. Reload to review it before retrying.");
        }
      }
      const attempt = recovered ?? prepareInventoryStockAttempt(sessionStorage, journalKey, quantity, expectedQuantity);
      if (!recovered && attempt.expectedQuantity !== expectedQuantity) {
        setJournalReady(false);
        throw new Error("Another stock adjustment is pending. Reload to review it before retrying.");
      }
      // Keep this identity even if another mounted view clears the journal
      // while this request is still in flight.
      pendingStockRef.current = attempt;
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
          const currentState = acknowledgeInventoryStockAttempt(sessionStorage, journalKey, attempt.mutationId, data);
          pendingStockRef.current = null;
          setPendingAttempt(false);
          applyCurrentStockState(currentState);
          router.refresh();
        }
        throw new Error(data?.error || "Save failed");
      }
      const data: unknown = await res.json().catch(() => null);
      const currentState = acknowledgeInventoryStockAttempt(sessionStorage, journalKey, attempt.mutationId, data);
      pendingStockRef.current = null;
      setPendingAttempt(false);
      applyCurrentStockState(currentState);
      setSaved(currentState.kind === "IN_STOCK");
      router.refresh();
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function applyCurrentStockState(state: ConfirmedInventoryStockState) {
    editing.current = false;
    setRefreshedQuantity(null);
    if (state.kind === "NO_MANUAL_STOCK") {
      setManualStockAvailable(false);
      return;
    }
    setExpectedQuantity(state.quantity);
    setQty(String(state.quantity));
  }

  const locked = saving || pendingAttempt || !journalReady || contentPending;
  const current = /^\d+$/.test(qty) ? Number(qty) : null;
  const valid = current !== null && Number.isSafeInteger(current) && current <= MAX_MANUAL_STOCK_QUANTITY;
  const changed = pendingAttempt || current !== expectedQuantity;
  const newerCount = refreshedQuantity !== null && refreshedQuantity !== expectedQuantity;
  const step = (by: number) => {
    if (locked || !valid || current + by < 0 || current + by > MAX_MANUAL_STOCK_QUANTITY) return;
    editing.current = newerCount || current + by !== expectedQuantity;
    setQty(String(current + by));
    setSaved(false);
    setError(null);
  };

  if (!manualStockAvailable) {
    return <span role="status" className="text-xs text-neutral-600">Listing type changed. Refreshing inventory…</span>;
  }

  return (
      <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
        {error && <span role="alert" className="text-xs text-red-600">{error}</span>}
        {saved && <span role="status" className="text-xs text-green-700">Saved</span>}
        {newerCount && !pendingAttempt && (
          <div className="w-full text-xs text-neutral-700">
            <p role="status">
              Stock changed from {expectedQuantity} to {refreshedQuantity} while you were editing.
              {valid && changed && (
                <> Your edit {current > expectedQuantity ? "adds" : "subtracts"} {Math.abs(current - expectedQuantity)}.</>
              )}
            </p>
            <button type="button" className="min-h-11 underline underline-offset-2"
              disabled={locked}
              onClick={() => {
                editing.current = false;
                setQty(String(refreshedQuantity));
                setExpectedQuantity(refreshedQuantity);
                setRefreshedQuantity(null);
                setError(null);
              }}>
              Discard edit and use {refreshedQuantity}
            </button>
          </div>
        )}
        <div
          role="group"
          aria-label="Stock"
          className={`inline-flex shrink-0 items-center rounded-full border border-[#78716c]/40 bg-white field-shell ${locked ? "opacity-60" : ""}`}
        >
          <button
            type="button"
            aria-label="One fewer in stock"
            aria-disabled={locked || !valid || current === 0 || undefined}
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
            onChange={(e) => {
              editing.current = newerCount || e.target.value !== String(expectedQuantity);
              setQty(e.target.value);
              setSaved(false);
              setError(null);
            }}
            className="h-9 w-12 border-0 bg-transparent p-0 text-center text-sm font-medium tabular-nums text-neutral-900 [appearance:textfield] focus-visible:shadow-none focus-visible:outline-none [@media(pointer:coarse)]:h-11 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            aria-label="Stock quantity"
          />
          <button
            type="button"
            aria-label="One more in stock"
            aria-disabled={locked || !valid || current === MAX_MANUAL_STOCK_QUANTITY || undefined}
            onClick={() => step(1)}
            className={STEP_CLASS}
          >
            <span aria-hidden="true">+</span>
          </button>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={!changed || saving || !journalReady || contentPending}
          className={`btn btn-sm ${changed ? "btn-primary" : "btn-secondary"}`}
        >
          {saving ? "Saving…" : pendingAttempt ? "Retry save" : "Save stock"}
        </button>
      </div>
  );
}

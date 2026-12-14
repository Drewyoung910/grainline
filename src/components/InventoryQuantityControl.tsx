"use client";
import * as React from "react";
import { MAX_MANUAL_STOCK_QUANTITY } from "@/lib/stockMutationState";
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
  const [expectedQuantity, setExpectedQuantity] = React.useState(listing.stockQuantity ?? 0);
  const [pendingAttempt, setPendingAttempt] = React.useState(false);
  const [journalReady, setJournalReady] = React.useState(false);
  // Keep both newly sent and recovered attempts until acknowledged. A second
  // view can clear the journal while the original response is still missing.
  const recoveredAttemptRef = React.useRef<InventoryStockAttempt | null>(null);
  const journalKey = `grainline-stock:${actorScope}:${listing.id}`;

  const [refreshedQuantity, setRefreshedQuantity] = React.useState<number | null>(null);
  const editing = React.useRef(false);
  React.useEffect(() => {
    // A refresh can arrive after the seller has started the next edit.
    // Preserve its baseline too, since stock is adjusted by the difference.
    // Both parents key this control by seller and listing.
    if (recoveredAttemptRef.current) return;
    if (editing.current) {
      setRefreshedQuantity(listing.stockQuantity ?? 0);
      return;
    }
    setRefreshedQuantity(null);
    setError(null);
    try {
      const pending = readInventoryStockAttempt(sessionStorage, journalKey);
      recoveredAttemptRef.current = pending;
      setPendingAttempt(Boolean(pending));
      setJournalReady(true);
      if (pending) {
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
    setExpectedQuantity(listing.stockQuantity ?? 0);
    setQty(String(listing.stockQuantity ?? 0));
  }, [journalKey, listing.stockQuantity]);

  const value = /^\d+$/.test(qty) ? Number(qty) : NaN;
  const current = Number.isSafeInteger(value) && value <= MAX_MANUAL_STOCK_QUANTITY ? value : null;

  const changed = pendingAttempt || current !== expectedQuantity;

  async function handleSave() {
    if (!changed || savingRef.current || !journalReady || contentPending) return;
    const quantity = current;
    if (quantity === null) {
      setError(`Enter a whole number from 0 to ${MAX_MANUAL_STOCK_QUANTITY.toLocaleString("en-US")}.`);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const recovered = recoveredAttemptRef.current;
      if (recovered) {
        if (recovered.quantity !== quantity) throw new Error("Reload to check your pending stock adjustment.");
        restoreRecoveredInventoryStockAttempt(sessionStorage, journalKey, recovered);
      }
      const attempt = prepareInventoryStockAttempt(sessionStorage, journalKey, quantity, expectedQuantity);
      recoveredAttemptRef.current = attempt;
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
          editing.current = false;
          recoveredAttemptRef.current = null;
          setPendingAttempt(false);
          setRefreshedQuantity(null);
          setExpectedQuantity(currentQuantity);
          setQty(String(currentQuantity));
          router.refresh();
        }
        throw new Error(data?.error || "Save failed");
      }
      const data: unknown = await res.json().catch(() => null);
      const committedQuantity = acknowledgeInventoryStockAttempt(sessionStorage, journalKey, attempt.mutationId, data);
      editing.current = false;
      recoveredAttemptRef.current = null;
      setPendingAttempt(false);
      setRefreshedQuantity(null);
      setExpectedQuantity(committedQuantity);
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
  const canDecrease = !locked && current !== null && current > 0;
  const canIncrease = !locked && current !== null && current < MAX_MANUAL_STOCK_QUANTITY;
  const newerCount = refreshedQuantity !== null && refreshedQuantity !== expectedQuantity;
  const step = (by: -1 | 1) => {
    if (current === null || (by === 1 ? !canIncrease : !canDecrease)) return;
    editing.current = newerCount || current + by !== expectedQuantity;
    setQty(String(current + by));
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
            aria-disabled={!canDecrease || undefined}
            onClick={() => step(-1)}
            className={STEP_CLASS}
          >
            <span aria-hidden="true">−</span>
          </button>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={qty}
            disabled={locked}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                step(e.key === "ArrowUp" ? 1 : -1);
              }
            }}
            onInput={(e) => e.stopPropagation()}
            onChange={(e) => {
              // Stock is saved separately from the surrounding listing form.
              e.stopPropagation();
              editing.current = newerCount || e.target.value !== String(expectedQuantity);
              setQty(e.target.value);
              setSaved(false);
              setError(null);
            }}
            className="h-9 w-[8ch] border-0 bg-transparent p-0 text-center text-sm font-medium tabular-nums text-neutral-900 focus-visible:shadow-none focus-visible:outline-none [@media(pointer:coarse)]:h-11"
            aria-label="Stock quantity"
          />
          <button
            type="button"
            aria-label="One more in stock"
            aria-disabled={!canIncrease || undefined}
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
        {newerCount && !pendingAttempt && (
          <div className="w-full text-xs text-neutral-700">
            <p role="status">
              Stock changed from {expectedQuantity} to {refreshedQuantity} while you were editing.
              {current !== null && changed && (
                <> Saving will {current > expectedQuantity ? "add" : "subtract"} {Math.abs(current - expectedQuantity)}.</>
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
      </div>
  );
}

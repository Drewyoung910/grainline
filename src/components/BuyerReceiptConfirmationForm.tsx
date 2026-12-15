"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import ConfirmButton from "@/components/ConfirmButton";
import { readApiErrorMessage } from "@/lib/apiError";

export default function BuyerReceiptConfirmationForm({
  orderId,
  method,
  packageCount = 0,
}: {
  packageCount?: number;
  orderId: string;
  method: "PICKUP" | "SHIPPING";
}) {
  const router = useRouter();
  const submittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<"saved" | "conflict" | "unknown" | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return;

    submittingRef.current = true;
    setError(null);
    setPending(true);
    try {
      const response = await fetch(`/api/orders/${orderId}/confirm-delivery`, {
        method: "POST",
        signal: AbortSignal.timeout?.(75_000),
        headers: { "X-Grainline-Receipt": "1" },
        redirect: "manual",
      });
      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        setError(await readApiErrorMessage(response, "This order could not be updated."));
        if (response.status === 409) {
          setResult("conflict");
          return;
        }
        submittingRef.current = false;
        setPending(false);
        return;
      }
      const receipt = response.status === 200 ? await response.json() : null;
      if (receipt?.ok !== true || receipt.orderId !== orderId ||
          receipt.action !== (method === "PICKUP" ? "picked_up" : "delivered")) {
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

  const isPickup = method === "PICKUP";

  return (
    <form onSubmit={handleSubmit} className="space-y-2">
      {!result && <ConfirmButton
        confirm={isPickup
          ? "Confirm that you picked up this order?"
          : packageCount > 1
            ? "Have you received every package in this order?"
            : "Confirm that you received this order?"}
        className="btn btn-primary btn-sm"
        disabled={pending}
      >
        {pending ? "Confirming…" : isPickup ? "Confirm pickup" : "Confirm delivery"}
      </ConfirmButton>}
      {result && (
        <div role="status" className="text-sm">
          <p>{result === "saved" ? "Receipt confirmed. Refreshing the order…"
            : result === "conflict" ? error
            : "We couldn’t confirm the update. Check the order before trying again."}</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.location.reload()}>
            Check order status
          </button>
        </div>
      )}
      {error && !result && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </form>
  );
}

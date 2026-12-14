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

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return;

    submittingRef.current = true;
    setError(null);
    setPending(true);
    try {
      const response = await fetch(`/api/orders/${orderId}/confirm-delivery`, {
        method: "POST",
        redirect: "manual",
      });
      if (response.type !== "opaqueredirect" && !response.ok) {
        setError(await readApiErrorMessage(response, "This order could not be updated."));
        submittingRef.current = false;
        setPending(false);
        return;
      }
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
      submittingRef.current = false;
      setPending(false);
    }
  }

  const isPickup = method === "PICKUP";

  return (
    <form onSubmit={handleSubmit} className="space-y-2">
      <ConfirmButton
        confirm={isPickup
          ? "Confirm that you picked up this order?"
          : packageCount > 1
            ? "Have you received every package in this order?"
            : "Confirm that you received this order?"}
        className="btn btn-primary btn-sm"
        disabled={pending}
      >
        {pending ? "Confirming…" : isPickup ? "Confirm pickup" : "Confirm delivery"}
      </ConfirmButton>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </form>
  );
}

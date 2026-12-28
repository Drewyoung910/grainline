"use client";
import { useEffect, useState } from "react";
import { safeStripeRedirectUrl } from "@/lib/stripeRedirect";

export default function PayBalanceButton({ amountLabel }: { amountLabel: string }) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Back from Stripe can restore this page exactly as it was left.
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => { if (event.persisted) setOpening(false); };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  async function pay() {
    if (opening) return;
    setOpening(true);
    setError(null);
    try {
      const res = await fetch("/api/seller/balance/pay", { method: "POST" });
      const data = await res.json().catch(() => null);
      const url = res.ok ? safeStripeRedirectUrl(data?.url) : null;
      if (url) {
        window.location.assign(url);
        return;
      }
      setError(typeof data?.error === "string" ? data.error : "Couldn’t open the payment page. Try again.");
    } catch {
      setError("Couldn’t open the payment page. Check your connection and try again.");
    }
    setOpening(false);
  }

  return (
    <div className="mt-4">
      <button type="button" className="btn btn-primary" aria-busy={opening} onClick={() => void pay()}>
        {opening ? "Opening…" : `Pay ${amountLabel} now`}
      </button>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </div>
  );
}

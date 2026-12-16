"use client";
import * as React from "react";
import { safeStripeRedirectUrl } from "@/lib/stripeRedirect";
import { ChevronRight } from "@/components/icons";

export default function StripeConnectButton({ sellerId }: { sellerId: string }) {
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function handleClick() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/stripe/connect/create", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Setup-Shop": sellerId },
        body: JSON.stringify({ returnUrl: "/dashboard/seller?stripe_return=1" }),
      });
      const data = await res.json().catch(() => ({}));
      const redirectUrl = safeStripeRedirectUrl(data.url);
      if (res.ok && redirectUrl) {
        window.location.href = redirectUrl;
      } else {
        // Keep the server's own explanation (for example, an older account
        // that needs support to reconnect); retrying can't fix that.
        setError(typeof data?.error === "string" && data.error.trim() ? data.error : "Could not start Stripe setup. Try again.");
      }
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <button
        onClick={handleClick}
        disabled={loading}
        className="group inline-flex items-center gap-1 btn btn-primary btn-sm"
      >
        {loading ? "Setting up…" : (
          <>
            Connect Stripe
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </>
        )}
      </button>
      {error && <p className="text-sm text-red-600 mt-2">{error}</p>}
    </div>
  );
}

"use client";
import * as React from "react";
import { safeStripeRedirectUrl } from "@/lib/stripeRedirect";
import { ChevronRight } from "@/components/icons";

export default function StripeLoginButton({ hasStripeAccount, sellerId }: { hasStripeAccount: boolean; sellerId: string }) {
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  if (!hasStripeAccount) {
    return (
      <p className="text-sm text-neutral-500">
        No Stripe account connected yet.{" "}
        <a href="/dashboard/onboarding" className="group inline-flex items-center gap-1 hover:underline">
          Complete onboarding
          <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </a>
      </p>
    );
  }

  async function handleClick() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/stripe/connect/login-link", { method: "POST", headers: { "X-Setup-Shop": sellerId } });
      const data = await res.json().catch(() => ({}));
      const redirectUrl = safeStripeRedirectUrl(data.url);
      if (res.ok && redirectUrl) {
        window.open(redirectUrl, "_blank", "noopener,noreferrer");
      } else {
        // Keep the server's own explanation (for example, an older account
        // that needs support to reconnect); retrying can't fix that.
        setError(typeof data?.error === "string" && data.error.trim() ? data.error : "Could not generate Stripe link. Try again.");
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
        {loading ? "Opening…" : (
          <>
            Go to Stripe Dashboard
            <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
          </>
        )}
      </button>
      {error && <p className="text-sm text-red-600 mt-2">{error}</p>}
    </div>
  );
}

"use client";
import * as React from "react";
import { readApiErrorMessage } from "@/lib/apiError";

export default function NewsletterSignup({ heading, subheading }: { heading?: string; subheading?: string }) {
  const [email, setEmail] = React.useState("");
  const [status, setStatus] = React.useState<"idle" | "loading" | "success" | "error">("idle");
  const [error, setError] = React.useState("");
  const pending = React.useRef(false);
  const emailId = React.useId();
  const errorId = React.useId();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (pending.current) return;
    setError("");
    const trimmed = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setStatus("error");
      setError("Please enter a valid email address.");
      return;
    }
    pending.current = true;
    setStatus("loading");
    try {
      const res = await fetch("/api/newsletter", {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmed }),
      });
      if (!res.ok) {
        setError(await readApiErrorMessage(res, "Something went wrong. Please try again."));
        setStatus("error");
        return;
      }
      const result = await res.json();
      if (result?.subscribed !== true || result.confirmationRequired !== true || result.error != null) {
        throw new Error("Unexpected newsletter response");
      }
      setStatus("success");
    } catch {
      setStatus("error");
      setError("We couldn’t confirm your signup request. Check your email before trying again.");
    } finally {
      pending.current = false;
    }
  }

  return (
    <div className="rounded-2xl bg-[#EFEAE0] px-6 py-10 sm:px-10 sm:py-12 text-center space-y-5 max-w-2xl mx-auto">
      <div>
        <h2 className="font-display text-xl sm:text-2xl font-semibold text-neutral-900">
          {heading ?? "The Grainline newsletter"}
        </h2>
        <p className="text-sm text-neutral-600 mt-2 max-w-md mx-auto">
          {subheading ?? "We're getting the first issue ready. Sign up and we'll email you when it starts. Unsubscribe anytime."}
        </p>
      </div>

      {status === "success" ? (
        <div
          className="rounded-md border border-green-200 bg-white px-4 py-3 text-green-800 font-medium max-w-md mx-auto"
          role="status"
          aria-live="polite"
        >
          Check your email to confirm your subscription.
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2 max-w-md mx-auto">
          <label htmlFor={emailId} className="sr-only">Email address</label>
          <input
            id={emailId}
            type="email"
            placeholder="your@email.com"
            value={email}
            disabled={status === "loading"}
            onChange={(e) => setEmail(e.target.value)}
            required
            aria-invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
            className="flex-1 min-w-0 rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={status === "loading"}
            className="btn btn-primary shrink-0"
          >
            {status === "loading" ? "..." : "Subscribe"}
          </button>
        </form>
      )}

      {error && (
        <p id={errorId} className="text-sm text-red-600" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

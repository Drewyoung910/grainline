"use client";

import Link from "next/link";
import { FormEvent, useRef, useState } from "react";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { acceptTermsPathForRedirect, safeInternalPath, signInPathForRedirect } from "@/lib/internalReturnUrl";
import { CURRENT_TERMS_VERSION } from "@/lib/termsAcceptance";

function confirmedDate(value: unknown) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export default function AcceptTermsForm({ redirectUrl, expectedUserId }: {
  redirectUrl: string;
  expectedUserId: string;
}) {
  const pending = useRef(false);
  const [recovery, setRecovery] = useState<"expired" | "changed" | "unknown" | "saved" | null>(null);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [ageAttested, setAgeAttested] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!termsAccepted || !ageAttested || pending.current) return;

    const form = event.currentTarget;
    const { pathname, search } = window.location;
    pending.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/account/accept-terms", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout?.(20_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedUserId,
          termsAccepted: true,
          ageAttested: true,
          termsVersion: CURRENT_TERMS_VERSION,
        }),
      });

      if (response.status === HTTP_STATUS.UNAUTHORIZED) return setRecovery("expired");
      if (response.status === HTTP_STATUS.CONFLICT) return setRecovery("changed");

      const data = await response.json().catch(() => null);
      if (!response.ok && data?.code === "TERMS_ACCEPTANCE_REQUIRED") return setRecovery("changed");
      if (!response.ok && response.status < HTTP_STATUS.INTERNAL_SERVER_ERROR) {
        setError(typeof data?.error === "string" ? data.error : "Could not save your acceptance. Please try again.");
        pending.current = false;
        setSubmitting(false);
        return;
      }

      if (!response.ok || data?.ok !== true || data.termsVersion !== CURRENT_TERMS_VERSION ||
          !confirmedDate(data.termsAcceptedAt) || !confirmedDate(data.ageAttestedAt)) {
        return setRecovery("unknown");
      }
      // A late confirmation must not pull someone back from another page.
      // The same mounted gate can also have a new return destination.
      if (!form.isConnected) return;
      if (pathname !== window.location.pathname || search !== window.location.search) {
        return setRecovery("saved");
      }
      window.location.assign(safeInternalPath(redirectUrl, "/account"));
    } catch {
      // The write may have committed. Re-read account state before offering another POST.
      setRecovery("unknown");
    }
  }

  if (recovery) {
    const review = acceptTermsPathForRedirect(redirectUrl, "/account");
    if (recovery === "saved") {
      return (
        <p role="status" className="mt-6 text-sm text-neutral-700">
          Your acceptance was saved. <a className="font-semibold underline" href={review}>Continue</a>
        </p>
      );
    }
    const expired = recovery === "expired";
    return (
      <div role="alert" className="mt-6 space-y-3 text-sm text-neutral-700">
        <p>{expired ? "Your session expired. Sign in again to continue."
          : recovery === "changed" ? "Please reload to review the current terms for your signed-in account."
          : "We couldn’t confirm whether your acceptance was saved. Reload to check before trying again."}</p>
        <a className="inline-block font-semibold underline" href={expired ? signInPathForRedirect(review) : review}>
          {expired ? "Sign in again" : "Reload and continue"}
        </a>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="mt-6 space-y-5">
      <label className="flex gap-3 text-sm text-neutral-700">
        <input
          type="checkbox"
          disabled={submitting}
          checked={termsAccepted}
          onChange={(event) => setTermsAccepted(event.target.checked)}
          className="mt-1 h-4 w-4 shrink-0 accent-[#2C1F1A]"
        />
        <span>
          I have read and agree to Grainline&apos;s{" "}
          <Link href="/terms" className="underline hover:text-neutral-900" target="_blank" rel="noopener noreferrer">
            Terms of Service
          </Link>, including the agreement to resolve disputes through binding individual arbitration
          and the class-action waiver, subject to the opt-out procedure in those Terms. I acknowledge
          Grainline&apos;s{" "}
          <Link href="/privacy" className="underline hover:text-neutral-900" target="_blank" rel="noopener noreferrer">
            Privacy Policy
          </Link>
          .
        </span>
      </label>

      <label className="flex gap-3 text-sm text-neutral-700">
        <input
          type="checkbox"
          disabled={submitting}
          checked={ageAttested}
          onChange={(event) => setAgeAttested(event.target.checked)}
          className="mt-1 h-4 w-4 shrink-0 accent-[#2C1F1A]"
        />
        <span>I confirm that I am at least 18 years old.</span>
      </label>

      {error && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={!termsAccepted || !ageAttested || submitting}
        className="w-full rounded-md bg-[#2C1F1A] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#3A2A24] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submitting ? "Saving..." : "Continue"}
      </button>
    </form>
  );
}

"use client";

import { useEffect, useId, useState } from "react";
import { signInPathForCurrentPage } from "@/lib/signInHere";
import { useUser } from "@clerk/nextjs";

// The lockout hint is kept per staff account: another person signing in on
// the same browser has their own attempts on the server.
const LOCKOUT_STORAGE_PREFIX = "grainline.adminPin.lockoutUntil";
function lockoutKey(userId: string | null | undefined) {
  return userId ? `${LOCKOUT_STORAGE_PREFIX}:${userId}` : LOCKOUT_STORAGE_PREFIX;
}

function readStoredLockoutUntil(key: string) {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const until = Number(raw);
    if (!Number.isFinite(until) || until <= Date.now()) {
      window.localStorage.removeItem(key);
      return null;
    }
    return until;
  } catch {
    return null;
  }
}

function storeLockoutUntil(key: string, until: number) {
  try {
    window.localStorage.setItem(key, String(until));
  } catch {
    // Private browsing modes can make localStorage unavailable.
  }
}

function clearStoredLockoutUntil(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Best-effort UI hint only; the server remains authoritative.
  }
}

export default function AdminPinGate({
  children,
  initialVerified = false,
}: {
  children?: React.ReactNode;
  initialVerified?: boolean;
}) {
  const { user } = useUser();
  const storageKey = lockoutKey(user?.id);
  const [pin, setPin] = useState("");
  const [verified] = useState(initialVerified);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [lockoutUntil, setLockoutUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const pinInputId = useId();
  const pinHelpId = useId();
  const pinErrorId = useId();
  const pinLockoutId = useId();

  const locked = Boolean(lockoutUntil && now < lockoutUntil);
  const lockoutSeconds = lockoutUntil ? Math.max(0, Math.ceil((lockoutUntil - now) / 1000)) : 0;
  const lockoutMinutes = Math.max(1, Math.ceil(lockoutSeconds / 60));

  useEffect(() => {
    const storedLockoutUntil = readStoredLockoutUntil(storageKey);
    if (!storedLockoutUntil) {
      setLockoutUntil(null);
      return;
    }
    setLockoutUntil(storedLockoutUntil);
    setNow(Date.now());
    setAttempts(5);
  }, [storageKey]);

  useEffect(() => {
    if (!lockoutUntil) return;
    const id = window.setInterval(() => {
      const nextNow = Date.now();
      setNow(nextNow);
      if (nextNow >= lockoutUntil) {
        clearStoredLockoutUntil(storageKey);
        setLockoutUntil(null);
        setAttempts(0);
        setError(null);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [lockoutUntil, storageKey]);

  if (verified) return <>{children}</>;

  async function handleVerify() {
    if (loading || locked || pin.length === 0) return;
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/admin/verify-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin }),
      });
      if (res.ok) {
        clearStoredLockoutUntil(storageKey);
        window.location.reload();
      } else if (res.status === 429) {
        const retryAfter = Number(res.headers.get("Retry-After"));
        const until = Number.isFinite(retryAfter) && retryAfter > 0
          ? Date.now() + retryAfter * 1000
          : Date.now() + 15 * 60 * 1000;
        storeLockoutUntil(storageKey, until);
        setLockoutUntil(until);
        setNow(Date.now());
        setError(null);
      } else if (res.status === 503) {
        // 503 is either missing configuration or a limiter outage; the route says which.
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(data?.error || "Admin PIN is not configured.");
      } else {
        const data = (await res.json().catch(() => null)) as { code?: string } | null;
        if (res.status === 401 && data?.code !== "INCORRECT_PIN") {
          // The session ended: no PIN can work, so don't spend an attempt.
          window.location.assign(signInPathForCurrentPage());
          return;
        }
        if (res.status === 403) {
          setError("This account no longer has Admin access.");
          setPin("");
          return;
        }
        setAttempts((a) => a + 1);
        setError("Incorrect PIN");
        setPin("");
      }
    } catch {
      setError("Connection error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-[100svh] items-center justify-center bg-[#F7F5F0] p-4">
      <div className="card-section w-full max-w-sm space-y-4 p-6 sm:p-8">
        <h1 className="text-lg font-semibold text-center font-display">Admin Access</h1>
        <p className="text-sm text-neutral-500 text-center">
          Enter the PIN or passphrase configured for your admin access.
        </p>
        <label htmlFor={pinInputId} className="sr-only">
          Admin PIN or passphrase
        </label>
        <input
          id={pinInputId}
          type="password"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={pin}
          onChange={(e) => {
            setPin(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !loading && !locked && pin.length > 0) {
              void handleVerify();
            }
          }}
          placeholder="Admin PIN or passphrase"
          disabled={locked}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={locked ? pinLockoutId : error ? pinErrorId : pinHelpId}
          className="w-full border border-neutral-200 rounded-md px-4 py-3 text-center text-lg font-mono disabled:opacity-50"
        />
        {!error && !locked && (
          <p id={pinHelpId} className="text-xs text-neutral-500 text-center">
            Use the exact value; letters and symbols are allowed.
          </p>
        )}
        {error && (
          <p id={pinErrorId} role="alert" className="text-sm text-red-600 text-center">
            {error}
          </p>
        )}
        {locked && (
          <p id={pinLockoutId} role="alert" className="text-sm text-red-600 text-center">
            Too many incorrect attempts. Try again in {lockoutMinutes} minute{lockoutMinutes === 1 ? "" : "s"}.
          </p>
        )}
        <button
          type="button"
          onClick={handleVerify}
          disabled={pin.length === 0 || locked || loading}
          className="btn btn-primary w-full disabled:cursor-not-allowed"
        >
          {loading ? "Verifying..." : "Verify"}
        </button>
        <p className="text-xs text-neutral-500 text-center">
          {locked ? "Locked by server rate limit" : `${Math.max(0, 5 - attempts)} attempts remaining`}
        </p>
      </div>
    </div>
  );
}

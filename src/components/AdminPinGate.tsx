"use client";

import { useEffect, useId, useState } from "react";

const LOCKOUT_STORAGE_KEY = "grainline.adminPin.lockoutUntil";

function readStoredLockoutUntil() {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCKOUT_STORAGE_KEY);
    if (!raw) return null;
    const until = Number(raw);
    if (!Number.isFinite(until) || until <= Date.now()) {
      window.localStorage.removeItem(LOCKOUT_STORAGE_KEY);
      return null;
    }
    return until;
  } catch {
    return null;
  }
}

function storeLockoutUntil(until: number) {
  try {
    window.localStorage.setItem(LOCKOUT_STORAGE_KEY, String(until));
  } catch {
    // Private browsing modes can make localStorage unavailable.
  }
}

function clearStoredLockoutUntil() {
  try {
    window.localStorage.removeItem(LOCKOUT_STORAGE_KEY);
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
    const storedLockoutUntil = readStoredLockoutUntil();
    if (!storedLockoutUntil) return;
    setLockoutUntil(storedLockoutUntil);
    setNow(Date.now());
    setAttempts(5);
  }, []);

  useEffect(() => {
    if (!lockoutUntil) return;
    const id = window.setInterval(() => {
      const nextNow = Date.now();
      setNow(nextNow);
      if (nextNow >= lockoutUntil) {
        clearStoredLockoutUntil();
        setLockoutUntil(null);
        setAttempts(0);
        setError(null);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [lockoutUntil]);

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
        clearStoredLockoutUntil();
        window.location.reload();
      } else if (res.status === 429) {
        const retryAfter = Number(res.headers.get("Retry-After"));
        const until = Number.isFinite(retryAfter) && retryAfter > 0
          ? Date.now() + retryAfter * 1000
          : Date.now() + 15 * 60 * 1000;
        storeLockoutUntil(until);
        setLockoutUntil(until);
        setNow(Date.now());
        setError(null);
      } else if (res.status === 503) {
        // 503 is either missing configuration or a limiter outage; the route says which.
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(data?.error || "Admin PIN is not configured.");
      } else {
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
    <div className="min-h-[100svh] flex items-center justify-center bg-[#F7F5F0]">
      <div className="card-section p-8 max-w-sm w-full space-y-4">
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
          className="w-full rounded-md bg-[#2C1F1A] text-white py-2.5 text-sm font-medium hover:bg-[#3A2A24] disabled:opacity-50 disabled:cursor-not-allowed"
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

"use client";
// src/app/dashboard/seller/VacationModeForm.tsx
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { truncateText } from "@/lib/sanitize";

interface Props {
  sellerId: string;
  vacationMode: boolean;
  vacationReturnDate: Date | null;
  vacationMessage: string | null;
}

export default function VacationModeForm({
  sellerId,
  vacationMode: initialVacationMode,
  vacationReturnDate: initialReturnDate,
  vacationMessage: initialMessage,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [enabled, setEnabled] = useState(initialVacationMode);
  const [savedMode, setSavedMode] = useState(initialVacationMode);
  const [showWarning, setShowWarning] = useState(false);
  const [pendingEnable, setPendingEnable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [returnDate, setReturnDate] = useState(
    initialReturnDate
      ? new Date(initialReturnDate).toISOString().split("T")[0]
      : ""
  );
  const [message, setMessage] = useState(initialMessage ?? "");
  const returnDateId = useId();
  const vacationMessageId = useId();
  const vacationMessageCounterId = useId();
  const todayInputValue = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);

  function handleToggleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const checked = e.target.checked;
    setError(null);
    setSaved(false);
    if (showWarning) {
      if (!checked) cancelEnable();
      return;
    }
    if (checked && !enabled) {
      // Show warning before enabling
      setPendingEnable(true);
      setShowWarning(true);
    } else if (!checked) {
      setEnabled(false);
      setPendingEnable(false);
      setShowWarning(false);
    }
  }

  function confirmEnable() {
    setEnabled(true);
    setPendingEnable(false);
    setShowWarning(false);
  }

  function cancelEnable() {
    setEnabled(false);
    setPendingEnable(false);
    setShowWarning(false);
  }

  async function handleSave() {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      let res: Response;
      try {
        res = await fetch("/api/seller/vacation", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Setup-Shop": sellerId },
          body: JSON.stringify({
            vacationMode: enabled,
            expectedVacationMode: savedMode,
            vacationReturnDate: returnDate || null,
            vacationMessage: message.trim() || null,
          }),
        });
      } catch {
        // The request may or may not have reached us. Keep the draft and
        // point to the page's saved state before another attempt.
        setError("We couldn't confirm your vacation settings were saved. Check your connection, then reload this page to see what's saved.");
        return;
      }
      if (res.ok) {
        setSavedMode(enabled);
        setSaved(true);
        router.refresh();
        window.setTimeout(() => setSaved(false), 2000);
        return;
      }

      const retryAfter = res.headers.get("Retry-After");
      const data = await res.json().catch(() => null) as { error?: string } | null;
      const baseMessage = data?.error || "Could not save vacation settings.";
      const retryAfterSeconds = retryAfter ? Number(retryAfter) : NaN;
      setError(
        res.status === 429 && Number.isFinite(retryAfterSeconds)
          ? `${baseMessage} Try again in ${Math.max(1, Math.ceil(retryAfterSeconds / 60))} minute(s).`
          : baseMessage,
      );
    });
  }

  const returnDateFormatted = returnDate
    ? new Date(returnDate + "T12:00:00").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })
    : null;

  return (
    <div className="card-section p-6 space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-semibold">Vacation Mode</h2>
          <p className="text-sm text-neutral-500 mt-0.5">
            Pause your shop while you&apos;re away. Your listings will be hidden and new orders blocked.
          </p>
        </div>
        {/* Toggle switch — neutral-900 when on, neutral-200 when off */}
        <label className="relative inline-flex items-center cursor-pointer shrink-0 has-disabled:cursor-wait has-disabled:opacity-60">
          <span className="sr-only">Vacation mode</span>
          <input
            type="checkbox"
            className="sr-only peer"
            checked={enabled || pendingEnable}
            onChange={handleToggleChange}
            // Locked while saving, so the switch always shows what was sent.
            disabled={isPending}
          />
          <div className="w-11 h-6 bg-neutral-200 rounded-full peer peer-checked:bg-[#2C1F1A] transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:shadow-sm after:transition-transform peer-checked:after:translate-x-full" />
        </label>
      </div>

      {/* Warning before enabling */}
      {showWarning && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-4 space-y-3">
          <p className="text-sm font-medium text-amber-900">Before enabling vacation mode:</p>
          <ul className="text-sm text-amber-800 space-y-1 list-disc list-inside">
            <li>Your existing orders must still be fulfilled and will not be cancelled automatically.</li>
            <li>Buyers with pending orders can still message you.</li>
            <li>New orders will be blocked and your listings will be hidden from browse until you return.</li>
          </ul>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={confirmEnable}
              className="btn btn-primary btn-sm"
            >
              Enable vacation mode
            </button>
            <button
              type="button"
              onClick={cancelEnable}
              className="btn btn-secondary btn-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Options shown when enabled */}
      {enabled && (
        <div className="space-y-4 pt-1">
          <div>
            <label htmlFor={returnDateId} className="block text-sm font-medium text-neutral-700 mb-1">
              Return date <span className="text-neutral-500 font-normal">(optional)</span>
            </label>
            <input
              id={returnDateId}
              type="date"
              value={returnDate}
              min={todayInputValue}
              onChange={(e) => setReturnDate(e.target.value)}
              disabled={isPending}
              className="rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
            />
            {returnDateFormatted && (
              <p className="text-xs text-neutral-500 mt-1">Shown to buyers as: Expected return {returnDateFormatted}</p>
            )}
          </div>
          <div>
            <label htmlFor={vacationMessageId} className="block text-sm font-medium text-neutral-700 mb-1">
              Vacation message <span className="text-neutral-500 font-normal">(optional)</span>
            </label>
            <textarea
              id={vacationMessageId}
              value={message}
              onChange={(e) => setMessage(truncateText(e.target.value, 200))}
              disabled={isPending}
              rows={3}
              maxLength={200}
              aria-describedby={vacationMessageCounterId}
              placeholder="Let buyers know when you'll be back or why you're away. This is shown on your profile page."
              className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm resize-none"
            />
            <p id={vacationMessageCounterId} aria-live="polite" className="text-xs text-neutral-500 text-right">
              {message.length}/200
            </p>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={handleSave}
        disabled={isPending || showWarning}
        className="btn btn-primary btn-sm"
      >
        {isPending ? "Saving…" : "Save vacation settings"}
      </button>
      {error && (
        <p className="text-sm text-red-700" role="alert">
          {error}
        </p>
      )}
      {saved && (
        <p className="text-sm text-green-700" role="status">
          Vacation settings saved.
        </p>
      )}
    </div>
  );
}

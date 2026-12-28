"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/Toast";

const UNCONFIRMED = "Couldn’t confirm. Reload the list before trying again.";

export default function CancelBalanceButton({ sellerProfileId, makerName, owedCents, owedLabel }: {
  sellerProfileId: string; makerName: string; owedCents: number; owedLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const router = useRouter();
  const { toast } = useToast();
  const fieldId = `cancel-balance-${sellerProfileId}`;

  useEffect(() => {
    if (open) reasonRef.current?.focus();
    else if (wasOpen.current) triggerRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  async function cancelDebt() {
    if (saving || !reason.trim()) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/balances/${encodeURIComponent(sellerProfileId)}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedCents: owedCents, reason: reason.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok === true) {
        toast(`Canceled ${owedLabel} for ${makerName}.`, "success");
        setOpen(false);
        setReason("");
      } else {
        toast(!res.ok && typeof data?.error === "string" ? data.error : UNCONFIRMED, "error");
      }
      router.refresh();
    } catch {
      toast(UNCONFIRMED, "error");
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button ref={triggerRef} type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => setOpen(true)}>
        Cancel debt<span className="sr-only"> for {makerName}</span>
      </button>
    );
  }
  return (
    <div className="w-full space-y-2 sm:max-w-sm">
      <label htmlFor={fieldId} className="block text-sm font-medium text-neutral-700">
        Why are you canceling {owedLabel}? The maker sees this.
      </label>
      <textarea ref={reasonRef} id={fieldId} rows={3} maxLength={500} value={reason} disabled={saving}
        onChange={event => setReason(event.target.value)}
        className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm" />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn btn-secondary btn-sm" disabled={saving} onClick={() => setOpen(false)}>Keep debt</button>
        <button type="button" className="btn btn-primary btn-sm" disabled={saving || !reason.trim()} onClick={() => void cancelDebt()}>
          {saving ? "Canceling…" : `Cancel ${owedLabel}`}
        </button>
      </div>
    </div>
  );
}

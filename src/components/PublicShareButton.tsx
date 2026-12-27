"use client";

import { useState } from "react";
import { Share } from "@/components/icons";
import { useToast } from "@/components/Toast";

export default function PublicShareButton({ url, label }: {
  url: string;
  label: "Share listing" | "Share maker" | "Share shop";
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState<string | null>(null);

  async function handleShare() {
    if (busy) return;
    setBusy(true);
    setManual(null);
    try {
      // Unlike the blog's Copy link action, this button opens the share sheet first.
      if (navigator.share) {
        try {
          await navigator.share({ url });
          return;
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") return;
        }
      }
      if (!navigator.clipboard?.writeText) {
        setManual(url);
        return;
      }
      await navigator.clipboard.writeText(url);
      toast("Link copied", "success");
    } catch {
      // The address bar can contain personal choices. Offer the clean link instead.
      setManual(url);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-w-0 max-w-full">
      <button
        type="button"
        className="btn btn-sm btn-secondary"
        aria-label={label}
        disabled={busy}
        onClick={handleShare}
      >
        <Share size={16} /> Share
      </button>
      {manual === url && (
        <label className="mt-2 block text-sm text-neutral-800">
          <span role="alert">Couldn’t share or copy. Copy this link manually.</span>
          <input
            className="mt-1 block w-full min-w-0 rounded border p-2 text-base"
            readOnly
            value={url}
            onFocus={event => event.currentTarget.select()}
          />
        </label>
      )}
    </div>
  );
}

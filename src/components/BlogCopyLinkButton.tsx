"use client";
import * as React from "react";
import { useToast } from "@/components/Toast";

export default function BlogCopyLinkButton({ url }: { url: string }) {
  const [copied, setCopied] = React.useState(false);
  const { toast } = useToast();

  async function handleCopy() {
    // The button says "Copy link", so it always copies. Share sheets are
    // only a fallback where the clipboard isn't available.
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } else if (navigator.share) {
        await navigator.share({ url });
      } else {
        throw new Error("No clipboard");
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast("Could not copy the link. Copy it from the address bar.", "error");
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-live="polite"
      className="rounded-full bg-[#EFEAE0] px-3 py-1.5 text-xs font-medium text-neutral-800 hover:bg-[#E3DCCB] transition-colors"
    >
      {copied ? "Copied!" : "Copy link"}
    </button>
  );
}

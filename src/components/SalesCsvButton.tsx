"use client";

import { useAuth } from "@clerk/nextjs";
import { useLayoutEffect, useRef, useState } from "react";

export type SalesCsvResult =
  | { state: "ready"; csv: string }
  | { state: "expired" | "changed" | "limited" | "error" };

type Props = {
  tab: string;
  page: number;
  count: number;
  downloadAction: () => Promise<SalesCsvResult>;
};

const messages = {
  pending: "Checking these orders…",
  ready: "Download requested.",
  changed: "The orders changed. Refresh the page before downloading.",
  expired: "Your account or shop may have changed. Reload this page.",
  limited: "Please wait before downloading again.",
  error: "Couldn’t download these orders. Please try again.",
};

export default function SalesCsvButton(props: Props) {
  const { isLoaded, sessionId } = useAuth();
  if (!isLoaded || !sessionId) return null;
  return <Download key={JSON.stringify([sessionId, props.tab, props.page, props.count])} {...props} />;
}

function Download({ tab, page, count, downloadAction }: Props) {
  const [feedback, setFeedback] = useState<{ action: Props["downloadAction"]; status: keyof typeof messages } | null>(null);
  const status = feedback?.action === downloadAction ? feedback.status : null;
  const pending = useRef<object | null>(null);

  useLayoutEffect(() => {
    function cancel() {
      pending.current = null;
      setFeedback(null);
    }
    window.addEventListener("pagehide", cancel);
    window.addEventListener("popstate", cancel);
    return () => {
      pending.current = null;
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("popstate", cancel);
    };
  }, [downloadAction]);

  async function download() {
    if (pending.current) return;
    const request = {};
    pending.current = request;
    const location = window.location.href;
    setFeedback({ action: downloadAction, status: "pending" });
    try {
      const result = await downloadAction();
      if (pending.current !== request) return;
      if (window.location.href !== location) {
        setFeedback(null);
        return;
      }
      if (result.state === "ready") {
        const link = document.createElement("a");
        link.download = `grainline-sales-page-${page}.csv`;
        const file = new Blob(["\uFEFF", result.csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(file);
        try {
          link.href = url;
          link.click();
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      }
      setFeedback({ action: downloadAction, status: result.state });
    } catch {
      if (pending.current === request) setFeedback({ action: downloadAction, status: "error" });
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm print:hidden">
      <div className="text-neutral-600">
        <p className="font-medium text-neutral-900">{tab} · Page {page} · {count} {count === 1 ? "order" : "orders"}</p>
        <p id="sales-csv-scope">Order IDs, dates (UTC) and payment status. Finding an order by ID doesn’t change this list.</p>
        <p role="status">{status && messages[status]}</p>
      </div>
      <button type="button" className="btn btn-secondary min-h-11" aria-describedby="sales-csv-scope"
        aria-disabled={status === "pending"} onClick={download}>
        Download this page (CSV)
      </button>
    </div>
  );
}

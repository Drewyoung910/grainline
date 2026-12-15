"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import { notifyCartUpdated } from "@/lib/cartEvents";

// Seconds after arrival to look again. The payment webhook creates the order
// and removes the bought cart lines in one step, usually within seconds.
const RECHECK_AFTER_SECONDS = [2, 4, 8, 15, 30, 60];

// Shown while the paid order hasn't been recorded yet. Re-render the page on
// a backoff so the receipt replaces this message once the order exists, and
// recount the header cart each time.
export default function ProcessingRefresh({ automatic = true }: { automatic?: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    if (!automatic) return;
    notifyCartUpdated();
    const timers = RECHECK_AFTER_SECONDS.map((seconds) =>
      window.setTimeout(() => {
        notifyCartUpdated();
        router.refresh();
      }, seconds * 1000),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [automatic, router]);
  return (
    <button type="button" className="btn btn-secondary" disabled={pending}
      onClick={() => startTransition(() => router.refresh())}>
      {pending ? "Checking…" : "Check status"}
    </button>
  );
}

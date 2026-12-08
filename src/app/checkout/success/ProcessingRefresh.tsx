"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { notifyCartUpdated } from "@/lib/cartEvents";

// Seconds after arrival to look again. The payment webhook creates the order
// and removes the bought cart lines in one step, usually within seconds.
const RECHECK_AFTER_SECONDS = [2, 4, 8, 15, 30, 60];

// Shown while the paid order hasn't been recorded yet. Re-render the page on
// a backoff so the receipt replaces this message once the order exists, and
// recount the header cart each time.
export default function ProcessingRefresh() {
  const router = useRouter();
  useEffect(() => {
    notifyCartUpdated();
    const timers = RECHECK_AFTER_SECONDS.map((seconds) =>
      window.setTimeout(() => {
        notifyCartUpdated();
        router.refresh();
      }, seconds * 1000),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [router]);
  return null;
}

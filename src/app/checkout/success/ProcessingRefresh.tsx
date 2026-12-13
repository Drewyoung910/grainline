"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { notifyCartUpdated } from "@/lib/cartEvents";

// Seconds after arrival to look again. The payment webhook creates the order
// and removes the bought cart lines in one step, usually within seconds.
const RECHECK_AFTER_SECONDS = [2, 4, 8, 15, 30, 60];

// Recheck the buyer’s session on a bounded schedule. Refresh cart
// counts only once payment is verified.
export default function ProcessingRefresh({ recountCart = true }: { recountCart?: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (recountCart) notifyCartUpdated();
    const timers = RECHECK_AFTER_SECONDS.map((seconds) =>
      window.setTimeout(() => {
        if (recountCart) notifyCartUpdated();
        router.refresh();
      }, seconds * 1000),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [router, recountCart]);
  return null;
}

"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Seconds after arrival to look again. The payment webhook creates the order
// and removes the bought cart lines in one step, usually within seconds.
const RECHECK_AFTER_SECONDS = [2, 4, 8, 15, 30, 60];

// Only a recorded order changes the cart. Polling a payment must not
// trigger a full cart read in every open tab.
export default function ProcessingRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timers = RECHECK_AFTER_SECONDS.map((seconds) =>
      window.setTimeout(() => router.refresh(), seconds * 1000),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [router]);
  return null;
}

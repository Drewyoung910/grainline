"use client";

import { useEffect } from "react";
import { notifyCartUpdated } from "@/lib/cartEvents";

// A paid cart checkout removes the bought lines on the server, sometimes a
// moment after this page loads (the payment webhook). Tell the header to
// recount now and once more shortly after, so its badge matches the receipt.
export default function CartCountRefresh() {
  useEffect(() => {
    notifyCartUpdated();
    const later = window.setTimeout(notifyCartUpdated, 4000);
    return () => window.clearTimeout(later);
  }, []);
  return null;
}

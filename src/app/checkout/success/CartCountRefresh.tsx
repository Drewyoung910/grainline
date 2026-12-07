"use client";

import { useEffect } from "react";
import { notifyCartUpdated } from "@/lib/cartEvents";

// The receipt only renders once the order exists, and the order and the
// removal of its bought cart lines commit together. Tell the header to
// recount now, and once more in case its first count raced this page.
export default function CartCountRefresh() {
  useEffect(() => {
    notifyCartUpdated();
    const later = window.setTimeout(notifyCartUpdated, 4000);
    return () => window.clearTimeout(later);
  }, []);
  return null;
}

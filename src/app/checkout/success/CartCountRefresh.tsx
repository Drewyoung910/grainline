"use client";

import { useEffect } from "react";
import { notifyCartUpdated } from "@/lib/cartEvents";

// Order creation and cart removal commit together. Recount on first
// receipt and as additional makers' orders arrive on a delayed checkout.
export default function CartCountRefresh({ recordedOrders }: { recordedOrders: number }) {
  useEffect(() => {
    notifyCartUpdated();
  }, [recordedOrders]);
  return null;
}

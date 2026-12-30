import * as publicPaths from "../../src/lib/publicPaths.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Prisma } from "@prisma/client";
import { loadWithStubs } from "./load-with-stubs.mjs";
import * as receiptState from "../../src/lib/orderCheckoutReceiptState.ts";
import * as dbContext from "../../src/lib/dbUserContextState.ts";
import * as checkout from "../../src/lib/checkoutSuccessState.ts";
import * as repair from "../../src/lib/checkoutStockReservationRepairState.ts";
import * as totals from "../../src/lib/orderTotals.ts";
import * as payments from "../../src/lib/orderPaymentEventReadState.ts";

// Run the page, the actual receipt queries and their decoders under a supplied
// runtime client. No external authentication, payment lookup or client effects.
export function receiptPage(prisma, retrieveSession) {
  const db = { "@/lib/db": { prisma }, "@prisma/client": { Prisma } };
  const outcomes = loadWithStubs("src/lib/orderPaymentEventReadAuthority.ts", {
    ...db, "@/lib/orderPaymentEventReadState": payments,
  });
  const authority = loadWithStubs("src/lib/orderCheckoutReceiptAuthority.ts", {
    ...db, "./checkoutSessionHandle.ts": repair, "@/lib/dbUserContextState": dbContext, "@/lib/orderCheckoutReceiptState": receiptState,
    "@/lib/orderPaymentEventReadAuthority": outcomes,
  });
  const reservations = loadWithStubs("src/lib/checkoutStockReservationAuthority.ts", db);
  const render = async (buyerId, ids, amount, { primaryPending = false, primaryStatus = "complete", directShops, retrieved, partial = false } = {}) => {
    const page = loadWithStubs("src/app/checkout/success/page.tsx", {
      "next/link": { default: ({ href, children }) => createElement("a", { href }, children) },
      "next/navigation": { redirect() { throw new Error("Unexpected redirect"); } },
      "node:timers/promises": { setTimeout: async () => {} },
      "@/lib/pageAuth": { ensureUserForPage: async () => ({ id: buyerId }) },
      "@/lib/checkoutStockReservationRepairState": repair,
      "@/lib/checkoutSuccessState": checkout,
      "@/lib/checkoutStockReservationAuthority": reservations,
      "@/lib/orderTotals": totals,
      "@/lib/orderCheckoutReceiptAuthority": authority,
      "@/lib/money": { DEFAULT_CURRENCY: "usd", formatCurrencyCents: cents => "cents-" + cents },
      "@/lib/publicPaths": publicPaths,
      "@/lib/ratelimit": { safeRateLimitOpen: async () => ({ success: true }) },
      "@/lib/stripe": { stripe: { checkout: { sessions: { retrieve: retrieveSession ?? (async id => {
        retrieved?.push(id);
        return {
          id, currency: "usd", amount_total: amount, mode: "payment", livemode: false,
          status: id === ids[0] ? primaryStatus : "complete",
          payment_status: (primaryPending || primaryStatus !== "complete") && id === ids[0] ? "unpaid" : "paid",
          ui_mode: "embedded", created: Math.floor(Date.now() / 1000),
          metadata: {
            buyerId, cartId: "cart", checkoutGroupId: "group", otherMakersInCart: "true",
            sellerId: "seller_" + id, checkoutReservationId: "hold_" + id,
            multiSellerCheckout: String((directShops ?? ids.length) > 1),
            cartSellerCount: String(directShops ?? ids.length),
          },
        };
      }) } } } },
    }).default;
    return renderToStaticMarkup(await page({
      searchParams: Promise.resolve({ session_id: ids[0], session_ids: ids.slice(1).join(","), ...(partial ? { partial: "1" } : {}) }),
    }));
  };
  return { render, read: authority.readBuyerCheckoutReceipts };
}

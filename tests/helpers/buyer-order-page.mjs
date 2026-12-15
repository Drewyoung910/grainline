import * as historyCursor from "../../src/lib/orderHistoryCursor.ts";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./load-with-stubs.mjs";
import * as progress from "../../src/lib/orderProgress.ts";
import * as money from "../../src/lib/money.ts";
import * as paymentPresentation from "../../src/lib/orderPaymentPresentation.ts";
import { orderTotalCentsForSummary } from "../../src/lib/orderTotals.ts";
import { fulfillmentStatusLabel } from "../../src/lib/fulfillmentLabels.ts";
import { Prisma } from "@prisma/client";
import * as dbContext from "../../src/lib/dbUserContextState.ts";
import * as participant from "../../src/lib/orderParticipantReadState.ts";
import * as payments from "../../src/lib/orderPaymentEventReadState.ts";

const Link = ({ href, className, children }) =>
  React.createElement("a", { href, className }, children);
const LocalDate = ({ date }) =>
  React.createElement("time", null, new Date(date).toISOString().slice(0, 10));

export async function renderBuyerPage(path, buyerId, authorities, cursor) {
  const Page = loadWithStubs(path, {
    "next/link": { default: Link },
    "@/components/LocalDate": { default: LocalDate },
    "@/lib/pageAuth": { ensureUserForPage: async () => ({ id: buyerId, email: "test@example.invalid" }) },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk_test" }) },
    "@/lib/userIdentityAccess": { userIdByClerkId: async () => ({ id: buyerId }) },
    ...authorities,
    "@/lib/orderHistoryCursor": { ...historyCursor },
    "@/lib/sellerSavedListingAccess": { sellerOwnerSavedListingPage: async () => [] },
    "@/lib/savedSearchOwnerAccess": { listOwnerSavedSearches: async () => [] },
    "@/lib/sellerFollowAccess": { ownerRawFollowCount: async () => 0 },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerAccountSummary: async () => null },
    "@/lib/orderPaymentPresentation": paymentPresentation,
    "@/lib/orderProgress": progress,
    "@/lib/money": money,
    "@/lib/orderTotals": { orderTotalCentsForSummary },
    "@/lib/fulfillmentLabels": { fulfillmentStatusLabel },
    "@/lib/publicPaths": { publicListingPath: id => "/listing/" + id },
  }).default;
  const page = await Page({ searchParams: Promise.resolve({ cursor }) });
  const content = path !== "src/app/account/orders/page.tsx" ? await page.props.children.type() : page;
  return renderToStaticMarkup(content);
}

// Use the same page harness for the real participant and payment reads in PostgreSQL.
export function buyerPages(prisma) {
  const db = { "@/lib/db": { prisma }, "@prisma/client": { Prisma } };
  const authorities = {
    "@/lib/orderParticipantReadAuthority": loadWithStubs("src/lib/orderParticipantReadAuthority.ts", {
      ...db, "@/lib/dbUserContextState": dbContext, "@/lib/orderParticipantReadState": participant,
    }),
    "@/lib/orderPaymentEventReadAuthority": loadWithStubs("src/lib/orderPaymentEventReadAuthority.ts", {
      ...db, "@/lib/orderPaymentEventReadState": payments,
    }),
  };
  return {
    render: (buyerId, path = "src/app/account/page.tsx", cursor) => renderBuyerPage(path, buyerId, authorities, cursor),
    read: authorities["@/lib/orderParticipantReadAuthority"].readBuyerOrderSummaryPage,
  };
}

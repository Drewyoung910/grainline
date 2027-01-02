import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { readBuyerOrderDetail, readSellerOrderDetail } from "@/lib/orderParticipantDetailAuthority";
import { readBuyerOrderSummaryPage, readSellerOrderSummaryPage } from "@/lib/orderParticipantReadAuthority";
import { parseOrderReferenceInput } from "@/lib/orderReferenceInput";
import { accountFeedRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { sellerOwnerPrivateState } from "@/lib/sellerOwnerPrivateAccess";
import { sellerOwnerCore } from "@/lib/sellerProfileOwnerAccess";
import { userClerkGate } from "@/lib/userIdentityAccess";
import OrderIdLookupForm from "./OrderIdLookupForm";

type RecentOrder = { id: string; placedAt: string; title: string | null };

export type OrderLookupResult =
  | { state: "recent"; matches: RecentOrder[]; capped: boolean }
  | { state: "found"; id: string }
  | { state: "invalid" | "short" | "missing" | "expired" | "limited" | "error" };

// Use the same participant-scoped pages as the list. A matching suffix is
// never sufficient to pick an order, even when only one row matches.
async function recentOrders(actorUserId: string, sale: boolean, suffix: string): Promise<OrderLookupResult> {
  const readPage = sale ? readSellerOrderSummaryPage : readBuyerOrderSummaryPage;
  const matches: RecentOrder[] = [];
  type SummaryPage = Awaited<ReturnType<typeof readPage>>;
  let cursor: SummaryPage["cursor"] = null;
  for (let page = 0; page < 5; page++) {
    const result: SummaryPage = await readPage({ actorUserId, limit: 100, cursor });
    for (const row of result.rows) {
      if (row.id.toUpperCase().endsWith(suffix)) {
        matches.push({ id: row.id, placedAt: row.createdAt.toISOString(), title: row.items[0]?.title ?? null });
      }
    }
    if (!result.cursor) return { state: "recent", matches, capped: false };
    cursor = result.cursor;
  }
  return { state: "recent", matches, capped: true };
}

export default function OrderIdLookup({ viewerId, sellerProfileId, pageNumbers }: {
  pageNumbers: string[];
  viewerId: string;
  sellerProfileId?: string;
}) {
  const sale = sellerProfileId !== undefined;
  async function findOrder(input: string, searchRecent = false): Promise<OrderLookupResult> {
    "use server";
    const query = parseOrderReferenceInput([input]);
    if (query.kind === "invalid") return { state: "invalid" };
    if (query.kind === "suffix" && searchRecent !== true) return { state: "short" };
    try {
      const { userId, sessionId } = await auth();
      if (!userId || !sessionId) return { state: "expired" };
      const { success } = await safeRateLimit(accountFeedRatelimit, `order-lookup:${userId}`);
      if (!success) return { state: "limited" };
      const viewer = await userClerkGate(prisma, userId);
      if (!viewer || viewer.id !== viewerId || viewer.banned || viewer.deletedAt) return { state: "expired" };
      if (sale) {
        const shop = await sellerOwnerCore(viewer.id);
        if (!shop || shop.sellerProfileId !== sellerProfileId
          || !await sellerOwnerPrivateState(viewer.id, shop.sellerProfileId)) return { state: "expired" };
      }
      if (query.kind === "suffix") return await recentOrders(viewer.id, sale, query.suffix);
      // Use the same single-order authority as the destination page. Only
      // acknowledge the supplied ID, never return any other order data.
      const read = sale ? readSellerOrderDetail : readBuyerOrderDetail;
      const order = await read(viewer.id, query.id);
      if (!order) return { state: "missing" };
      return order.id === query.id ? { state: "found", id: query.id } : { state: "error" };
    } catch {
      return { state: "error" };
    }
  }

  return <OrderIdLookupForm sale={sale} pageNumbers={pageNumbers} findAction={findOrder} />;
}

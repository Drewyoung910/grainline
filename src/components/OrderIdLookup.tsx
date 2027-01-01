import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { orderListCursorFromRow } from "@/lib/orderHistoryCursor";
import { readBuyerOrderDetail, readSellerOrderDetail } from "@/lib/orderParticipantDetailAuthority";
import { readBuyerOrderSummaryPage, readSellerOrderSummaryPage } from "@/lib/orderParticipantReadAuthority";
import { parseOrderReferenceInput } from "@/lib/orderReferenceInput";
import { accountFeedRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { sellerOwnerPrivateState } from "@/lib/sellerOwnerPrivateAccess";
import { sellerOwnerCore } from "@/lib/sellerProfileOwnerAccess";
import { userClerkGate } from "@/lib/userIdentityAccess";
import OrderIdLookupForm from "./OrderIdLookupForm";

export type OrderLookupMatch = { id: string; placedAt: string | null; title: string | null };
export type OrderLookupResult =
  | { state: "found"; matches: OrderLookupMatch[] }
  // `partial` means only the newest orders were checked.
  | { state: "missing"; partial?: true }
  | { state: "invalid" | "expired" | "limited" | "error" };

const PAGE = 100;
const MAX_PAGES = 5;

// People have the short number. Look through their own newest orders and
// return every match, because short numbers can repeat.
async function findByShortNumber(actorUserId: string, suffix: string, sale: boolean): Promise<OrderLookupResult> {
  const readPage = sale ? readSellerOrderSummaryPage : readBuyerOrderSummaryPage;
  const matches: OrderLookupMatch[] = [];
  let cursor: ReturnType<typeof orderListCursorFromRow> | null = null;
  let partial = true;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { rows } = await readPage({ actorUserId, limit: PAGE, cursor });
    for (const row of rows) {
      if (row.id.toUpperCase().endsWith(suffix)) {
        matches.push({ id: row.id, placedAt: row.createdAt.toISOString(), title: row.items[0]?.title ?? null });
      }
    }
    const last = rows.at(-1);
    if (!last || rows.length < PAGE) {
      partial = false;
      break;
    }
    cursor = orderListCursorFromRow(last);
  }
  if (matches.length) return { state: "found", matches };
  return partial ? { state: "missing", partial: true } : { state: "missing" };
}

export default function OrderIdLookup({ viewerId, sellerProfileId }: {
  viewerId: string;
  sellerProfileId?: string;
}) {
  const sale = sellerProfileId !== undefined;
  async function findOrder(input: string): Promise<OrderLookupResult> {
    "use server";
    const query = parseOrderReferenceInput([input]);
    if (query.kind === "invalid") return { state: "invalid" };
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
      if (query.kind === "suffix") return await findByShortNumber(viewer.id, query.suffix, sale);
      // Use the same single-order authority as the destination page. Only
      // acknowledge the supplied ID, never return any other order data.
      const read = sale ? readSellerOrderDetail : readBuyerOrderDetail;
      const order = await read(viewer.id, query.id);
      if (!order) return { state: "missing" };
      return order.id === query.id
        ? { state: "found", matches: [{ id: query.id, placedAt: null, title: null }] }
        : { state: "error" };
    } catch {
      return { state: "error" };
    }
  }

  return <OrderIdLookupForm sale={sale} findAction={findOrder} />;
}

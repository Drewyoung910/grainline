import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { readBuyerOrderDetail, readSellerOrderDetail } from "@/lib/orderParticipantDetailAuthority";
import { parseOrderReferenceInput } from "@/lib/orderReferenceInput";
import { accountFeedRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { sellerOwnerPrivateState } from "@/lib/sellerOwnerPrivateAccess";
import { sellerOwnerCore } from "@/lib/sellerProfileOwnerAccess";
import { userClerkGate } from "@/lib/userIdentityAccess";
import OrderIdLookupForm from "./OrderIdLookupForm";

export type OrderLookupResult =
  | { state: "found"; id: string }
  | { state: "invalid" | "short" | "missing" | "expired" | "limited" | "error" };

export default function OrderIdLookup({ viewerId, sellerProfileId, pageNumbers }: {
  pageNumbers: string[];
  viewerId: string;
  sellerProfileId?: string;
}) {
  const sale = sellerProfileId !== undefined;
  async function findOrder(input: string): Promise<OrderLookupResult> {
    "use server";
    const query = parseOrderReferenceInput([input]);
    if (query.kind === "invalid") return { state: "invalid" };
    if (query.kind === "suffix") return { state: "short" };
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

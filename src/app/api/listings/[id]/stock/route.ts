import { auth } from "@clerk/nextjs/server";
import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { prisma } from "@/lib/db";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { createNotification } from "@/lib/notifications";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import { findRecentOwnerLowStockNotification } from "@/lib/notificationOwnerAccess";
import { claimBackInStockNotification } from "@/lib/notificationServiceAccess";
import { renderBackInStockEmail } from "@/lib/email";
import { enqueueEmailOutbox } from "@/lib/emailOutbox";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { listingMutationRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { chunkArray, mapWithConcurrency } from "@/lib/concurrency";
import {
  LOW_STOCK_DEDUP_WINDOW_MS,
  MAX_MANUAL_STOCK_QUANTITY,
  lowStockNotificationLink,
  normalizeManualStockQuantity,
} from "@/lib/stockMutationState";
import { refreshCommittedInventoryCaches } from "@/lib/searchCache";
import { syncGuildMemberListingThreshold } from "@/lib/guildListingThreshold";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { logServerError } from "@/lib/serverErrorLogger";
import { logSystemActionOrThrow } from "@/lib/systemAudit";
import { z } from "zod";
import {
  applyListingStockMutation, currentInventoryStockState, prepareListingStockMutation, recordListingStockMutation,
  StockMutationConflict, StockMutationNotApplied,
} from "@/lib/listingStockMutation";
import { withDbUserContext } from "@/lib/dbUserContext";
import { userEmailDeliveryRecipients } from "@/lib/userEmailDeliveryAccess";
import { listingOwnerActionState } from "@/lib/listingOwnerAccess";
import { stockNotificationRestockCandidates } from "@/lib/stockNotificationAccess";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";

const StockPatchSchema = z.object({
  quantity: z.number().int().min(0).max(MAX_MANUAL_STOCK_QUANTITY),
  expectedQuantity: z.number().int().min(0).max(MAX_MANUAL_STOCK_QUANTITY).optional().nullable(),
  mutationId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  issuedAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

const StockReceiptResult = z.object({
  updated: z.object({
    id: z.string(), title: z.string(), stockQuantity: z.number().int().nullable(),
    status: z.string(), previousStockQuantity: z.number().int().nullable(), previousStatus: z.string(),
  }),
  lowStockAuthoritySourceId: z.string().nullable(),
  backInStockAuthoritySourceId: z.string().nullable(),
});

export const runtime = "nodejs";
const BACK_IN_STOCK_CLAIM_BATCH_SIZE = 5000;
const BACK_IN_STOCK_USER_LOOKUP_BATCH_SIZE = 500;
const LISTING_STOCK_BODY_MAX_BYTES = 8 * 1024;

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (getExplicitCrossOriginPostRejection(req)) {
      return privateJson({ error: "Forbidden" }, { status: 403 });
    }
    const { id } = await params;
    const { userId } = await auth();
    if (!userId) return privateJson({ error: "Unauthorized" }, { status: 401 });
    const { success, reset } = await safeRateLimit(listingMutationRatelimit, userId);
    if (!success) return privateResponse(rateLimitResponse(reset, "Too many listing updates."));
    const me = await ensureUserByClerkId(userId);

    let stockParsed;
    try {
      stockParsed = StockPatchSchema.parse(await readBoundedJson(req, LISTING_STOCK_BODY_MAX_BYTES));
    } catch (e) {
      if (isRequestBodyTooLargeError(e)) {
        return privateJson({ error: "Request body too large" }, { status: 413 });
      }
      if (isInvalidJsonBodyError(e)) {
        return privateJson({ error: "Invalid JSON" }, { status: 400 });
      }
      if (e instanceof z.ZodError) {
        return privateJson({ error: "Invalid input", details: e.issues }, { status: 400 });
      }
      throw e;
    }
    const quantity = normalizeManualStockQuantity(stockParsed.quantity);
    const expectedQuantity = stockParsed.expectedQuantity == null
      ? null
      : normalizeManualStockQuantity(stockParsed.expectedQuantity);

    // Ownership check
    const listing = await listingOwnerActionState(me.id, id);
    if (!listing) return privateJson({ error: "Not found" }, { status: 404 });

    const applyDelta = expectedQuantity != null;
    const stockDelta = applyDelta ? quantity - expectedQuantity : 0;

    // Only public ACTIVE listings can sell out automatically, and only public
    // SOLD_OUT listings can return to ACTIVE. Draft/rejected/review states
    // must keep using the publish flow so stock edits cannot bypass review.
    const outcome = await withDbUserContext(me.id, async (tx) => {
      const mutation = await prepareListingStockMutation(tx, {
        listingId: id, sellerId: listing.sellerId, actorId: me.id,
      }, stockParsed, { kind: "inventory", quantity, expectedQuantity });
      if (!mutation) return null;
      if (mutation.replayed) {
        const saved = StockReceiptResult.parse(mutation.result);
        if (saved.updated.id !== id) throw new StockMutationConflict("Saved stock result does not match this listing.");
        // The receipt proves the original adjustment. The locked row is the
        // baseline for the maker's next edit after any later sale or change.
        return { ...saved, currentStockState: currentInventoryStockState(mutation.listing) };
      }
      if (mutation.listing.listingType !== "IN_STOCK") {
        throw new StockMutationNotApplied(
          "This stock save was not applied because the listing type changed. Refresh inventory before saving again.",
          stockParsed.mutationId,
          currentInventoryStockState(mutation.listing),
        );
      }
      const committed = await applyListingStockMutation(tx, {
        listingId: id,
        sellerId: listing.sellerId,
        applyDelta,
        stockDelta,
        quantity,
      });
      if (!committed) return null;
      const lowStock = committed.stockQuantity !== null
        && committed.stockQuantity > 0
        && committed.stockQuantity <= 2;
      const authoritySourceId = lowStock
        ? await logSystemActionOrThrow({
            client: tx,
            actorType: "user",
            actorId: me.id,
            action: "MANUAL_LISTING_STOCK_LOW",
            targetType: "LISTING",
            targetId: committed.id,
            metadata: {
              listingId: committed.id,
              listingTitle: committed.title,
              previousQuantity: committed.previousStockQuantity,
              newQuantity: committed.stockQuantity,
              previousStatus: committed.previousStatus,
              newStatus: committed.status,
              mutationKind: applyDelta ? "delta" : "absolute",
            },
          })
        : null;
      const restockAuthoritySourceId = committed.previousStatus === "SOLD_OUT"
        && committed.status === "ACTIVE"
        ? await logSystemActionOrThrow({
            client: tx,
            actorType: "user",
            actorId: me.id,
            action: "MANUAL_LISTING_RESTOCKED",
            targetType: "LISTING",
            targetId: committed.id,
            metadata: {
              listingId: committed.id,
              listingTitle: committed.title,
              previousQuantity: committed.previousStockQuantity,
              newQuantity: committed.stockQuantity,
              previousStatus: committed.previousStatus,
              newStatus: committed.status,
              mutationKind: applyDelta ? "delta" : "absolute",
            },
          })
        : null;
      const result = {
        updated: committed,
        lowStockAuthoritySourceId: authoritySourceId,
        backInStockAuthoritySourceId: restockAuthoritySourceId,
      };
      await recordListingStockMutation(tx, mutation, result);
      return {
        ...result,
        currentStockState: currentInventoryStockState({
          listingType: "IN_STOCK",
          stockQuantity: committed.stockQuantity,
        }),
      };
    });
    if (!outcome) return privateJson({ error: "Not found" }, { status: 404 });
    const {
      updated,
      currentStockState,
      lowStockAuthoritySourceId,
      backInStockAuthoritySourceId,
    } = outcome;

    // Track listingsBelowThresholdSince for Guild Member revocation check
    await syncGuildMemberListingThreshold(listing.sellerId);
    if (updated.previousStatus !== updated.status) {
      refreshCommittedInventoryCaches();
    }

    // If stock is low (1–2), notify the seller
    if (updated.stockQuantity !== null && updated.stockQuantity > 0 && updated.stockQuantity <= 2) {
      const lowStockLink = lowStockNotificationLink(id);
      const recentLowStock = await findRecentOwnerLowStockNotification(
        me.id,
        lowStockLink,
        new Date(Date.now() - LOW_STOCK_DEDUP_WINDOW_MS),
      );
      if (!recentLowStock && lowStockAuthoritySourceId) await createNotification({
        userId: me.id,
        type: "LOW_STOCK",
        title: `${updated.title} is running low`,
        body: `Only ${updated.stockQuantity} left in stock. Consider restocking soon.`,
        link: lowStockLink,
        sourceType: NOTIFICATION_SOURCE_TYPES.MANUAL_LOW_STOCK,
        sourceId: lowStockAuthoritySourceId,
      });
    }

    // If transitioning from SOLD_OUT -> ACTIVE, notify subscribers
    if (
      updated.previousStatus === "SOLD_OUT"
      && updated.status === "ACTIVE"
      && backInStockAuthoritySourceId
    ) {
      after(async () => {
        try {
          while (true) {
            // Candidate discovery makes no availability decision. The claim
            // authority below binds the exact restock audit and atomically
            // rechecks the listing, seller, account, and recipient state.
            const candidateSubscribers = await stockNotificationRestockCandidates(
              backInStockAuthoritySourceId,
              BACK_IN_STOCK_CLAIM_BATCH_SIZE,
            );
            if (candidateSubscribers.length === 0) return;
            const claimSettlements = await mapWithConcurrency(
              candidateSubscribers,
              5,
              async ({ stockNotificationId }) => ({
                stockNotificationId,
                ...await claimBackInStockNotification({
                  restockAuditId: backInStockAuthoritySourceId,
                  stockNotificationId,
                }),
              }),
            );
            const claimResults = claimSettlements.flatMap((result, index) => {
              if (result.status === "fulfilled") return [result.value];
              Sentry.captureException(result.reason, {
                level: "warning",
                tags: { source: "stock_back_in_stock_claim" },
                extra: {
                  listingId: id,
                  stockNotificationId: candidateSubscribers[index]?.stockNotificationId,
                },
              });
              return [];
            });
            const claimedSubscribers = claimResults.flatMap((claim) => (
              claim.claimed && claim.userId
                ? [{ ...claim, userId: claim.userId }]
                : []
            ));
            // Another worker may have won every candidate, or the listing may
            // have become unavailable after selection. Either way, do not spin
            // on the same unconsumed rows.
            if (claimedSubscribers.length === 0) return;
            const stockNotificationIdByUserId = new Map(
              claimedSubscribers.map((sub) => [sub.userId, sub.stockNotificationId]),
            );

            for (const userIdChunk of chunkArray(
              claimedSubscribers.map((sub) => sub.userId),
              BACK_IN_STOCK_USER_LOOKUP_BATCH_SIZE,
            )) {
              const activeSubscribers = await userEmailDeliveryRecipients(prisma, {
                userIds: userIdChunk,
                preferenceKey: "EMAIL_BACK_IN_STOCK",
              });
              await mapWithConcurrency(activeSubscribers, 5, async (sub) => {
                const stockNotificationId = stockNotificationIdByUserId.get(sub.userId);
                if (!stockNotificationId) return;
                const email = renderBackInStockEmail({
                  buyer: { name: sub.name, email: sub.email },
                  listingTitle: updated.title,
                  listingId: id,
                });
                await enqueueEmailOutbox({
                  ...email,
                  dedupKey: `back-in-stock:${id}:${stockNotificationId}`,
                  templateName: "back_in_stock",
                  userId: sub.userId,
                  preferenceKey: "EMAIL_BACK_IN_STOCK",
                });
              });
            }

            if (candidateSubscribers.length < BACK_IN_STOCK_CLAIM_BATCH_SIZE) return;
          }
        } catch (error) {
          Sentry.captureException(error, {
            level: "warning",
            tags: { source: "stock_back_in_stock_fanout" },
            extra: { listingId: id, sellerProfileId: listing.sellerId },
          });
        }
      });
    }

    return privateJson({ ...updated, currentStockState, mutationId: stockParsed.mutationId });
  } catch (err) {
    if (err instanceof StockMutationNotApplied) return privateJson({
      error: err.message, mutationNotApplied: true, mutationId: err.mutationId,
      currentStockState: err.currentStockState,
    }, { status: 409 });
    if (err instanceof StockMutationConflict) return privateJson({ error: err.message }, { status: 409 });
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;

    logServerError(err, { source: "listing_stock_route" });
    return privateJson({ error: "Server error" }, { status: 500 });
  }
}

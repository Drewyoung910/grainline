// src/app/api/cron/guild-member-check/route.ts
// Daily cron — runs every day at 14:10 UTC.
// Checks all Guild Members for revocation triggers:
//   1. Unresolved case older than 90 days
//   2. Active listing count below 5 for 30+ consecutive days

import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { prisma } from "@/lib/db";
import { createNotification } from "@/lib/notifications";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import { userEmailDeliveryRecipient } from "@/lib/userEmailDeliveryAccess";
import { sendGuildMemberRevokedEmail } from "@/lib/email";
import { verifyCronRequest } from "@/lib/cronAuth";
import { withSentryCronMonitor } from "@/lib/cronMonitor";
import { beginCronRun, completeCronRun, failCronRun, skippedCronRunResponse } from "@/lib/cronRun";
import {
  applySellerGuildMemberRevocation,
  sellerGuildMemberCronBatch,
  type SellerGuildMemberCronRow,
} from "@/lib/sellerGuildPrivateAccess";
import { revalidateFeaturedMakerCaches } from "@/lib/searchCache";
import { runCronCursorPages } from "@/lib/cronBatchState";
import { syncGuildMemberListingThreshold } from "@/lib/guildListingThreshold";
import { HTTP_STATUS } from "@/lib/httpStatus";

export const runtime = "nodejs";
export const maxDuration = 300;

const SELLER_PAGE_SIZE = 50;
const SELLER_PROCESS_CONCURRENCY = 3;

export async function GET(request: NextRequest) {
  if (!verifyCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  }

  return withSentryCronMonitor("guild-member-check", { value: "10 14 * * *", maxRuntimeMinutes: 5 }, async () => {
    const cronRun = await beginCronRun("guild-member-check");
    if (!cronRun.acquired) return NextResponse.json(skippedCronRunResponse(cronRun));

    try {
      const response = await runGuildMemberCheckCron();
      await completeCronRun(cronRun, response);
      return NextResponse.json(response);
    } catch (error) {
      await failCronRun(cronRun, error);
      Sentry.captureException(error, { tags: { source: "cron_guild_member_check" } });
      return NextResponse.json({ error: "Internal server error" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
    }
  });
}

async function runGuildMemberCheckCron() {
  let revokedMember = 0;
  let failed = 0;
  let recipientLookupFailed = 0;

  await runCronCursorPages({
    pageSize: SELLER_PAGE_SIZE,
    fetchPage: fetchGuildMemberBatch,
    getCursor: (seller) => seller.id,
    processPage: async (sellers) => {
      for (let i = 0; i < sellers.length; i += SELLER_PROCESS_CONCURRENCY) {
        const batch = sellers.slice(i, i + SELLER_PROCESS_CONCURRENCY);
        const results = await Promise.all(
          batch.map(async (seller) => {
            try {
              return await checkGuildMemberSeller(seller, (err) => {
                // The revocation already committed. Keep its count and the existing failure alert.
                failed++;
                recipientLookupFailed++;
                Sentry.captureException(err, {
                  tags: { source: "cron_guild_member_check", sellerId: seller.id, code: getErrorCode(err), stage: "recipient_lookup" },
                });
                return null;
              });
            } catch (err) {
              const code = getErrorCode(err);
              failed++;
              Sentry.captureException(err, { tags: { source: "cron_guild_member_check", sellerId: seller.id, code } });
              return 0;
            }
          }),
        );
        revokedMember += results.reduce((sum, result) => sum + result, 0);
      }
    },
  });

  return { revokedMember, failed, ...(recipientLookupFailed > 0 ? { recipientLookupFailed } : {}) };
}

async function fetchGuildMemberBatch(cursorId: string | null) {
  return sellerGuildMemberCronBatch(cursorId, SELLER_PAGE_SIZE);
}

type GuildMemberSeller = SellerGuildMemberCronRow;

async function checkGuildMemberSeller(
  seller: GuildMemberSeller,
  onRecipientLookupError: (error: unknown) => null,
): Promise<number> {
  // Listing changes record when a Guild Member drops below five live
  // listings, but that follow-up only logs a failure. Re-sync it here first,
  // so a missed update still starts the 30-day grace period. If the sync
  // fails, let the per-seller runner record the error and skip revocation:
  // stale threshold history is not safe evidence for an irreversible badge
  // change. The seller is retried by the next daily run.
  await syncGuildMemberListingThreshold(seller.id);
  const revocation = await applySellerGuildMemberRevocation(seller.id);
  if (
    !revocation?.applied
    || !revocation.auditId
    || !revocation.reason
    || !revocation.sellerUserId
  ) {
    // The badge should have gone, but the rows were in a state that blocks it. Left
    // unreported, this seller would keep the badge and be retried silently forever.
    if (revocation?.guardKind) {
      Sentry.captureMessage("Guild Member revocation guard fired but nothing was revoked", {
        level: "warning",
        tags: { source: "cron_guild_member_check" },
        extra: { sellerId: seller.id, guardKind: revocation.guardKind },
      });
    }
    return 0;
  }
  revalidateFeaturedMakerCaches();

  await createNotification({
    userId: revocation.sellerUserId,
    type: "VERIFICATION_REJECTED",
    title: "Guild Member badge revoked",
    body: revocation.reason,
    link: "/dashboard/verification",
    sourceType: NOTIFICATION_SOURCE_TYPES.GUILD_SYSTEM_ACTION,
    sourceId: revocation.auditId,
  });

  const emailRecipient = await userEmailDeliveryRecipient(prisma, {
    userId: revocation.sellerUserId,
    preferenceKey: "EMAIL_VERIFICATION_REJECTED",
  }).catch(onRecipientLookupError);
  if (emailRecipient) {
    try {
      await sendGuildMemberRevokedEmail({
        seller: { displayName: emailRecipient.name, email: emailRecipient.email },
        reason: revocation.reason,
      });
    } catch (err) {
      Sentry.captureException(err, { tags: { source: "cron_guild_member_check_revoked_email", sellerId: seller.id } });
    }
  }
  return 1;
}

function getErrorCode(err: unknown): string {
  if (typeof err === "object" && err && "code" in err) {
    return String((err as { code?: unknown }).code ?? "UNKNOWN").slice(0, 64);
  }
  if (err instanceof Error) {
    return err.name.slice(0, 64) || "Error";
  }
  return "UNKNOWN";
}

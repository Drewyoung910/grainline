// src/app/admin/verification/page.tsx
import LocalDate from "@/components/LocalDate";
import * as Sentry from "@sentry/nextjs";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import { auth } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath, revalidateTag } from "next/cache";
import { createNotification } from "@/lib/notifications";
import { NOTIFICATION_SOURCE_TYPES } from "@/lib/notificationSources";
import {
  sendGuildMasterRevokedEmail,
  sendGuildMemberRevokedEmail,
  sendVerificationApproved,
  sendVerificationRejected,
} from "@/lib/email";
import {
  GUILD_MASTER_REQUIREMENTS,
  calculateSellerMetrics,
  meetsGuildMasterRequirements,
  metricsPeriodStart,
  type SellerMetricsResult,
  floorMetric,
} from "@/lib/metrics";
import { SELLER_METRICS_MAX_AGE_MS, isSellerMetricsFresh } from "@/lib/metricsFreshness";
import { FeatureMakerButton } from "@/components/admin/FeatureMakerButton";
import { logAdminAction } from "@/lib/audit";
import ActionForm, { SubmitButton } from "@/components/ActionForm";
import { publicSellerPath } from "@/lib/publicPaths";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import { adminActionRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { normalizePublicHttpsUrl } from "@/lib/urlValidation";
import { readOrderSellerMetricsFacts } from "@/lib/orderSellerMetricsAuthority";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { userStaffAdminLabels } from "@/lib/userStaffAccess";
import { formatCurrencyCents } from "@/lib/money";
import { getCaseSellerVerificationEligibility } from "@/lib/caseSellerAggregateAuthority";
import {
  ADMIN_PIN_COOKIE_NAME,
  verifyAdminPinCookieValue,
} from "@/lib/adminPin";
import { userEmailDeliveryRecipient } from "@/lib/userEmailDeliveryAccess";
import {
  applySellerGuildStaffTransition,
  applySellerStaffFeatureTransition,
  sellerGuildStaffMasterPendingCount,
  sellerGuildStaffMasterPendingPage,
  sellerGuildStaffRosterCount,
  sellerGuildStaffRosterPage,
} from "@/lib/sellerGuildStaffPrivateAccess";
import {
  sellerProfileStaffReportTargets,
  sellerProfileStaffVerificationTarget,
} from "@/lib/sellerProfileStaffAccess";
import {
  makerVerificationStaffPendingCount,
  makerVerificationStaffPendingPage,
} from "@/lib/makerVerificationAccess";
import { listingStaffSellerActivePublicCount } from "@/lib/listingStaffAccess";

type ActionState = { ok: boolean; error?: string };

const STAFF_PAGE_SIZE = 50;
const STAFF_FETCH_SIZE = STAFF_PAGE_SIZE + 1;
const STAFF_QUEUE_KEYS = [
  "member-pending",
  "master-pending",
  "member-active",
  "master-active",
  "revoked",
] as const;
type StaffQueueKey = typeof STAFF_QUEUE_KEYS[number];

type StaffCursor = {
  queue: StaffQueueKey;
  at: Date | null;
  id: string;
};

function parseStaffCursor(input: {
  queue?: string;
  cursorAt?: string;
  cursorId?: string;
}): StaffCursor | null {
  if (!STAFF_QUEUE_KEYS.includes(input.queue as StaffQueueKey)
      || !input.cursorId
      || !/^[A-Za-z0-9._:-]{1,191}$/u.test(input.cursorId)) {
    return null;
  }
  const queue = input.queue as StaffQueueKey;
  if (!input.cursorAt) {
    return queue === "member-active" || queue === "master-active" || queue === "revoked"
      ? { queue, at: null, id: input.cursorId }
      : null;
  }
  const at = new Date(input.cursorAt);
  return Number.isNaN(at.getTime()) ? null : { queue, at, id: input.cursorId };
}

function staffQueueFragment(queue: StaffQueueKey) {
  return `verification-${queue}`;
}

function staffPageHref(queue: StaffQueueKey, at: Date | null, id: string) {
  const params = new URLSearchParams({ queue, cursorId: id });
  if (at) params.set("cursorAt", at.toISOString());
  return `/admin/verification?${params.toString()}#${staffQueueFragment(queue)}`;
}

function StaffPager({
  queue,
  cursor,
  hasNext,
  nextAt,
  nextId,
}: {
  queue: StaffQueueKey;
  cursor: StaffCursor | null;
  hasNext: boolean;
  nextAt: Date | null;
  nextId: string | null;
}) {
  if ((!cursor || cursor.queue !== queue) && !hasNext) return null;
  return (
    <div className="flex items-center gap-3 pt-2 text-sm">
      {cursor?.queue === queue && (
        <Link
          className="underline text-neutral-600 hover:text-neutral-900"
          href={`/admin/verification#${staffQueueFragment(queue)}`}
        >
          Back to first 50
        </Link>
      )}
      {hasNext && nextId && (
        <Link
          className="underline text-neutral-600 hover:text-neutral-900"
          href={staffPageHref(queue, nextAt, nextId)}
        >
          Next 50
        </Link>
      )}
    </div>
  );
}

type CachedSellerMetrics = {
  calculatedAt: Date;
  periodMonths: number;
  averageRating: number;
  reviewCount: number;
  onTimeShippingRate: number;
  responseRate: number;
  totalSalesCents: number | bigint;
  completedOrderCount: number;
  activeCaseCount: number;
  accountAgeDays: number;
};

function cachedMetricsToResult(sellerProfileId: string, metrics: CachedSellerMetrics): SellerMetricsResult {
  return {
    sellerProfileId,
    calculatedAt: metrics.calculatedAt,
    periodMonths: metrics.periodMonths,
    averageRating: metrics.averageRating,
    reviewCount: metrics.reviewCount,
    onTimeShippingRate: metrics.onTimeShippingRate,
    responseRate: metrics.responseRate,
    totalSalesCents: Number(metrics.totalSalesCents),
    completedOrderCount: metrics.completedOrderCount,
    activeCaseCount: metrics.activeCaseCount,
    accountAgeDays: metrics.accountAgeDays,
  };
}

function formatUsd(cents: number) {
  return formatCurrencyCents(cents);
}

function PortfolioUrlReviewLink({ url }: { url: string }) {
  const safeUrl = normalizePublicHttpsUrl(url);
  if (!safeUrl) {
    return (
      <span className="inline-flex flex-col gap-1">
        <span className="break-all text-neutral-600">{url}</span>
        <span className="text-xs text-amber-700">Not linked: URL is not a public HTTPS host.</span>
      </span>
    );
  }

  return (
    <span className="inline-flex flex-col gap-1">
      <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="text-[#2C1F1A] underline break-all hover:text-[#3A2A24]">
        {safeUrl}
      </a>
      <span className="text-xs text-neutral-500">Seller-provided external URL.</span>
    </span>
  );
}

function captureVerificationEmailFailure(
  error: unknown,
  source: string,
  extra: Record<string, string | null>,
) {
  Sentry.captureException(error, {
    level: "warning",
    tags: { source },
    extra,
  });
}

function guildMasterFailureDetails(
  metrics: SellerMetricsResult,
  criteria: ReturnType<typeof meetsGuildMasterRequirements>,
) {
  return [
    !criteria.ratingMet
      ? `${floorMetric(metrics.averageRating)}/${GUILD_MASTER_REQUIREMENTS.averageRating} average rating`
      : null,
    !criteria.reviewsMet
      ? `${metrics.reviewCount}/${GUILD_MASTER_REQUIREMENTS.reviewCount} reviews`
      : null,
    !criteria.shippingMet
      ? `${floorMetric(metrics.onTimeShippingRate * 100)}%/${GUILD_MASTER_REQUIREMENTS.onTimeShippingRate * 100}% on-time shipping`
      : null,
    !criteria.responseMet
      ? `${floorMetric(metrics.responseRate * 100)}%/${GUILD_MASTER_REQUIREMENTS.responseRate * 100}% response rate`
      : null,
    !criteria.ageMet
      ? `${metrics.accountAgeDays}/${GUILD_MASTER_REQUIREMENTS.accountAgeDays} account age days`
      : null,
    !criteria.salesMet
      ? `${formatUsd(metrics.totalSalesCents)}/${formatUsd(GUILD_MASTER_REQUIREMENTS.totalSalesCents)} completed sales`
      : null,
    !criteria.casesMet
      ? `${metrics.activeCaseCount} active case${metrics.activeCaseCount === 1 ? "" : "s"}`
      : null,
  ].filter(Boolean);
}

// ── Shared auth helpers ─────────────────────────────────────────────────────
async function requireStaff() {
  const { userId, sessionId } = await auth();
  if (!userId) redirect("/");
  const { success } = await safeRateLimit(adminActionRatelimit, userId);
  if (!success) redirect("/");
  const cookieStore = await cookies();
  const pinVerified = await verifyAdminPinCookieValue(
    cookieStore.get(ADMIN_PIN_COOKIE_NAME)?.value,
    userId,
    sessionId,
  );
  if (!pinVerified) redirect("/admin");
  const me = await userClerkGate(prisma, userId);
  if (!me) redirect("/");
  if (me.deletedAt) redirect("/account/deleted");
  if (me.banned) redirect("/banned");
  if (me.role !== "EMPLOYEE" && me.role !== "ADMIN") redirect("/");
  return me;
}

async function requireAdminOnly() {
  const me = await requireStaff();
  if (me.role !== "ADMIN") redirect("/");
  return me;
}

// ── Guild Member actions ────────────────────────────────────────────────────
async function approveGuildMember(_prevState: unknown, formData: FormData): Promise<ActionState> {
  "use server";
  const me = await requireStaff();
  const verificationId = String(formData.get("verificationId") ?? "");
  const adminOverride = me.role === "ADMIN" && formData.get("adminOverride") === "on";
  if (formData.get("checklistConfirmed") !== "on") {
    return { ok: false, error: "Confirm that you reviewed every Guild Member checklist item before approving." };
  }

  const verification = await sellerProfileStaffVerificationTarget(getOrderStaffReadClient(), {
    actorId: me.id,
    verificationId,
  });
  if (!verification) return { ok: false, error: "Application was not found. Refresh and try again." };
  if (verification.status !== "PENDING") return { ok: false, error: "Application is no longer pending. Refresh this page." };
  const [sellerAccount] = await userStaffAdminLabels(getOrderStaffReadClient(), {
    actorId: me.id,
    userIds: [verification.sellerProfile.userId],
  });
  if (!verification.sellerProfile.ownerAccountActive || !sellerAccount || sellerAccount.deletedAt) {
    return { ok: false, error: "This seller account is suspended or deleted. Resolve the account state before approval." };
  }

  const [activeListings, orderFacts, longCaseCount] = await Promise.all([
    listingStaffSellerActivePublicCount(getOrderStaffReadClient(), {
      actorId: me.id,
      sellerProfileId: verification.sellerProfileId,
    }),
    readOrderSellerMetricsFacts(
      verification.sellerProfileId,
      metricsPeriodStart(new Date(), 3),
    ),
    getCaseSellerVerificationEligibility({
      actorUserId: me.id,
      sellerProfileId: verification.sellerProfileId,
    }).then((result) => {
      if (!result) {
        throw new Error("Case seller verification authority denied staff access");
      }
      return result.agedUnresolvedCount;
    }),
  ]);
  if (!orderFacts || orderFacts.sellerProfileId !== verification.sellerProfileId) {
    throw new Error("Guild Member Order metrics authority returned no matching seller");
  }
  const totalSalesCents = orderFacts.totalSalesCents;
  const accountAgeDays = Math.floor(
    (Date.now() - sellerAccount.createdAt.getTime()) / (1000 * 60 * 60 * 24),
  );
  const unmetRequirements = [
    activeListings < 5 ? `${activeListings}/5 active public listings` : null,
    accountAgeDays < 30 ? `${accountAgeDays}/30 account age days` : null,
    longCaseCount > 0 ? `${longCaseCount} unresolved case${longCaseCount === 1 ? "" : "s"} older than 60 days` : null,
    !adminOverride && totalSalesCents < 25_000
      ? `${formatUsd(totalSalesCents)}/$250 completed non-refunded sales`
      : null,
  ].filter(Boolean);

  if (unmetRequirements.length > 0) {
    await logAdminAction({
      adminId: me.id,
      action: "APPROVE_GUILD_MEMBER_BLOCKED",
      targetType: "SELLER_PROFILE",
      targetId: verification.sellerProfileId,
      reason: "Server-side eligibility check failed",
      metadata: { activeListings, totalSalesCents, accountAgeDays, longCaseCount, adminOverride },
    });
    return {
      ok: false,
      error: `Approval blocked: ${unmetRequirements.join("; ")}.`,
    };
  }

  const approval = await applySellerGuildStaffTransition(getOrderStaffReadClient(), {
    actorId: me.id,
    operation: "APPROVE_GUILD_MEMBER",
    verificationId,
    adminOverride,
  });
  if (!approval?.applied || !approval.auditId) {
    return { ok: false, error: "Application changed while approving. Refresh and try again." };
  }

  await createNotification({
    userId: verification.sellerProfile.userId,
    type: "VERIFICATION_APPROVED",
    title: "You're a Guild Member",
    body: "Your Guild Member badge is now live on your profile",
    link: publicSellerPath(verification.sellerProfile.id, verification.sellerProfile.displayName),
    dedupScope: `guild-member-approve:${verificationId}`,
    sourceType: NOTIFICATION_SOURCE_TYPES.GUILD_ADMIN_ACTION,
    sourceId: approval.auditId,
  });

  const emailRecipient = await userEmailDeliveryRecipient(prisma, {
    userId: verification.sellerProfile.userId,
    preferenceKey: "EMAIL_VERIFICATION_APPROVED",
  });
  if (emailRecipient) {
    try {
      await sendVerificationApproved({
        seller: {
          displayName: verification.sellerProfile.displayName,
          email: emailRecipient.email,
        },
        profileId: verification.sellerProfile.id,
      });
    } catch (error) {
      captureVerificationEmailFailure(error, "admin_verification_email", {
        verificationId,
        sellerProfileId: verification.sellerProfile.id,
      });
    }
  }

  revalidatePath("/admin/verification");
  return { ok: true };
}

async function rejectGuildMember(_prevState: unknown, formData: FormData): Promise<ActionState> {
  "use server";
  const me = await requireStaff();
  const verificationId = String(formData.get("verificationId") ?? "");
  const reviewNotes = truncateText(sanitizeText(String(formData.get("reviewNotes") ?? "")), 2000) || null;
  if (!reviewNotes || reviewNotes.length < 3) {
    return { ok: false, error: "Add a specific rejection reason of at least 3 characters." };
  }

  const rejection = await applySellerGuildStaffTransition(getOrderStaffReadClient(), {
    actorId: me.id,
    operation: "REJECT_GUILD_MEMBER",
    verificationId,
    reviewNotes,
  });
  if (
    !rejection?.applied
    || !rejection.auditId
    || !rejection.sellerProfileId
    || !rejection.sellerUserId
    || !rejection.sellerDisplayName
  ) return { ok: false, error: "Application changed while rejecting. Refresh and try again." };

  await createNotification({
    userId: rejection.sellerUserId,
    type: "VERIFICATION_REJECTED",
    title: "Guild Member application update",
    body: reviewNotes ?? "Please review your application",
    link: "/dashboard/verification",
    dedupScope: `guild-member-reject:${verificationId}`,
    sourceType: NOTIFICATION_SOURCE_TYPES.GUILD_ADMIN_ACTION,
    sourceId: rejection.auditId,
  });

  const emailRecipient = await userEmailDeliveryRecipient(prisma, {
    userId: rejection.sellerUserId,
    preferenceKey: "EMAIL_VERIFICATION_REJECTED",
  });
  if (emailRecipient) {
    try {
      await sendVerificationRejected({
        seller: {
          displayName: rejection.sellerDisplayName,
          email: emailRecipient.email,
        },
        notes: reviewNotes,
      });
    } catch (error) {
      captureVerificationEmailFailure(error, "admin_verification_email", {
        verificationId,
        sellerProfileId: rejection.sellerProfileId,
      });
    }
  }

  revalidatePath("/admin/verification");
  return { ok: true };
}

function confirmedRevocationTarget(formData: FormData, level: "Member" | "Master") {
  const targets = formData.getAll("sellerProfileId");
  const confirmations = formData.getAll("confirmRevocation");
  const id = targets[0];
  if (targets.length !== 1 || typeof id !== "string" || !id.trim()) return null;
  if (confirmations.length !== 1 || confirmations[0] !== `${level}:${id}`) return null;
  return id;
}

function GuildRevocationFields({
  seller,
  level,
}: {
  seller: { id: string; displayName: string };
  level: "Member" | "Master";
}) {
  return (
    <div className="max-w-xs space-y-2">
      <input type="hidden" name="sellerProfileId" value={seller.id} />
      <label className="flex min-h-11 cursor-pointer items-start gap-2 text-sm">
        <input
          type="checkbox"
          name="confirmRevocation"
          value={`${level}:${seller.id}`}
          required
          autoComplete="off"
          className="mt-0.5 size-4 shrink-0"
        />
        <span className="[overflow-wrap:anywhere]">
          {level === "Master" ? (
            <>Change <bdi>{seller.displayName}</bdi> from Guild Master to Guild Member.</>
          ) : (
            <>Remove the Guild Member badge from <bdi>{seller.displayName}</bdi>.</>
          )}{" "}
          The maker may receive an email.
        </span>
      </label>
      <SubmitButton pendingLabel="Revoking..." className="btn btn-danger btn-sm disabled:cursor-not-allowed">
        Revoke Guild {level}
      </SubmitButton>
    </div>
  );
}

async function revokeMember(_prevState: unknown, formData: FormData): Promise<ActionState> {
  "use server";
  const me = await requireStaff();
  const sellerProfileId = confirmedRevocationTarget(formData, "Member");
  if (!sellerProfileId) return { ok: false, error: "Confirm this badge change for the selected maker." };

  const revocation = await applySellerGuildStaffTransition(getOrderStaffReadClient(), {
    actorId: me.id,
    operation: "REVOKE_GUILD_MEMBER",
    sellerProfileId,
  });
  if (!revocation?.applied || !revocation.auditId) {
    return { ok: false, error: "Guild Member badge was already changed. Refresh this page." };
  }

  if (revocation.sellerUserId) {
    await createNotification({
      userId: revocation.sellerUserId,
      type: "VERIFICATION_REJECTED",
      title: "Guild Member badge revoked",
      body: "Your Guild Member badge was revoked by Grainline staff.",
      link: "/dashboard/verification",
      dedupScope: `guild-member-revoke:${sellerProfileId}`,
      sourceType: NOTIFICATION_SOURCE_TYPES.GUILD_ADMIN_ACTION,
      sourceId: revocation.auditId,
    });
  }
  const emailRecipient = revocation.sellerUserId
    ? await userEmailDeliveryRecipient(prisma, {
        userId: revocation.sellerUserId,
        preferenceKey: "EMAIL_VERIFICATION_REJECTED",
      })
    : null;
  if (emailRecipient && revocation.sellerDisplayName) {
    try {
      await sendGuildMemberRevokedEmail({
        seller: { displayName: revocation.sellerDisplayName, email: emailRecipient.email },
        reason: "Grainline staff removed this badge after reviewing your shop. If you have questions, contact support@thegrainline.com.",
      });
    } catch (error) {
      captureVerificationEmailFailure(error, "admin_verification_email", {
        sellerProfileId,
        verificationId: null,
      });
    }
  }

  revalidatePath("/admin/verification");
  return { ok: true };
}

// ── Guild Master actions ─────────────────────────────────────────────────────
async function approveGuildMaster(_prevState: unknown, formData: FormData): Promise<ActionState> {
  "use server";
  const me = await requireStaff();
  const verificationId = String(formData.get("verificationId") ?? "");

  const verification = await sellerProfileStaffVerificationTarget(getOrderStaffReadClient(), {
    actorId: me.id,
    verificationId,
  });
  if (!verification) return { ok: false, error: "Application was not found. Refresh and try again." };
  if (verification.status !== "GUILD_MASTER_PENDING") {
    return { ok: false, error: "Application is no longer pending. Refresh this page." };
  }
  if (!verification.sellerProfile.ownerAccountActive) {
    return { ok: false, error: "This seller account is suspended or deleted. Resolve the account state before approval." };
  }

  let metrics: SellerMetricsResult;
  try {
    // A new case, refund or review can change eligibility while the preview is cached.
    metrics = await calculateSellerMetrics(verification.sellerProfileId);
  } catch (error) {
    Sentry.captureException(error, {
      level: "warning",
      tags: { source: "admin_guild_master_metrics_refresh" },
      extra: { verificationId, sellerProfileId: verification.sellerProfileId },
    });
    return {
      ok: false,
      error: "Guild metrics could not be refreshed. No approval was recorded; try again shortly.",
    };
  }
  const criteria = meetsGuildMasterRequirements(metrics);
  if (!criteria.allMet) {
    await logAdminAction({
      adminId: me.id,
      action: "APPROVE_GUILD_MASTER_BLOCKED",
      targetType: "SELLER_PROFILE",
      targetId: verification.sellerProfileId,
      reason: "Server-side Guild Master metrics check failed",
      metadata: { metrics, criteria },
    });
    return {
      ok: false,
      error: `Approval blocked: ${guildMasterFailureDetails(metrics, criteria).join("; ")}.`,
    };
  }

  const approval = await applySellerGuildStaffTransition(getOrderStaffReadClient(), {
    actorId: me.id,
    operation: "APPROVE_GUILD_MASTER",
    verificationId,
  });
  if (!approval?.applied || !approval.auditId) {
    return { ok: false, error: "Application changed while approving. Refresh and try again." };
  }

  await createNotification({
    userId: verification.sellerProfile.userId,
    type: "VERIFICATION_APPROVED",
    title: "You're a Guild Master",
    body: "Your Guild Master badge is now live on your profile",
    link: publicSellerPath(verification.sellerProfile.id, verification.sellerProfile.displayName),
    dedupScope: `guild-master-approve:${verificationId}`,
    sourceType: NOTIFICATION_SOURCE_TYPES.GUILD_ADMIN_ACTION,
    sourceId: approval.auditId,
  });

  const emailRecipient = await userEmailDeliveryRecipient(prisma, {
    userId: verification.sellerProfile.userId,
    preferenceKey: "EMAIL_VERIFICATION_APPROVED",
  });
  if (emailRecipient) {
    try {
      await sendVerificationApproved({
        seller: {
          displayName: verification.sellerProfile.displayName,
          email: emailRecipient.email,
        },
        profileId: verification.sellerProfile.id,
        level: "GUILD_MASTER",
      });
    } catch (error) {
      captureVerificationEmailFailure(error, "admin_verification_email", {
        verificationId,
        sellerProfileId: verification.sellerProfile.id,
      });
    }
  }

  revalidatePath("/admin/verification");
  return { ok: true };
}

async function rejectGuildMaster(_prevState: unknown, formData: FormData): Promise<ActionState> {
  "use server";
  const me = await requireStaff();
  const verificationId = String(formData.get("verificationId") ?? "");
  const reviewNotes = truncateText(sanitizeText(String(formData.get("reviewNotes") ?? "")), 2000) || null;
  if (!reviewNotes || reviewNotes.length < 3) {
    return { ok: false, error: "Add a specific rejection reason of at least 3 characters." };
  }

  const rejection = await applySellerGuildStaffTransition(getOrderStaffReadClient(), {
    actorId: me.id,
    operation: "REJECT_GUILD_MASTER",
    verificationId,
    reviewNotes,
  });
  if (
    !rejection?.applied
    || !rejection.auditId
    || !rejection.sellerProfileId
    || !rejection.sellerUserId
    || !rejection.sellerDisplayName
  ) return { ok: false, error: "Application changed while rejecting. Refresh and try again." };

  await createNotification({
    userId: rejection.sellerUserId,
    type: "VERIFICATION_REJECTED",
    title: "Guild Master application update",
    body: reviewNotes ?? "Please review your application",
    link: "/dashboard/verification",
    dedupScope: `guild-master-reject:${verificationId}`,
    sourceType: NOTIFICATION_SOURCE_TYPES.GUILD_ADMIN_ACTION,
    sourceId: rejection.auditId,
  });

  const emailRecipient = await userEmailDeliveryRecipient(prisma, {
    userId: rejection.sellerUserId,
    preferenceKey: "EMAIL_VERIFICATION_REJECTED",
  });
  if (emailRecipient) {
    try {
      await sendVerificationRejected({
        seller: { displayName: rejection.sellerDisplayName, email: emailRecipient.email },
        notes: reviewNotes,
        level: "GUILD_MASTER",
      });
    } catch (error) {
      captureVerificationEmailFailure(error, "admin_verification_email", {
        verificationId,
        sellerProfileId: rejection.sellerProfileId,
      });
    }
  }

  revalidatePath("/admin/verification");
  return { ok: true };
}

async function revokeMaster(_prevState: unknown, formData: FormData): Promise<ActionState> {
  "use server";
  const me = await requireStaff();
  const sellerProfileId = confirmedRevocationTarget(formData, "Master");
  if (!sellerProfileId) return { ok: false, error: "Confirm this badge change for the selected maker." };

  const revocation = await applySellerGuildStaffTransition(getOrderStaffReadClient(), {
    actorId: me.id,
    operation: "REVOKE_GUILD_MASTER",
    sellerProfileId,
  });
  if (!revocation?.applied || !revocation.auditId) {
    return { ok: false, error: "Guild Master badge was already changed. Refresh this page." };
  }

  if (revocation.sellerUserId) {
    await createNotification({
      userId: revocation.sellerUserId,
      type: "VERIFICATION_REJECTED",
      title: "Guild Master badge revoked",
      body: "Your Guild Master badge was revoked. Your Guild Member badge remains active.",
      link: "/dashboard/verification",
      dedupScope: `guild-master-revoke:${sellerProfileId}`,
      sourceType: NOTIFICATION_SOURCE_TYPES.GUILD_ADMIN_ACTION,
      sourceId: revocation.auditId,
    });
  }
  const emailRecipient = revocation.sellerUserId
    ? await userEmailDeliveryRecipient(prisma, {
        userId: revocation.sellerUserId,
        preferenceKey: "EMAIL_VERIFICATION_REJECTED",
      })
    : null;
  if (emailRecipient && revocation.sellerDisplayName) {
    try {
      await sendGuildMasterRevokedEmail({
        seller: { displayName: revocation.sellerDisplayName, email: emailRecipient.email },
        byStaff: true,
      });
    } catch (error) {
      captureVerificationEmailFailure(error, "admin_verification_email", {
        sellerProfileId,
        verificationId: null,
      });
    }
  }

  revalidatePath("/admin/verification");
  return { ok: true };
}

async function reinstateGuildMember(_prevState: unknown, formData: FormData): Promise<ActionState> {
  "use server";
  const me = await requireAdminOnly();
  const sellerProfileId = String(formData.get("sellerProfileId") ?? "");
  if (!sellerProfileId) return { ok: false, error: "Seller profile is missing. Refresh and try again." };

  const reinstatement = await applySellerGuildStaffTransition(getOrderStaffReadClient(), {
    actorId: me.id,
    operation: "REINSTATE_GUILD_MEMBER",
    sellerProfileId,
  });
  if (
    !reinstatement?.applied
    || !reinstatement.auditId
    || !reinstatement.sellerUserId
    || !reinstatement.sellerDisplayName
  ) {
    return {
      ok: false,
      error: "Guild Member badge could not be reinstated. Confirm the seller is active, has 5 active public listings, and has no unresolved case older than 90 days.",
    };
  }

  await createNotification({
    userId: reinstatement.sellerUserId,
    type: "VERIFICATION_APPROVED",
    title: "Guild Member badge reinstated",
    body: "Your Guild Member badge is live again on your profile.",
    link: publicSellerPath(sellerProfileId, reinstatement.sellerDisplayName),
    dedupScope: `guild-member-reinstate:${sellerProfileId}`,
    sourceType: NOTIFICATION_SOURCE_TYPES.GUILD_ADMIN_ACTION,
    sourceId: reinstatement.auditId,
  });

  const emailRecipient = await userEmailDeliveryRecipient(prisma, {
    userId: reinstatement.sellerUserId,
    preferenceKey: "EMAIL_VERIFICATION_APPROVED",
  });
  if (emailRecipient) {
    try {
      await sendVerificationApproved({
        seller: { displayName: reinstatement.sellerDisplayName, email: emailRecipient.email },
        profileId: sellerProfileId,
        level: "GUILD_MEMBER",
        reinstated: true,
      });
    } catch (error) {
      captureVerificationEmailFailure(error, "admin_verification_email", {
        sellerProfileId,
        verificationId: null,
      });
    }
  }

  revalidatePath("/admin/verification");
  return { ok: true };
}

async function featureMaker(sellerProfileId: string): Promise<{ applied: boolean }> {
  "use server";
  const me = await requireAdminOnly();
  const result = await applySellerStaffFeatureTransition(getOrderStaffReadClient(), {
    actorId: me.id,
    sellerProfileId,
    operation: "FEATURE",
  });
  if (!result?.applied) return { applied: false };

  revalidatePath("/admin/verification");
  revalidatePath("/");
  revalidateTag("home-featured-maker", "max");
  return { applied: true };
}

async function unfeatureMaker(sellerProfileId: string): Promise<{ applied: boolean }> {
  "use server";
  const me = await requireAdminOnly();
  const result = await applySellerStaffFeatureTransition(getOrderStaffReadClient(), {
    actorId: me.id,
    sellerProfileId,
    operation: "UNFEATURE",
  });
  if (!result?.applied) return { applied: false };

  revalidatePath("/admin/verification");
  revalidatePath("/");
  revalidateTag("home-featured-maker", "max");
  return { applied: true };
}

// ── Page ────────────────────────────────────────────────────────────────────
export default async function AdminVerificationPage({
  searchParams,
}: {
  searchParams: Promise<{ queue?: string; cursorAt?: string; cursorId?: string }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const cursor = parseStaffCursor(await searchParams);
  const staffClient = getOrderStaffReadClient();
  const rosterCursor = (queue: StaffQueueKey) => cursor?.queue === queue
    ? { cursorApprovedAt: cursor.at, cursorId: cursor.id }
    : { cursorApprovedAt: null, cursorId: null };
  const pendingCursor = (queue: StaffQueueKey) => cursor?.queue === queue
    ? { cursorAppliedAt: cursor.at, cursorId: cursor.id }
    : { cursorAppliedAt: null, cursorId: null };
  const [
    memberPendingCount,
    memberPendingSourcePage,
    masterPendingCount,
    masterPendingPage,
    memberActiveCount,
    memberActivePage,
    masterActiveCount,
    masterActivePage,
    revokedMemberCount,
    revokedMemberPage,
    featuredCount,
    featuredNow,
  ] = await Promise.all([
    makerVerificationStaffPendingCount(staffClient, staff.id),
    makerVerificationStaffPendingPage(staffClient, {
      actorId: staff.id,
      take: STAFF_FETCH_SIZE,
      ...pendingCursor("member-pending"),
    }),
    sellerGuildStaffMasterPendingCount(staffClient, staff.id),
    sellerGuildStaffMasterPendingPage(staffClient, {
      actorId: staff.id,
      take: STAFF_FETCH_SIZE,
      ...pendingCursor("master-pending"),
    }),
    sellerGuildStaffRosterCount(staffClient, { actorId: staff.id, cohort: "GUILD_MEMBER" }),
    sellerGuildStaffRosterPage(staffClient, {
      actorId: staff.id,
      cohort: "GUILD_MEMBER",
      take: STAFF_FETCH_SIZE,
      ...rosterCursor("member-active"),
    }),
    sellerGuildStaffRosterCount(staffClient, { actorId: staff.id, cohort: "GUILD_MASTER" }),
    sellerGuildStaffRosterPage(staffClient, {
      actorId: staff.id,
      cohort: "GUILD_MASTER",
      take: STAFF_FETCH_SIZE,
      ...rosterCursor("master-active"),
    }),
    sellerGuildStaffRosterCount(staffClient, { actorId: staff.id, cohort: "REVOKED_MEMBER" }),
    sellerGuildStaffRosterPage(staffClient, {
      actorId: staff.id,
      cohort: "REVOKED_MEMBER",
      take: STAFF_FETCH_SIZE,
      ...rosterCursor("revoked"),
    }),
    sellerGuildStaffRosterCount(staffClient, { actorId: staff.id, cohort: "FEATURED" }),
    sellerGuildStaffRosterPage(staffClient, {
      actorId: staff.id,
      cohort: "FEATURED",
      take: 100,
    }),
  ]);
  const memberPendingSource = memberPendingSourcePage.slice(0, STAFF_PAGE_SIZE);
  const masterPending = masterPendingPage.slice(0, STAFF_PAGE_SIZE);
  const memberActive = memberActivePage.slice(0, STAFF_PAGE_SIZE);
  const masterActive = masterActivePage.slice(0, STAFF_PAGE_SIZE);
  const revokedMembers = revokedMemberPage.slice(0, STAFF_PAGE_SIZE);
  const memberTargets = await sellerProfileStaffReportTargets(staffClient, {
    actorId: staff.id,
    sellerProfileIds: memberPendingSource.map((verification) => verification.sellerProfileId),
  });
  const memberTargetById = new Map(memberTargets.map((target) => [target.id, target]));
  const memberPending = memberPendingSource.map((verification) => {
    const sellerProfile = memberTargetById.get(verification.sellerProfileId);
    if (!sellerProfile) {
      throw new Error("Guild Member staff projection omitted a pending seller");
    }
    return { ...verification, sellerProfile };
  });

  const masterMetricsMap = new Map<string, SellerMetricsResult>();
  for (const v of masterPending) {
    if (v.sellerProfile.sellerMetrics && isSellerMetricsFresh(v.sellerProfile.sellerMetrics)) {
      masterMetricsMap.set(v.id, cachedMetricsToResult(v.sellerProfile.id, v.sellerProfile.sellerMetrics));
    }
  }

  const featuredSlotsUsed = Math.min(featuredCount, 2);
  const lastMemberPending = memberPendingSource.at(-1) ?? null;
  const lastMasterPending = masterPending.at(-1) ?? null;
  const lastMemberActive = memberActive.at(-1) ?? null;
  const lastMasterActive = masterActive.at(-1) ?? null;
  const lastRevokedMember = revokedMembers.at(-1) ?? null;

  return (
    <div className="space-y-10">
      <div>
        <h1 className="font-display text-2xl font-semibold">Guild Verification</h1>
      </div>

      <section className="card-section p-5 bg-[#EFEAE0]">
        <div className="text-xs font-semibold uppercase tracking-wider text-amber-800 mb-2">
          Homepage spotlight ({featuredSlotsUsed} of 2 slots active)
        </div>
        {featuredNow.length === 0 ? (
          <p className="text-sm text-neutral-700">
            No makers currently featured. The homepage Featured Makers section is falling back to the weekly Guild rotation.
          </p>
        ) : (
          <ul className="space-y-1 text-sm text-neutral-800">
            {featuredNow.slice(0, 2).map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3">
                <span><a href={publicSellerPath(s.id, s.displayName)} className="font-semibold underline-offset-4 hover:underline">{s.displayName}</a> through {s.featuredUntil!.toLocaleDateString("en-US")}</span>
              </li>
            ))}
            {featuredCount > 2 && (
              <li className="text-xs text-amber-900 mt-2 italic">
                {featuredCount - 2} additional maker{featuredCount - 2 === 1 ? "" : "s"} marked featured but not visible: only the 2 most recently featured show on the homepage. Unfeature one of the above to free a slot.
              </li>
            )}
          </ul>
        )}
      </section>

      {/* ── Guild Member Applications ── */}
      <section id={staffQueueFragment("member-pending")} className="scroll-mt-[calc(var(--site-header-offset)+4rem)] space-y-4 md:scroll-mt-[calc(var(--site-header-offset)+0.75rem)]">
        <h2 className="text-lg font-semibold border-b border-neutral-100 pb-2">
          Guild Member Applications{" "}
          <span className="text-sm font-normal text-neutral-500">({memberPendingCount} pending)</span>
        </h2>

        {memberPending.length === 0 ? (
          <div className="card-section p-6 text-neutral-500 text-sm">
            {memberPendingCount === 0 ? "No pending Guild Member applications." : "No applications remain on this page."}
          </div>
        ) : (
          <div className="space-y-4">
            {memberPending.map((v) => (
              <div key={v.id} className="card-section p-4 sm:p-6 space-y-4">
                <div className="flex flex-col items-start gap-2 sm:flex-row sm:justify-between sm:gap-4">
                  <div>
                    <a href={publicSellerPath(v.sellerProfile.id, v.sellerProfile.displayName)} className="font-semibold text-base underline-offset-4 hover:underline">{v.sellerProfile.displayName}</a>
                    <div className="text-xs text-neutral-500 mt-0.5">
                      Applied {new Date(v.appliedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </div>
                  </div>
                  <a
                    href={publicSellerPath(v.sellerProfile.id, v.sellerProfile.displayName)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs underline text-neutral-500 hover:text-neutral-700 shrink-0"
                  >
                    View profile ↗
                  </a>
                </div>

                <div className="space-y-2 text-sm">
                  <div>
                    <span className="font-medium text-neutral-700">About their craft:</span>
                    <p className="text-neutral-600 mt-0.5 whitespace-pre-wrap">{v.craftDescription}</p>
                  </div>
                  <div className="flex gap-6">
                    <div>
                      <span className="font-medium text-neutral-700">Experience:</span>{" "}
                      <span className="text-neutral-600">{v.yearsExperience} year{v.yearsExperience !== 1 ? "s" : ""}</span>
                    </div>
                    {v.portfolioUrl && (
                      <div>
                        <span className="font-medium text-neutral-700">Portfolio:</span>{" "}
                        <PortfolioUrlReviewLink url={v.portfolioUrl} />
                      </div>
                    )}
                  </div>
                </div>

                {/* ── Admin review checklist ── */}
                <div className="rounded-lg border border-neutral-100 bg-neutral-50 px-4 py-3 space-y-2">
                  <p className="text-xs font-semibold text-neutral-600 uppercase tracking-wide">Admin Review Checklist</p>
                  <ul className="text-xs text-neutral-600 space-y-1">
                    {[
                      "Profile photo uploaded",
                      "Bio written (not placeholder text)",
                      "At least 5 active listings with real photos",
                      "Shop policies filled out",
                      "No suspicious activity or red flags",
                      "Craft description sounds authentic",
                      "Portfolio URL checked (if provided)",
                      "Sales requirement met or admin override applied",
                    ].map((item) => (
                      <li key={item} className="flex items-center gap-1.5">
                        <span className="text-neutral-300">□</span>
                        {item}
                      </li>
                    ))}
                  </ul>
                  <label className="flex items-start gap-2 border-t border-neutral-200 pt-2 text-xs font-medium text-neutral-800">
                    <input
                      type="checkbox"
                      name="checklistConfirmed"
                      required
                      form={`approve-member-${v.id}`}
                      className="mt-0.5 accent-green-700"
                    />
                    I reviewed every checklist item above for this seller.
                  </label>
                </div>

                <div className="flex flex-wrap items-start gap-3 pt-2 border-t border-neutral-100">
                  <ActionForm id={`approve-member-${v.id}`} action={approveGuildMember} className="flex flex-col gap-2">
                    <input type="hidden" name="verificationId" value={v.id} />
                    {staff.role === "ADMIN" && (
                      <div className="flex items-center gap-2 text-xs text-neutral-600">
                        <input
                          type="checkbox"
                          name="adminOverride"
                          id={`override-${v.id}`}
                          className="accent-amber-700"
                        />
                        <label htmlFor={`override-${v.id}`} className="cursor-pointer select-none">
                          Override $250 sales requirement{" "}
                          <span className="text-neutral-500">(for trusted early sellers you know personally)</span>
                        </label>
                      </div>
                    )}
                    <SubmitButton className="btn btn-success-solid btn-sm disabled:cursor-not-allowed self-start">
                      Approve Guild Member
                    </SubmitButton>
                  </ActionForm>
                  <ActionForm
                    action={rejectGuildMember}
                    className="flex w-full flex-col items-start gap-2 sm:w-auto sm:flex-row sm:flex-wrap"
                    preventEnterSubmit
                    preserveOnError
                  >
                    <input type="hidden" name="verificationId" value={v.id} />
                    <textarea
                      name="reviewNotes"
                      rows={2}
                      required
                      minLength={3}
                      maxLength={2000}
                      placeholder="Required rejection reason"
                      className="w-full rounded-lg border px-3 py-2 text-sm sm:w-72"
                    />
                    <SubmitButton pendingLabel="Rejecting..." className="btn btn-danger btn-sm disabled:cursor-not-allowed">
                      Reject
                    </SubmitButton>
                  </ActionForm>
                </div>
              </div>
            ))}
          </div>
        )}
        <StaffPager
          queue="member-pending"
          cursor={cursor}
          hasNext={memberPendingSourcePage.length > STAFF_PAGE_SIZE}
          nextAt={lastMemberPending?.appliedAt ?? null}
          nextId={lastMemberPending?.id ?? null}
        />
      </section>

      {/* ── Guild Master Applications ── */}
      <section id={staffQueueFragment("master-pending")} className="scroll-mt-[calc(var(--site-header-offset)+4rem)] space-y-4 md:scroll-mt-[calc(var(--site-header-offset)+0.75rem)]">
        <h2 className="text-lg font-semibold border-b border-neutral-100 pb-2">
          Guild Master Applications{" "}
          <span className="text-sm font-normal text-neutral-500">({masterPendingCount} pending)</span>
        </h2>

        {masterPending.length === 0 ? (
          <div className="card-section p-6 text-neutral-500 text-sm">
            {masterPendingCount === 0 ? "No pending Guild Master applications." : "No applications remain on this page."}
          </div>
        ) : (
          <div className="space-y-4">
            {masterPending.map((v) => {
              const m = masterMetricsMap.get(v.id);
              const mc = m ? meetsGuildMasterRequirements(m) : null;
              return (
              <div key={v.id} className="card-section p-4 sm:p-6 space-y-4">
                <div className="flex flex-col items-start gap-2 sm:flex-row sm:justify-between sm:gap-4">
                  <div>
                    <a href={publicSellerPath(v.sellerProfile.id, v.sellerProfile.displayName)} className="font-semibold text-base underline-offset-4 hover:underline">{v.sellerProfile.displayName}</a>
                    <div className="text-xs text-neutral-500 mt-0.5">
                      Applied{" "}
                      {v.sellerProfile.guildMasterAppliedAt
                        ? new Date(v.sellerProfile.guildMasterAppliedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
                        : "—"}
                    </div>
                  </div>
                  <a
                    href={publicSellerPath(v.sellerProfile.id, v.sellerProfile.displayName)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs underline text-neutral-500 hover:text-neutral-700 shrink-0"
                  >
                    View profile ↗
                  </a>
                </div>

                <div className="space-y-2 text-sm">
                  <div>
                    <span className="font-medium text-neutral-700">Business narrative:</span>
                    <p className="text-neutral-600 mt-0.5 whitespace-pre-wrap">
                      {v.guildMasterCraftBusiness ?? v.craftDescription}
                    </p>
                  </div>
                  {v.portfolioUrl && (
                    <div>
                      <span className="font-medium text-neutral-700">Portfolio:</span>{" "}
                      <PortfolioUrlReviewLink url={v.portfolioUrl} />
                    </div>
                  )}
                </div>

                {/* ── Cached metrics dashboard ── */}
                {m && mc ? (
                  <div className="rounded-lg border border-indigo-100 bg-indigo-50 px-4 py-3 space-y-2">
                    <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-xs font-semibold text-indigo-800 uppercase tracking-wide">Cached Metrics</p>
                      {mc.allMet
                        ? <span className="text-xs text-green-700 font-medium">✓ All requirements met</span>
                        : <span className="text-xs text-amber-700 font-medium">⚠ Some requirements not met</span>}
                    </div>
                    <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
                      {[
                        { label: "Avg Rating", value: `${floorMetric(m.averageRating)} ★`, req: `≥${GUILD_MASTER_REQUIREMENTS.averageRating}`, met: mc.ratingMet },
                        { label: "Reviews", value: String(m.reviewCount), req: `≥${GUILD_MASTER_REQUIREMENTS.reviewCount}`, met: mc.reviewsMet },
                        { label: "On-Time Shipping", value: `${floorMetric(m.onTimeShippingRate * 100)}%`, req: `≥${GUILD_MASTER_REQUIREMENTS.onTimeShippingRate * 100}%`, met: mc.shippingMet },
                        { label: "Response Rate", value: `${floorMetric(m.responseRate * 100)}%`, req: `≥${GUILD_MASTER_REQUIREMENTS.responseRate * 100}%`, met: mc.responseMet },
                        { label: "Account Age", value: `${m.accountAgeDays}d`, req: `≥${GUILD_MASTER_REQUIREMENTS.accountAgeDays}d`, met: mc.ageMet },
                        { label: "Total Sales", value: formatUsd(m.totalSalesCents), req: "≥$1,000", met: mc.salesMet },
                        { label: "Open Cases", value: String(m.activeCaseCount), req: "0", met: mc.casesMet },
                        { label: "Orders", value: String(m.completedOrderCount), req: "—", met: true },
                      ].map(({ label, value, req, met }) => (
                        <div key={label} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className={met ? "text-green-600" : "text-red-500"}>{met ? "✓" : "✗"}</span>
                          <span className="text-indigo-900 font-medium">{label}:</span>
                          <span className={met ? "text-green-700" : "text-red-600"}>{value}</span>
                          <span className="text-indigo-400">({req})</span>
                        </div>
                      ))}
                    </div>
                    <p className="text-[10px] text-indigo-500 pt-1">
                      Metrics calculated <LocalDate date={m.calculatedAt} dateOnly /> · {m.periodMonths}-month period · preview shown for up to {Math.round(SELLER_METRICS_MAX_AGE_MS / (24 * 60 * 60 * 1000))} days. Approval checks current metrics again.
                    </p>
                  </div>
                ) : (
                  <div className="rounded-lg border border-amber-100 bg-amber-50 px-4 py-3 text-xs text-amber-800">
                    These numbers are out of date. Approving recalculates them first and refuses if the seller no longer qualifies.
                  </div>
                )}

                <div className="flex flex-wrap items-start gap-3 pt-2 border-t border-neutral-100">
                  <ActionForm action={approveGuildMaster}>
                    <input type="hidden" name="verificationId" value={v.id} />
                    <SubmitButton className="btn btn-success-solid btn-sm disabled:cursor-not-allowed">
                      Approve Guild Master
                    </SubmitButton>
                  </ActionForm>
                  <ActionForm
                    action={rejectGuildMaster}
                    className="flex w-full flex-col items-start gap-2 sm:w-auto sm:flex-row sm:flex-wrap"
                    preventEnterSubmit
                    preserveOnError
                  >
                    <input type="hidden" name="verificationId" value={v.id} />
                    <textarea
                      name="reviewNotes"
                      rows={2}
                      required
                      minLength={3}
                      maxLength={2000}
                      placeholder="Required rejection reason"
                      className="w-full rounded-lg border px-3 py-2 text-sm sm:w-72"
                    />
                    <SubmitButton pendingLabel="Rejecting..." className="btn btn-danger btn-sm disabled:cursor-not-allowed">
                      Reject
                    </SubmitButton>
                  </ActionForm>
                </div>
              </div>
              );
            })}
          </div>
        )}
        <StaffPager
          queue="master-pending"
          cursor={cursor}
          hasNext={masterPendingPage.length > STAFF_PAGE_SIZE}
          nextAt={lastMasterPending?.appliedAt ?? null}
          nextId={lastMasterPending?.id ?? null}
        />
      </section>

      {/* ── Active Guild Members (revocable) ── */}
      {memberActiveCount > 0 && (
        <section id={staffQueueFragment("member-active")} className="scroll-mt-[calc(var(--site-header-offset)+4rem)] space-y-4 md:scroll-mt-[calc(var(--site-header-offset)+0.75rem)]">
          <h2 className="text-lg font-semibold border-b border-neutral-100 pb-2 text-amber-800">
            Active Guild Members ({memberActiveCount})
          </h2>
          <div className="space-y-2">
            {memberActive.map((s) => (
              <div key={s.id} className="card-section flex flex-col items-start gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div>
                  <a href={publicSellerPath(s.id, s.displayName)} className="font-medium text-sm underline-offset-4 hover:underline">{s.displayName}</a>
                  {s.guildMemberApprovedAt && (
                    <div className="text-xs text-neutral-500">
                      Approved <LocalDate date={s.guildMemberApprovedAt} dateOnly />
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {staff.role === "ADMIN" && (
                    <FeatureMakerButton
                      sellerProfileId={s.id}
                      isFeatured={s.featuredUntil != null && s.featuredUntil > new Date()}
                      featureAction={featureMaker}
                      unfeatureAction={unfeatureMaker}
                    />
                  )}
                  <ActionForm action={revokeMember}>
                    <GuildRevocationFields seller={s} level="Member" />
                  </ActionForm>
                </div>
              </div>
            ))}
          </div>
          <StaffPager
            queue="member-active"
            cursor={cursor}
            hasNext={memberActivePage.length > STAFF_PAGE_SIZE}
            nextAt={lastMemberActive?.guildMemberApprovedAt ?? null}
            nextId={lastMemberActive?.id ?? null}
          />
        </section>
      )}

      {/* ── Active Guild Masters (revocable) ── */}
      {masterActiveCount > 0 && (
        <section id={staffQueueFragment("master-active")} className="scroll-mt-[calc(var(--site-header-offset)+4rem)] space-y-4 md:scroll-mt-[calc(var(--site-header-offset)+0.75rem)]">
          <h2 className="text-lg font-semibold border-b border-neutral-100 pb-2 text-indigo-800">
            Active Guild Masters ({masterActiveCount})
          </h2>
          <div className="space-y-2">
            {masterActive.map((s) => (
              <div key={s.id} className="card-section flex flex-col items-start gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div>
                  <a href={publicSellerPath(s.id, s.displayName)} className="font-medium text-sm underline-offset-4 hover:underline">{s.displayName}</a>
                  {s.guildMasterApprovedAt && (
                    <div className="text-xs text-neutral-500">
                      Approved <LocalDate date={s.guildMasterApprovedAt} dateOnly />
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {staff.role === "ADMIN" && (
                    <FeatureMakerButton
                      sellerProfileId={s.id}
                      isFeatured={s.featuredUntil != null && s.featuredUntil > new Date()}
                      featureAction={featureMaker}
                      unfeatureAction={unfeatureMaker}
                    />
                  )}
                  <ActionForm action={revokeMaster}>
                    <GuildRevocationFields seller={s} level="Master" />
                  </ActionForm>
                </div>
              </div>
            ))}
          </div>
          <StaffPager
            queue="master-active"
            cursor={cursor}
            hasNext={masterActivePage.length > STAFF_PAGE_SIZE}
            nextAt={lastMasterActive?.guildMasterApprovedAt ?? null}
            nextId={lastMasterActive?.id ?? null}
          />
        </section>
      )}
      {/* ── Revoked Guild Members (reinstateable) ── */}
      {revokedMemberCount > 0 && (
        <section id={staffQueueFragment("revoked")} className="scroll-mt-[calc(var(--site-header-offset)+4rem)] space-y-4 md:scroll-mt-[calc(var(--site-header-offset)+0.75rem)]">
          <h2 className="text-lg font-semibold border-b border-neutral-100 pb-2 text-neutral-600">
            Revoked Guild Members ({revokedMemberCount})
          </h2>
          <div className="space-y-2">
            {revokedMembers.map((s) => (
              <div key={s.id} className="card-section flex flex-col items-start gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div>
                  <a href={publicSellerPath(s.id, s.displayName)} className="font-medium text-sm underline-offset-4 hover:underline">{s.displayName}</a>
                  {s.guildMemberApprovedAt && (
                    <div className="text-xs text-neutral-500">
                      Was approved <LocalDate date={s.guildMemberApprovedAt} dateOnly />
                    </div>
                  )}
                </div>
                {staff.role === "ADMIN" ? (
                  <ActionForm action={reinstateGuildMember}>
                    <input type="hidden" name="sellerProfileId" value={s.id} />
                    <SubmitButton
                      pendingLabel="Reinstating..."
                      className="btn btn-success btn-sm disabled:cursor-not-allowed"
                    >
                      Reinstate
                    </SubmitButton>
                  </ActionForm>
                ) : (
                  <span className="text-xs text-neutral-500">An admin can reinstate</span>
                )}
              </div>
            ))}
          </div>
          <StaffPager
            queue="revoked"
            cursor={cursor}
            hasNext={revokedMemberPage.length > STAFF_PAGE_SIZE}
            nextAt={lastRevokedMember?.guildMemberApprovedAt ?? null}
            nextId={lastRevokedMember?.id ?? null}
          />
        </section>
      )}
    </div>
  );
}

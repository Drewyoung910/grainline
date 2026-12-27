import Link from "next/link";
// src/app/dashboard/verification/page.tsx
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ensureSeller, ensureSellerForAuthenticatedClerkId } from "@/lib/ensureSeller";
import GuildBadge from "@/components/GuildBadge";
import { Clock } from "@/components/icons";
import {
  calculateSellerMetrics,
  getFreshSellerMetrics,
  meetsGuildMasterRequirements,
  GUILD_MASTER_REQUIREMENTS,
  floorMetric,
} from "@/lib/metrics";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import { safeRateLimit, verificationApplyRatelimit } from "@/lib/ratelimit";
import {
  guildMasterApplicationBlockReason,
  guildMemberApplicationBlockReason,
} from "@/lib/guildApplicationState";
import { normalizePublicHttpsUrl } from "@/lib/urlValidation";
import { formatCurrencyCents } from "@/lib/money";
import { logServerError } from "@/lib/serverErrorLogger";
import type { Metadata } from "next";
import { getCaseSellerVerificationEligibility } from "@/lib/caseSellerAggregateAuthority";
import { getSellerVerificationOrderSales } from "@/lib/orderEligibilityAuthority";
import {
  sellerOwnerGuildApplicationState,
  sellerOwnerGuildDashboardState,
} from "@/lib/sellerOwnerPrivateAccess";
import {
  applyOwnerGuildMasterVerification,
  applyOwnerGuildMemberVerification,
} from "@/lib/makerVerificationAccess";
import { listingOwnerCounts } from "@/lib/listingOwnerAccess";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";
import ActionForm from "@/components/ActionForm";

export const metadata: Metadata = { robots: { index: false, follow: false } };

const SHOP_CHANGED = "Your shop changed. Reload this page before applying.";
const REQUIRED_LISTINGS = 5;
const REQUIRED_SALES_CENTS = 25000; // $250
const REQUIRED_ACCOUNT_DAYS = 30;
const GUILD_MASTER_PREVIEW_REQUIREMENTS = [
  "4.5+ star average rating",
  "25+ verified reviews",
  "95% on-time shipping",
  "90% message response rate",
  "6+ months on Grainline",
  "$1,000 in completed sales",
  "No open disputes",
];
const inputClass =
  "w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm";
const checkboxClass =
  "mt-0.5 h-4 w-4 rounded border-neutral-300 text-neutral-900 accent-[#2C1F1A] focus:ring-neutral-300";

async function getGuildMemberEligibility({
  sellerProfileId,
  sellerUserId,
  accountCreatedAt,
}: {
  sellerProfileId: string;
  sellerUserId: string;
  accountCreatedAt: Date | null | undefined;
}) {
  const [listingCount, totalSalesCents, caseCount] = await Promise.all([
    listingOwnerCounts(sellerUserId).then((counts) => counts.activePublicCount),
    getSellerVerificationOrderSales({
      actorUserId: sellerUserId,
      sellerProfileId,
    }).then((result) => {
      if (result == null) {
        throw new Error("Order seller verification authority denied seller access");
      }
      return result;
    }),
    getCaseSellerVerificationEligibility({
      actorUserId: sellerUserId,
      sellerProfileId,
    }).then((result) => {
      if (!result) {
        throw new Error("Case seller verification authority denied seller access");
      }
      return result.agedUnresolvedCount;
    }),
  ]);

  const accountAgeDays = accountCreatedAt
    ? Math.floor((Date.now() - new Date(accountCreatedAt).getTime()) / (1000 * 60 * 60 * 24))
    : 0;

  return {
    activeListings: listingCount,
    totalSalesCents,
    accountAgeDays,
    longCaseCount: caseCount,
    criteriaListingsMet: listingCount >= REQUIRED_LISTINGS,
    criteriaSalesMet: totalSalesCents >= REQUIRED_SALES_CENTS,
    criteriaAgeMet: accountAgeDays >= REQUIRED_ACCOUNT_DAYS,
    criteriaCasesMet: caseCount === 0,
  };
}

// A verification record can disagree with the active badge. Do not infer a decision.
function ApplicationHelp({ level }: { level: "Member" | "Master" }) {
  return (
    <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      You can’t start a Guild {level} application right now.{" "}
      <Link href="/support" className="font-medium underline">Contact support</Link> to check your verification record.
    </p>
  );
}

export default async function VerificationPage() {
  const { me, seller } = await ensureSeller();
  if (!seller) redirect("/sign-in");
  const displayedClerkId = me.clerkId;
  const displayedSellerId = seller.id;

  const fullSeller = await sellerOwnerGuildDashboardState(
    seller.id,
    seller.userId,
  );
  if (!fullSeller) redirect("/sign-in");

  const verification = fullSeller.makerVerification;
  const guildLevel = fullSeller.guildLevel;

  // ── Section A state ────────────────────────────────────────────────────────
  const isMemberActive = guildLevel === "GUILD_MEMBER" || guildLevel === "GUILD_MASTER";
  const isMemberPending = !isMemberActive && verification?.status === "PENDING";
  const isMemberRejected = !isMemberActive && !isMemberPending && verification?.status === "REJECTED";
  const memberApplicationBlockReason = guildMemberApplicationBlockReason({
    guildLevel,
    verificationStatus: verification?.status,
    reviewedAt: verification?.reviewedAt,
  });

  // ── Section B state (only relevant if at least GUILD_MEMBER) ──────────────
  const showSectionB = isMemberActive;
  const isMasterActive = guildLevel === "GUILD_MASTER";
  const isMasterPending = !isMasterActive && verification?.status === "GUILD_MASTER_PENDING";
  const isMasterRejected =
    !isMasterActive && !isMasterPending && verification?.status === "GUILD_MASTER_REJECTED";
  const masterApplicationBlockReason = guildMasterApplicationBlockReason({
    guildLevel,
    verificationStatus: verification?.status,
    reviewedAt: verification?.reviewedAt,
  });

  // ── Guild Master metrics (only fetch when section B is visible) ───────────
  let masterMetrics = null;
  let masterCriteria = null;
  // A failed read is not the same as unmet requirements: say so, rather
  // than showing the plain list as if this maker simply can't apply yet.
  let masterMetricsFailed = false;
  if (showSectionB && !isMasterActive) {
    try {
      masterMetrics = await getFreshSellerMetrics(seller.id);
      masterCriteria = meetsGuildMasterRequirements(masterMetrics);
    } catch (error) {
      masterMetricsFailed = true;
      logServerError(error, { source: "guild_master_metrics_read", extra: { sellerProfileId: seller.id } });
    }
  }

  // ── Eligibility criteria (only needed when not already active/pending) ────
  let activeListings = 0;
  let totalSalesCents = 0;
  let accountAgeDays = 0;
  let longCaseCount = 0;
  let profileComplete = false;

  if (!isMemberActive && !isMemberPending) {
    const eligibility = await getGuildMemberEligibility({
      sellerProfileId: seller.id,
      sellerUserId: fullSeller.userId,
      accountCreatedAt: me.createdAt,
    });
    activeListings = eligibility.activeListings;
    totalSalesCents = eligibility.totalSalesCents;
    longCaseCount = eligibility.longCaseCount;
    accountAgeDays = eligibility.accountAgeDays;
    profileComplete =
      !!(fullSeller.bio?.trim()) &&
      !!fullSeller.avatarImageUrl &&
      !!(fullSeller.returnPolicy || fullSeller.customOrderPolicy || fullSeller.shippingPolicy);
  }

  const criteriaListingsMet = activeListings >= REQUIRED_LISTINGS;
  const criteriaSalesMet = totalSalesCents >= REQUIRED_SALES_CENTS;
  const criteriaAgeMet = accountAgeDays >= REQUIRED_ACCOUNT_DAYS;
  const criteriaCasesMet = longCaseCount === 0;
  const allCriteriaMet = criteriaListingsMet && criteriaSalesMet && criteriaAgeMet && criteriaCasesMet;

  // ── Server actions ─────────────────────────────────────────────────────────
  async function applyForGuildMember(_prevState: unknown, formData: FormData): Promise<{ ok: boolean; error?: string }> {
    "use server";
    const { userId } = await auth();
    if (!userId) redirect("/sign-in?redirect_url=/dashboard/verification");
    if (userId !== displayedClerkId) return { ok: false, error: SHOP_CHANGED };
    const { success } = await safeRateLimit(verificationApplyRatelimit, userId);
    if (!success) return { ok: false, error: "Too many applications right now. Try again in a little while." };
    const { me: actor, seller: s } = await ensureSellerForAuthenticatedClerkId(userId);
    if (s.id !== displayedSellerId) return { ok: false, error: SHOP_CHANGED };
    const craftDescription = truncateText(sanitizeText(String(formData.get("craftDescription") ?? "")), 500);
    const yearsExperience = parseInt(String(formData.get("yearsExperience") ?? "0"), 10);
    const portfolioRaw = String(formData.get("portfolioUrl") ?? "").trim();
    const portfolioUrl = portfolioRaw ? normalizePublicHttpsUrl(portfolioRaw) : null;
    const confirmHandmade = formData.get("confirmHandmade") === "on";
    if (!craftDescription) return { ok: false, error: "Tell us about your craft." };
    if (!Number.isFinite(yearsExperience) || yearsExperience < 0 || yearsExperience > 100) {
      return { ok: false, error: "Enter your years of experience as a number from 0 to 100." };
    }
    if (!confirmHandmade) return { ok: false, error: "Confirm that your pieces are handmade to apply." };
    if (portfolioRaw && !portfolioUrl) return { ok: false, error: "Use a full https:// link for your portfolio (for example https://instagram.com/yourshop)." };

    const current = await sellerOwnerGuildApplicationState(s.id, s.userId);
    if (
      !current ||
      guildMemberApplicationBlockReason({
        guildLevel: current.guildLevel,
        verificationStatus: current.makerVerification?.status,
        reviewedAt: current.makerVerification?.reviewedAt,
      })
    ) {
      redirect("/dashboard/verification");
    }
    const eligibility = await getGuildMemberEligibility({
      sellerProfileId: s.id,
      sellerUserId: current.userId,
      accountCreatedAt: actor.createdAt,
    });
    if (!(eligibility.criteriaListingsMet && eligibility.criteriaSalesMet && eligibility.criteriaAgeMet && eligibility.criteriaCasesMet)) {
      redirect("/dashboard/verification");
    }

    const result = await applyOwnerGuildMemberVerification(actor.id, {
      craftDescription,
      yearsExperience,
      portfolioUrl,
      confirmedHandmade: confirmHandmade,
    });
    if (!result.applied) redirect("/dashboard/verification");

    redirect("/dashboard/verification");
  }

  async function applyForGuildMaster(_prevState: unknown, formData: FormData): Promise<{ ok: boolean; error?: string }> {
    "use server";
    const { userId } = await auth();
    if (!userId) redirect("/sign-in?redirect_url=/dashboard/verification");
    if (userId !== displayedClerkId) return { ok: false, error: SHOP_CHANGED };
    const { success } = await safeRateLimit(verificationApplyRatelimit, userId);
    if (!success) return { ok: false, error: "Too many applications right now. Try again in a little while." };
    const { seller: s } = await ensureSellerForAuthenticatedClerkId(userId);
    if (s.id !== displayedSellerId) return { ok: false, error: SHOP_CHANGED };
    const craftBusiness = truncateText(sanitizeText(String(formData.get("craftBusiness") ?? "")), 500);
    const portfolioRaw = String(formData.get("portfolioUrl") ?? "").trim();
    const portfolioUrl = portfolioRaw ? normalizePublicHttpsUrl(portfolioRaw) : null;
    const confirmStandards = formData.get("confirmStandards") === "on";
    if (!craftBusiness) return { ok: false, error: "Tell us about your craft business." };
    if (!confirmStandards) return { ok: false, error: "Confirm the Guild Master standards to apply." };
    if (portfolioRaw && !portfolioUrl) return { ok: false, error: "Use a full https:// link for your portfolio (for example https://instagram.com/yourshop)." };

    const current = await sellerOwnerGuildApplicationState(s.id, s.userId);
    if (
      !current ||
      guildMasterApplicationBlockReason({
        guildLevel: current.guildLevel,
        verificationStatus: current.makerVerification?.status,
        reviewedAt: current.makerVerification?.reviewedAt,
      })
    ) {
      redirect("/dashboard/verification");
    }
    const metrics = await calculateSellerMetrics(s.id);
    const criteria = meetsGuildMasterRequirements(metrics);
    if (!criteria.allMet) redirect("/dashboard/verification");

    const result = await applyOwnerGuildMasterVerification(s.userId, {
      craftBusiness,
      portfolioUrl,
      confirmedStandards: confirmStandards,
    });
    if (!result.applied) redirect("/dashboard/verification");

    redirect("/dashboard/verification");
  }

  return (
    <main className="mx-auto max-w-2xl space-y-10 px-4 py-8 sm:px-8">
      <WorkspacePageHeader
        title="Guild verification"
        description="Guild badges appear on your profile and listings to signal trust and performance to buyers."
      />

      {/* ── Section A: Guild Member ── */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold">Guild Member</h2>
          <GuildBadge level="GUILD_MEMBER" showLabel={true} size={28} />
        </div>
        <p className="text-sm text-neutral-600">
          Profile reviewed and approved by the Grainline team.
        </p>

        {isMemberActive && (
          <div className="rounded-xl border border-green-200 bg-green-50 px-6 py-4">
            <div className="flex items-center gap-2 text-green-800 font-semibold">
              <span>✓</span>
              <span>Active Guild Member</span>
            </div>
            {fullSeller.guildMemberApprovedAt && (
              <p className="text-green-700 text-xs mt-1">
                Approved on{" "}
                {new Date(fullSeller.guildMemberApprovedAt).toLocaleDateString("en-US", {
                  month: "long",
                  day: "numeric",
                  year: "numeric",
                })}
              </p>
            )}
          </div>
        )}

        {isMemberPending && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-6 py-4">
            <div className="flex items-center gap-2 text-amber-800 font-semibold">
              <Clock size={16} />
              <span>Under Review</span>
            </div>
            <p className="text-amber-700 text-sm mt-1">
              We&apos;ll review your application and get back to you shortly.
            </p>
          </div>
        )}

        {!isMemberActive && !isMemberPending && (
          <>
            {/* Badge revocation notice — shown when they previously held a badge */}
            {guildLevel === "NONE" && fullSeller.guildMemberApprovedAt && !isMemberRejected && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                <span className="font-medium">Your Guild badge was revoked.</span>{" "}
                {!memberApplicationBlockReason && "You can re-apply when you meet all requirements below."}
              </div>
            )}

            {/* A maker who held the badge had it revoked; one who never held
                it had an application turned down. */}
            {isMemberRejected && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                <span className="font-medium">
                  {fullSeller.guildMemberApprovedAt
                    ? "Your Guild badge was revoked."
                    : "Your Guild application wasn't approved."}
                </span>{" "}
                {verification?.reviewNotes ? `${verification.reviewNotes} ` : ""}
                {!memberApplicationBlockReason && "You can re-apply when you meet all requirements."}
              </div>
            )}
            {!isMemberRejected && memberApplicationBlockReason && <ApplicationHelp level="Member" />}
            {isMemberRejected && memberApplicationBlockReason && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                {memberApplicationBlockReason}
              </div>
            )}

            {/* ── Eligibility checklist ── */}
            <div className="card-section p-5 space-y-3">
              <p className="text-sm font-semibold text-neutral-800">Requirements</p>
              <ul className="space-y-2 text-sm">
                <li className="flex items-center gap-2">
                  <span className={criteriaListingsMet ? "text-green-600" : "text-red-500"}>{criteriaListingsMet ? "✓" : "✗"}</span>
                  <span className={criteriaListingsMet ? "text-green-800" : "text-neutral-700"}>
                    Active listings:{" "}
                    <span className="font-medium">{activeListings}</span> /{" "}
                    <span className="text-neutral-500">{REQUIRED_LISTINGS} required</span>
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className={criteriaSalesMet ? "text-green-600" : "text-red-500"}>{criteriaSalesMet ? "✓" : "✗"}</span>
                  <span className={criteriaSalesMet ? "text-green-800" : "text-neutral-700"}>
                    Completed sales:{" "}
                    <span className="font-medium">
                      {formatCurrencyCents(totalSalesCents)}
                    </span> /{" "}
                    <span className="text-neutral-500">$250 required</span>
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className={criteriaAgeMet ? "text-green-600" : "text-red-500"}>{criteriaAgeMet ? "✓" : "✗"}</span>
                  <span className={criteriaAgeMet ? "text-green-800" : "text-neutral-700"}>
                    Account age:{" "}
                    <span className="font-medium">{accountAgeDays} days</span> /{" "}
                    <span className="text-neutral-500">{REQUIRED_ACCOUNT_DAYS} days required</span>
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className={criteriaCasesMet ? "text-green-600" : "text-red-500"}>{criteriaCasesMet ? "✓" : "✗"}</span>
                  <span className={criteriaCasesMet ? "text-green-800" : "text-neutral-700"}>
                    {criteriaCasesMet
                      ? "No long-running unresolved cases"
                      : `${longCaseCount} case${longCaseCount !== 1 ? "s" : ""} open longer than 60 days`}
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className={profileComplete ? "text-green-600" : "text-amber-500"}>{profileComplete ? "✓" : "○"}</span>
                  <span className="text-neutral-600 text-xs">
                    Profile complete (bio, photo, shop policy):{" "}
                    <span className="italic">recommended before applying</span>
                  </span>
                </li>
              </ul>

              {!allCriteriaMet && !memberApplicationBlockReason && (
                <p className="text-xs text-neutral-500 border-t border-neutral-100 pt-3">
                  Complete the requirements above to unlock your Guild Member application.
                </p>
              )}
            </div>

            {allCriteriaMet && !memberApplicationBlockReason && (
              <ActionForm key={displayedSellerId} action={applyForGuildMember} preserveOnError className="space-y-5 card-section p-6">
                <div className="space-y-1.5">
                  <label htmlFor="craftDescription" className="block text-sm font-medium">
                    About your craft <span className="text-red-500">*</span>
                  </label>
                  <textarea
                    id="craftDescription"
                    name="craftDescription"
                    required
                    maxLength={500}
                    rows={4}
                    defaultValue={verification?.craftDescription ?? ""}
                    placeholder="Describe your woodworking practice: what you make, your techniques, and what makes your work special."
                    className={inputClass}
                  />
                  <p className="text-xs text-neutral-500">Max 500 characters</p>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="yearsExperience" className="block text-sm font-medium">
                    Years making woodworking pieces <span className="text-red-500">*</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="yearsExperience"
                      name="yearsExperience"
                      type="number"
                      inputMode="numeric"
                      required
                      min={0}
                      max={100}
                      defaultValue={verification?.yearsExperience ?? ""}
                      placeholder="0"
                      className={`${inputClass} w-24`}
                    />
                    <span className="text-sm text-neutral-600">years</span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="portfolioUrl" className="block text-sm font-medium">
                    Instagram or website showing your work
                  </label>
                  <input
                    id="portfolioUrl"
                    name="portfolioUrl"
                    type="url"
                    pattern="https://.*"
                    title="Use a full https:// link"
                    defaultValue={verification?.portfolioUrl ?? ""}
                    placeholder="https://instagram.com/yourhandle"
                    className={inputClass}
                  />
                </div>

                <div className="flex items-start gap-2">
                  <input id="confirmHandmade" name="confirmHandmade" type="checkbox" required className={checkboxClass} />
                  <label htmlFor="confirmHandmade" className="text-sm text-neutral-700">
                    I confirm all items I list are handmade by me{" "}
                    <span className="text-red-500">*</span>
                  </label>
                </div>

                <button
                  type="submit"
                  className="btn btn-primary"
                >
                  Apply for Guild Member Badge
                </button>
              </ActionForm>
            )}
          </>
        )}
      </section>

      {/* ── Section B: Guild Master (only if at least Guild Member) ── */}
      {showSectionB && (
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold">Guild Master</h2>
            <GuildBadge level="GUILD_MASTER" showLabel={true} size={28} />
          </div>
          <p className="text-sm text-neutral-600">
            Our highest tier, awarded for sustained performance, ratings, and responsiveness.
          </p>

          {/* Requirements + live metrics */}
          {!isMasterActive && masterMetrics && masterCriteria && (
            <div className="card-section p-5 space-y-3">
              <p className="text-sm font-semibold text-neutral-800">Requirements</p>
              <ul className="space-y-2 text-sm">
                <li className="flex items-center gap-2">
                  <span className={masterCriteria.ratingMet ? "text-green-600" : "text-red-500"}>{masterCriteria.ratingMet ? "✓" : "✗"}</span>
                  <span className={masterCriteria.ratingMet ? "text-green-800" : "text-neutral-700"}>
                    Average rating:{" "}
                    <span className="font-medium">{floorMetric(masterMetrics.averageRating)} ★</span>
                    {" "}/ <span className="text-neutral-500">{GUILD_MASTER_REQUIREMENTS.averageRating}+ required</span>
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className={masterCriteria.reviewsMet ? "text-green-600" : "text-red-500"}>{masterCriteria.reviewsMet ? "✓" : "✗"}</span>
                  <span className={masterCriteria.reviewsMet ? "text-green-800" : "text-neutral-700"}>
                    Reviews:{" "}
                    <span className="font-medium">{masterMetrics.reviewCount}</span>
                    {" "}/ <span className="text-neutral-500">{GUILD_MASTER_REQUIREMENTS.reviewCount}+ required</span>
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className={masterCriteria.shippingMet ? "text-green-600" : "text-red-500"}>{masterCriteria.shippingMet ? "✓" : "✗"}</span>
                  <span className={masterCriteria.shippingMet ? "text-green-800" : "text-neutral-700"}>
                    On-time shipping:{" "}
                    <span className="font-medium">{floorMetric(masterMetrics.onTimeShippingRate * 100)}%</span>
                    {" "}/ <span className="text-neutral-500">{GUILD_MASTER_REQUIREMENTS.onTimeShippingRate * 100}%+ required</span>
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className={masterCriteria.responseMet ? "text-green-600" : "text-red-500"}>{masterCriteria.responseMet ? "✓" : "✗"}</span>
                  <span className={masterCriteria.responseMet ? "text-green-800" : "text-neutral-700"}>
                    Response rate:{" "}
                    <span className="font-medium">{floorMetric(masterMetrics.responseRate * 100)}%</span>
                    {" "}/ <span className="text-neutral-500">{GUILD_MASTER_REQUIREMENTS.responseRate * 100}%+ required</span>
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className={masterCriteria.ageMet ? "text-green-600" : "text-red-500"}>{masterCriteria.ageMet ? "✓" : "✗"}</span>
                  <span className={masterCriteria.ageMet ? "text-green-800" : "text-neutral-700"}>
                    Account age:{" "}
                    <span className="font-medium">{masterMetrics.accountAgeDays} days</span>
                    {" "}/ <span className="text-neutral-500">{GUILD_MASTER_REQUIREMENTS.accountAgeDays} days required</span>
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className={masterCriteria.salesMet ? "text-green-600" : "text-red-500"}>{masterCriteria.salesMet ? "✓" : "✗"}</span>
                  <span className={masterCriteria.salesMet ? "text-green-800" : "text-neutral-700"}>
                    Completed sales:{" "}
                    <span className="font-medium">
                      {formatCurrencyCents(masterMetrics.totalSalesCents)}
                    </span>
                    {" "}/ <span className="text-neutral-500">$1,000 required</span>
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className={masterCriteria.casesMet ? "text-green-600" : "text-red-500"}>{masterCriteria.casesMet ? "✓" : "✗"}</span>
                  <span className={masterCriteria.casesMet ? "text-green-800" : "text-neutral-700"}>
                    {masterCriteria.casesMet
                      ? "No open disputes"
                      : `${masterMetrics.activeCaseCount} unresolved dispute${masterMetrics.activeCaseCount !== 1 ? "s" : ""}`}
                  </span>
                </li>
              </ul>
              {!masterCriteria.allMet && !masterApplicationBlockReason && (
                <p className="text-xs text-neutral-500 border-t border-neutral-100 pt-3">
                  Meet all requirements above to unlock the Guild Master application.
                </p>
              )}
              <p className="text-xs text-indigo-700 border-t border-neutral-100 pt-3">
                Guild Master status is subject to ongoing review and may be revoked if standards are not maintained.
              </p>
            </div>
          )}
          {!isMasterActive && !masterMetrics && (
            <div className="rounded-xl border border-indigo-100 bg-indigo-50 px-5 py-4 text-sm space-y-2">
              {masterMetricsFailed && (
                <p role="alert" className="text-indigo-900">
                  We couldn&apos;t load your current numbers, so we can&apos;t tell yet whether you can apply.{" "}
                  {/* A full reload: the numbers are read on the server. */}
                  <a href="/dashboard/verification" className="font-medium underline underline-offset-4">
                    Try again
                  </a>
                </p>
              )}
              <p className="font-medium text-indigo-900">Requirements</p>
              <ul className="text-indigo-800 space-y-1 text-xs list-disc list-inside">
                <li>4.5+ star average rating</li>
                <li>25+ verified reviews</li>
                <li>95% on-time shipping</li>
                <li>90% message response rate</li>
                <li>6+ months on the platform</li>
                <li>$1,000 in completed sales</li>
                <li>No open disputes</li>
              </ul>
            </div>
          )}

          {isMasterActive && (
            <>
              <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-6 py-4">
                <div className="flex items-center gap-2 text-indigo-800 font-semibold">
                  <span>◆</span>
                  <span>Active Guild Master</span>
                </div>
                {fullSeller.guildMasterApprovedAt && (
                  <p className="text-indigo-700 text-xs mt-1">
                    Approved on{" "}
                    {new Date(fullSeller.guildMasterApprovedAt).toLocaleDateString("en-US", {
                      month: "long",
                      day: "numeric",
                      year: "numeric",
                    })}
                  </p>
                )}
              </div>

              {/* ── Metrics warning banner (shown if first failure recorded) ── */}
              {fullSeller.metricWarningSentAt && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 space-y-1">
                  <p className="text-amber-900 font-semibold text-sm">⚠ Your Guild Master metrics are below requirements</p>
                  <p className="text-amber-800 text-xs">
                    Improve your metrics before{" "}
                    <strong>
                      {new Date(
                        new Date(fullSeller.metricWarningSentAt).getTime() + 30 * 24 * 60 * 60 * 1000
                      ).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
                    </strong>{" "}
                    to maintain your badge. If metrics remain below standard at the next monthly review your Guild Master status will be revoked (Guild Member remains active).
                  </p>
                  <Link href="/dashboard/analytics#guild-metrics" className="inline-block pt-1 text-xs font-semibold text-amber-900 underline">
                    See which metrics are below the bar
                  </Link>
                </div>
              )}

              {/* ── Last check / next check info ── */}
              <div className="card-section px-5 py-3 text-xs text-neutral-500 space-y-1">
                {fullSeller.lastMetricCheckAt ? (
                  <p>
                    Last metrics check:{" "}
                    <span className="text-neutral-700 font-medium">
                      {new Date(fullSeller.lastMetricCheckAt).toLocaleDateString("en-US", {
                        month: "long",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </span>
                  </p>
                ) : (
                  <p>Metrics haven&apos;t been checked yet. The first check runs on the 1st of next month.</p>
                )}
                <p>Next scheduled check: <span className="text-neutral-700 font-medium">1st of next month</span></p>
              </div>
            </>
          )}

          {isMasterPending && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-6 py-4">
              <div className="flex items-center gap-2 text-amber-800 font-semibold">
                <Clock size={16} />
                <span>Under Review</span>
              </div>
              <p className="text-amber-700 text-sm mt-1">
                Your Guild Master application is under review.
              </p>
            </div>
          )}

          {/* ── Last check info (for Guild Members not yet Guild Master) ── */}
          {!isMasterActive && fullSeller.lastMetricCheckAt && (
            <div className="card-section px-5 py-3 text-xs text-neutral-500">
              Last metrics check:{" "}
              <span className="text-neutral-700 font-medium">
                {new Date(fullSeller.lastMetricCheckAt).toLocaleDateString("en-US", {
                  month: "long",
                  day: "numeric",
                  year: "numeric",
                })}
              </span>
              {" "}· Next check: <span className="text-neutral-700 font-medium">1st of next month</span>
            </div>
          )}

          {!isMasterActive && !isMasterPending && (
            <>
              {isMasterRejected && fullSeller.guildMasterReviewNotes && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                  <span className="font-medium">Guild Master application not approved.</span>{" "}
                  {fullSeller.guildMasterReviewNotes}
                </div>
              )}
              {isMasterRejected && !fullSeller.guildMasterReviewNotes && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                  Your previous Guild Master application was not approved.
                  {!masterApplicationBlockReason && " You may reapply once you meet all requirements."}
                </div>
              )}
              {!isMasterRejected && masterApplicationBlockReason && <ApplicationHelp level="Master" />}
              {isMasterRejected && masterApplicationBlockReason && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  {masterApplicationBlockReason}
                </div>
              )}

              {masterCriteria && !masterCriteria.allMet && null /* form hidden until requirements met */}

              {masterCriteria?.allMet === true && !masterApplicationBlockReason && (
              <ActionForm key={displayedSellerId} action={applyForGuildMaster} preserveOnError className="space-y-5 card-section p-6">
                <div className="space-y-1.5">
                  <label htmlFor="craftBusiness" className="block text-sm font-medium">
                    Describe your craft business <span className="text-red-500">*</span>
                  </label>
                  <textarea
                    id="craftBusiness"
                    name="craftBusiness"
                    required
                    maxLength={500}
                    rows={4}
                    placeholder="Tell us about your business: volume, consistency, how you maintain quality at scale."
                    className={inputClass}
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="gmPortfolioUrl" className="block text-sm font-medium">
                    Link to portfolio or social proof
                  </label>
                  <input
                    id="gmPortfolioUrl"
                    name="portfolioUrl"
                    type="url"
                    pattern="https://.*"
                    title="Use a full https:// link"
                    defaultValue={verification?.portfolioUrl ?? ""}
                    placeholder="https://instagram.com/yourhandle"
                    className={inputClass}
                  />
                </div>

                <div className="flex items-start gap-2">
                  <input id="confirmStandards" name="confirmStandards" type="checkbox" required className={checkboxClass} />
                  <label htmlFor="confirmStandards" className="text-sm text-neutral-700">
                    I agree to maintain Grainline&apos;s performance standards and understand my badge
                    may be revoked if I fall below them <span className="text-red-500">*</span>
                  </label>
                </div>

                <button
                  type="submit"
                  className="btn btn-primary"
                >
                  Apply for Guild Master Badge
                </button>
              </ActionForm>
              )}
            </>
          )}
        </section>
      )}

      {!showSectionB && (
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold">Guild Master</h2>
            <GuildBadge level="GUILD_MASTER" showLabel={true} size={28} />
          </div>
          <p className="text-sm text-neutral-600">
            Our highest tier unlocks after Guild Member approval and sustained marketplace performance.
          </p>
          <div className="card-section border-dashed p-5 space-y-3 opacity-90">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-semibold text-neutral-800">Future requirements</p>
              <span className="rounded-full border border-neutral-200 px-2.5 py-1 text-xs font-medium text-neutral-500">
                Locked
              </span>
            </div>
            <ul className="space-y-2 text-sm text-neutral-700">
              {GUILD_MASTER_PREVIEW_REQUIREMENTS.map((requirement) => (
                <li key={requirement} className="flex items-center gap-2">
                  <span className="text-neutral-300 font-medium">○</span>
                  <span>{requirement}</span>
                </li>
              ))}
            </ul>
            <p className="border-t border-neutral-100 pt-3 text-xs text-neutral-500">
              Available after Guild Member approval.
            </p>
          </div>
        </section>
      )}
    </main>
  );
}

// src/app/dashboard/profile/page.tsx
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import Link from "next/link";
import { ensureSeller } from "@/lib/ensureSeller";
import ProfileBannerUploader from "@/components/ProfileBannerUploader";
import ProfileAvatarUploader from "@/components/ProfileAvatarUploader";
import InitialsAvatar from "@/components/InitialsAvatar";
import ProfileWorkshopUploader from "@/components/ProfileWorkshopUploader";
import GalleryUploader from "@/components/GalleryUploader";
import ActionForm, { SubmitButton } from "@/components/ActionForm";
import type { Metadata } from "next";
import { ListingStatus } from "@prisma/client";

export const metadata: Metadata = { robots: { index: false, follow: false } };
import CharCounter from "@/components/CharCounter";
import FeaturedListingEditor from "@/components/FeaturedListingEditor";
import ShopFaqEditor from "@/components/ShopFaqEditor";
import RemoveAvatarButton from "./RemoveAvatarButton";
import { normalizeDisplayNameForLookup, sanitizeText, sanitizeUserName, truncateText } from "@/lib/sanitize";
import { containsSlur, SHOP_TEXT_SLUR_MESSAGE } from "@/lib/profanity";
import {
  filterVerifiedFirstPartyMediaUrlsForUser,
  verifyFirstPartyMediaUrlForPersistence,
} from "@/lib/uploadPersistenceVerification";
import { syncSellerProfileDirectUploadReferences } from "@/lib/directUploadLifecycle";
import { IMAGE_UPLOAD_TYPES } from "@/lib/uploadRules";
import { publicSellerPath } from "@/lib/publicPaths";
import { parseOptionalMoneyField } from "@/lib/sellerShopSettingsInput";
import { cleanSellerProfileRichText, SELLER_PROFILE_TEXT_LIMITS } from "@/lib/sellerProfileText";
import { safeRateLimit, sellerProfileRatelimit } from "@/lib/ratelimit";
import { revalidateFeaturedMakerCaches } from "@/lib/searchCache";
import { withDbUserContext } from "@/lib/dbUserContext";
import { isTransactionRetryError } from "@/lib/transactionRetry";
import {
  hasSellerProfileDrafts,
  readSellerProfileDrafts,
  saveSellerProfileDrafts,
  SellerProfileDraftRefusal,
} from "@/lib/sellerProfileDrafts";
import { SELLER_FEATURED_LISTING_LIMIT } from "@/lib/sellerProfileLimits";
import {
  clearSellerOwnerAvatar,
  sellerOwnerProfileEditorState,
  readSellerOwnerProfileEditorState,
  updateSellerOwnerProfile,
} from "@/lib/sellerOwnerPrivateAccess";
import { listingOwnerSummaryRows } from "@/lib/listingOwnerAccess";
import { expireOpenCheckoutSessionsForSeller } from "@/lib/checkoutSessionExpiry";
import { sellerListingCardsInContext, sellerPublicListingCards } from "@/lib/sellerProfilePublicAccess";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

const inputClass =
  "w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm";
const textareaClass =
  "w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm";
const checkboxClass =
  "h-4 w-4 rounded border-neutral-300 text-neutral-900 accent-[#2C1F1A] focus:ring-neutral-300";
const MAX_GIFT_WRAPPING_PRICE_CENTS = 10_000; // $100
const SELLER_PROFILE_URL_ERROR =
  "Enter valid https:// links for your website/social profiles, and use uploaded Grainline images for profile photos.";

class SellerProfileUrlValidationError extends Error {}

// ──────────────────────────────────────────────────────────────────────────────
// Server actions
// ──────────────────────────────────────────────────────────────────────────────

async function updateSellerProfile(_prevState: unknown, formData: FormData) {
  "use server";
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/profile");
  const { success } = await safeRateLimit(sellerProfileRatelimit, userId);
  if (!success) return { ok: false, error: "Too many profile updates. Try again shortly." };
  const clerkUserId = userId;
  const { seller } = await ensureSeller();

  function toNull(v: FormDataEntryValue | null): string | null {
    const s = typeof v === "string" ? v.trim() : null;
    return s === "" || s === null ? null : s;
  }
  function toInt(v: FormDataEntryValue | null): number | null {
    const s = typeof v === "string" ? v.trim() : "";
    if (s === "") return null;
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? n : null;
  }
  function toBool(v: FormDataEntryValue | null): boolean {
    return String(v ?? "") === "on";
  }
  function rejectProfileUrl(): never {
    throw new SellerProfileUrlValidationError(SELLER_PROFILE_URL_ERROR);
  }
  async function captureProfileUrlValidation<T>(work: () => T | Promise<T>) {
    try {
      return { ok: true as const, value: await work() };
    } catch (error) {
      if (error instanceof SellerProfileUrlValidationError) {
        return { ok: false as const, error: error.message };
      }
      throw error;
    }
  }
  function normalizeHttpsUrl(
    v: FormDataEntryValue | null,
    allowedHosts?: string[],
  ): string | null {
    const raw = toNull(v);
    if (!raw) return null;
    if (raw.length > 2048) {
      rejectProfileUrl();
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      rejectProfileUrl();
    }
    if (parsed.protocol !== "https:") {
      rejectProfileUrl();
    }
    if (allowedHosts) {
      const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
      if (!allowedHosts.includes(host)) {
        rejectProfileUrl();
      }
    }
    parsed.hash = "";
    return parsed.toString();
  }
  async function normalizeOwnedImageUrl(
    v: FormDataEntryValue | null,
    endpoint: "bannerImage" | "galleryImage",
    existingUrl?: string | null,
  ): Promise<string | null> {
    const raw = toNull(v);
    if (raw === null) return null;
    if (raw === "") return null;
    if (raw.length > 2048) {
      rejectProfileUrl();
    }
    if (raw === existingUrl) {
      return raw;
    }
    const verification = await verifyFirstPartyMediaUrlForPersistence({
      url: raw,
      allowedEndpoints: [endpoint],
      clerkUserId,
      accountUserId: seller.userId,
      allowedContentTypes: IMAGE_UPLOAD_TYPES,
    });
    if (!verification.ok) {
      rejectProfileUrl();
    }
    return raw;
  }

  const displayNameRaw = (String(formData.get("displayName") ?? "")).trim();
  if (!displayNameRaw) return { ok: false, error: "Display name is required." };
  const displayName = sanitizeUserName(displayNameRaw);
  if (!displayName) return { ok: false, error: "Display name is required." };
  const displayNameNormalized = normalizeDisplayNameForLookup(displayName);

  const taglineRaw = toNull(formData.get("tagline"));
  const tagline = taglineRaw ? truncateText(sanitizeText(taglineRaw), 140) : null;
  const bio = cleanSellerProfileRichText(formData.get("bio"), SELLER_PROFILE_TEXT_LIMITS.bio);
  const storyTitleRaw = toNull(formData.get("storyTitle"));
  const storyTitle = storyTitleRaw ? truncateText(sanitizeText(storyTitleRaw), 200) : null;
  const storyBody = cleanSellerProfileRichText(formData.get("storyBody"), SELLER_PROFILE_TEXT_LIMITS.storyBody);
  const yearsInBusiness = toInt(formData.get("yearsInBusiness"));

  const mediaUrlResult = await captureProfileUrlValidation(async () => ({
    bannerImageUrl: await normalizeOwnedImageUrl(formData.get("bannerImageUrl"), "bannerImage", seller.bannerImageUrl),
    avatarImageUrl: await normalizeOwnedImageUrl(formData.get("avatarImageUrl"), "galleryImage", seller.avatarImageUrl),
    workshopImageUrl: await normalizeOwnedImageUrl(formData.get("workshopImageUrl"), "galleryImage", seller.workshopImageUrl),
  }));
  if (!mediaUrlResult.ok) return mediaUrlResult;
  const { bannerImageUrl, avatarImageUrl, workshopImageUrl } = mediaUrlResult.value;
  const galleryImageUrlsTouched = formData.get("galleryImageUrlsTouched") === "1";
  const submittedGalleryUrls = formData.getAll("galleryImageUrls").map(String);
  const submittedGalleryAltTexts = formData.getAll("galleryAltTexts").map(String);
  const galleryImageUrls = await filterVerifiedFirstPartyMediaUrlsForUser({
    urls: submittedGalleryUrls,
    max: 10,
    clerkUserId,
    accountUserId: seller.userId,
    allowedEndpoints: ["galleryImage"],
    existingUrls: seller.galleryImageUrls ?? [],
  });
  if (galleryImageUrlsTouched && galleryImageUrls.length < Math.min(submittedGalleryUrls.filter(Boolean).length, 10)) {
    return {
      ok: false,
      error: "One of your workshop photos couldn't be verified. Remove it or upload it again, then save.",
    };
  }
  // Pair each kept photo with the description typed for that photo, not the
  // one at the same position after a photo was dropped.
  const altTextByUrl = new Map<string, string>();
  submittedGalleryUrls.forEach((url, index) => {
    if (!altTextByUrl.has(url)) altTextByUrl.set(url, submittedGalleryAltTexts[index] ?? "");
  });
  const galleryAltTexts = galleryImageUrls.map((url) =>
    truncateText(sanitizeText(altTextByUrl.get(url) ?? ""), 240),
  );

  const socialUrlResult = await captureProfileUrlValidation(() => ({
    instagramUrl: normalizeHttpsUrl(formData.get("instagramUrl"), ["instagram.com"]),
    facebookUrl: normalizeHttpsUrl(formData.get("facebookUrl"), ["facebook.com", "fb.com"]),
    pinterestUrl: normalizeHttpsUrl(formData.get("pinterestUrl"), ["pinterest.com"]),
    tiktokUrl: normalizeHttpsUrl(formData.get("tiktokUrl"), ["tiktok.com"]),
    websiteUrl: normalizeHttpsUrl(formData.get("websiteUrl")),
  }));
  if (!socialUrlResult.ok) return socialUrlResult;
  const { instagramUrl, facebookUrl, pinterestUrl, tiktokUrl, websiteUrl } = socialUrlResult.value;

  const returnPolicy = cleanSellerProfileRichText(formData.get("returnPolicy"), SELLER_PROFILE_TEXT_LIMITS.policy);
  const customOrderPolicy = cleanSellerProfileRichText(formData.get("customOrderPolicy"), SELLER_PROFILE_TEXT_LIMITS.policy);
  const shippingPolicy = cleanSellerProfileRichText(formData.get("shippingPolicy"), SELLER_PROFILE_TEXT_LIMITS.policy);

  const acceptsCustomOrders = toBool(formData.get("acceptsCustomOrders"));
  const acceptingNewOrders = toBool(formData.get("acceptingNewOrders"));
  const customOrderTurnaroundDays = toInt(formData.get("customOrderTurnaroundDays"));

  const offersGiftWrapping = toBool(formData.get("offersGiftWrapping"));
  const giftWrappingPriceResult = parseOptionalMoneyField(
    formData.get("giftWrappingPriceCents"),
    "Gift wrapping price",
    MAX_GIFT_WRAPPING_PRICE_CENTS,
  );
  if (!giftWrappingPriceResult.ok) return giftWrappingPriceResult;
  const giftWrappingPriceCents = offersGiftWrapping ? (giftWrappingPriceResult.value ?? 0) : null;

  const draftResult = readSellerProfileDrafts(formData);
  if (!draftResult.ok) return draftResult;
  const { drafts } = draftResult;

  if (containsSlur([
    displayName, tagline, bio, storyTitle, storyBody,
    returnPolicy, customOrderPolicy, shippingPolicy, ...galleryAltTexts,
    ...drafts.faqsToAdd.flatMap((faq) => [faq.question, faq.answer]),
  ].join("\n"))) {
    return { ok: false, error: SHOP_TEXT_SLUR_MESSAGE };
  }

  const hasDrafts = hasSellerProfileDrafts(drafts);
  let duplicateDisplayName = false;
  const save = withDbUserContext(seller.userId, async (tx) => {
    if (hasDrafts) {
      // A concurrent Save can change both FAQs and featured picks. Read them
      // again on every attempt, on the connection that will write them.
      const saved = await readSellerOwnerProfileEditorState(tx, seller.id);
      if (!saved) {
        throw new SellerProfileDraftRefusal("Your FAQs and featured listings couldn't be loaded. Reload the page and try again.");
      }
      const eligibleListingIds = drafts.listingsToFeature.length || drafts.listingsToUnfeature.length
        ? (await sellerListingCardsInContext(tx, [
          ...new Set([...(saved.featuredListingIds ?? []), ...drafts.listingsToFeature]),
        ])).filter((card) => card.sellerProfileId === seller.id).map((card) => card.listingId)
        : [];
      await saveSellerProfileDrafts(tx, {
        sellerProfileId: seller.id,
        drafts,
        saved: { eligibleListingIds, faqs: saved.faqs, featuredListingIds: saved.featuredListingIds ?? [] },
      });
    }
    const result = await updateSellerOwnerProfile(tx, {
      sellerProfileId: seller.id,
      displayName,
      displayNameNormalized,
      tagline,
      bio,
      storyTitle,
      storyBody,
      yearsInBusiness,
      bannerImageUrl,
      avatarImageUrl,
      workshopImageUrl,
      ...(galleryImageUrlsTouched ? { galleryImageUrls, galleryAltTexts } : {}),
      instagramUrl,
      facebookUrl,
      pinterestUrl,
      tiktokUrl,
      websiteUrl,
      returnPolicy,
      customOrderPolicy,
      shippingPolicy,
      acceptsCustomOrders,
      acceptingNewOrders,
      customOrderTurnaroundDays,
      offersGiftWrapping,
      giftWrappingPriceCents,
    });
    duplicateDisplayName = result.duplicateDisplayName;
    await syncSellerProfileDirectUploadReferences({
      client: tx,
      userId: seller.userId,
      sellerProfileId: seller.id,
    });
  }, {
    timeout: 15_000, maxWait: 5_000,
    // Drafts are read-modify-write. Retry only aborted database work.
    ...(hasDrafts && { isolationLevel: "Serializable", transactionRetry: true }),
  });
  try {
    await save;
  } catch (error) {
    // One refused draft keeps everything as it was, and says why.
    if (error instanceof SellerProfileDraftRefusal) return { ok: false, error: error.message };
    if (hasDrafts && error instanceof Error && isTransactionRetryError(error)) {
      return { ok: false, error: "Another update interrupted this save. Your edits are still here. Please try saving again." };
    }
    throw error;
  }

  if (!acceptingNewOrders) {
    after(() =>
      expireOpenCheckoutSessionsForSeller({
        sellerId: seller.id,
        source: "seller_profile_accepting_orders_disabled",
      }),
    );
  }

  revalidatePath("/dashboard/profile");
  revalidatePath(`/seller/${seller.id}`);
  // Homepage Meet a Maker spotlight may render this seller's banner/avatar/bio,
  // so refresh the homepage cache when any of those fields change.
  revalidateFeaturedMakerCaches();
  revalidatePath("/");

  if (duplicateDisplayName) {
    redirect("/dashboard/profile?warning=duplicate-name");
  }
  return { ok: true };
}

type ProfileRowActionState = { ok: boolean; error?: string };

async function removeSellerAvatar(): Promise<ProfileRowActionState> {
  "use server";
  const { userId } = await auth();
  if (!userId) return { ok: false, error: "Sign in again to remove your photo." };
  const { success } = await safeRateLimit(sellerProfileRatelimit, userId);
  if (!success) return { ok: false, error: "Too many profile updates. Please wait a moment and try again." };
  const { seller } = await ensureSeller();
  await withDbUserContext(seller.userId, async (tx) => {
    await clearSellerOwnerAvatar(tx, {
      sellerProfileId: seller.id,
    });
    await syncSellerProfileDirectUploadReferences({
      client: tx,
      userId: seller.userId,
      sellerProfileId: seller.id,
    });
  });
  revalidatePath("/dashboard/profile");
  revalidatePath(`/seller/${seller.id}`);
  revalidateFeaturedMakerCaches();
  revalidatePath("/");
  return { ok: true };
}

// ──────────────────────────────────────────────────────────────────────────────
// Page
// ──────────────────────────────────────────────────────────────────────────────

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ warning?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/profile");

  const { me, seller } = await ensureSeller();

  const [fullSeller, activeListings] = await Promise.all([
    sellerOwnerProfileEditorState(seller.id, seller.userId),
    listingOwnerSummaryRows(me.id, {
      status: ListingStatus.ACTIVE,
      includeArchived: false,
    }),
  ]);

  if (!fullSeller) redirect("/dashboard");

  const sp = await searchParams;
  // Each card read opens its own actor transaction. Bound fan-out and stop
  // on a failed batch rather than treating missing pages as hidden listings.
  const eligibleListingIds = new Set<string>();
  for (let offset = 0; offset < activeListings.length; offset += 100) {
    const listingIds = activeListings.slice(offset, offset + 100).map(listing => listing.id);
    for (const card of await sellerPublicListingCards(me.id, listingIds)) {
      if (card.sellerProfileId === seller.id) eligibleListingIds.add(card.listingId);
    }
  }
  const eligibleListings = activeListings.filter((listing) => eligibleListingIds.has(listing.id));
  const featured = (fullSeller.featuredListingIds ?? []).filter((listingId) => eligibleListingIds.has(listingId));

  return (
    <main className="mx-auto max-w-3xl space-y-8 px-4 py-8 sm:px-8">
      {sp.warning === "duplicate-name" && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          Another maker already uses this display name. Consider adding your location
          or specialty to stand out (e.g. &quot;Oak &amp; Iron Woodworks, Austin&quot;).
        </div>
      )}

      {sp.warning === "invalid-url" && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {SELLER_PROFILE_URL_ERROR}
        </div>
      )}

      {sp.warning === "blocked-language" && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {SHOP_TEXT_SLUR_MESSAGE}
        </div>
      )}

      <WorkspacePageHeader
        title="Shop profile"
        description="What buyers see on your shop page. Press Save profile to keep your changes."
        actions={
          <Link
            href={publicSellerPath(seller.id, seller.displayName)}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm"
          >
            View public profile
          </Link>
        }
      />

      <ActionForm
        action={updateSellerProfile}
        preserveOnError
        warnOnUnsavedChanges
        className="space-y-6 [&_:is(input,textarea,select,button)]:scroll-mt-36 [&_:is(input,textarea,select,button)]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))] [&>[role]]:scroll-mt-[min(32svh,calc(var(--site-header-offset)+3.75rem))] [&>[role]]:scroll-mb-2"
      >
        {/* ── A. Shop Identity ─────────────────────────────────────────────── */}
        <section className="card-section space-y-4 p-6">
          <h2 className="border-b border-neutral-100 pb-2 text-lg font-semibold font-display">Shop Identity</h2>

          <div>
            <p className="block text-sm font-medium mb-2">Profile avatar</p>
            <ProfileAvatarUploader key={fullSeller.avatarImageUrl ?? "none"} initialUrl={fullSeller.avatarImageUrl} />
            {fullSeller.avatarImageUrl && (
              <div className="mt-2">
                <RemoveAvatarButton action={removeSellerAvatar} />
              </div>
            )}
            {/* The account photo matters only while there's no shop photo. */}
            {!fullSeller.avatarImageUrl && (
            <div className="mt-3 flex items-center gap-3">
              {me.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={me.imageUrl} alt="Manage Account photo" className="h-10 w-10 rounded-full object-cover border border-neutral-200" />
              ) : (
                <InitialsAvatar name={fullSeller.displayName} className="h-10 w-10 text-xs" />
              )}
              <p className="text-xs text-neutral-500">
                <span className="font-medium">Your account photo</span> shows until you upload a shop photo above.
              </p>
            </div>
            )}
          </div>

          <div>
            <p className="block text-sm font-medium mb-1">Banner image</p>
            <p className="text-xs text-neutral-500 mb-2">
              Displayed at the top of your public profile. Ideal size: 1800×600.
            </p>
            <ProfileBannerUploader initialUrl={fullSeller.bannerImageUrl} />
          </div>

          <div>
            <label htmlFor="profile-display-name" className="block text-sm font-medium mb-1">
              Display name <span className="text-red-500">*</span>
            </label>
            <input
              id="profile-display-name"
              name="displayName"
              required
              autoComplete="off"
              defaultValue={fullSeller.displayName}
              className={inputClass}
            />
          </div>

          <div>
            <label htmlFor="profile-tagline" className="block text-sm font-medium mb-1">Tagline</label>
            <input
              id="profile-tagline"
              name="tagline"
              autoComplete="off"
              maxLength={100}
              defaultValue={fullSeller.tagline ?? ""}
              placeholder="e.g. Hand-crafting heirloom pieces in Austin since 2018"
              className={inputClass}
            />
          </div>

          <div>
            <label htmlFor="profile-years-in-business" className="block text-sm font-medium mb-1">Years in business</label>
            <input
              id="profile-years-in-business"
              type="number"
              inputMode="numeric"
              name="yearsInBusiness"
              autoComplete="off"
              min={0}
              max={200}
              defaultValue={fullSeller.yearsInBusiness ?? ""}
              className={`${inputClass} w-40`}
            />
          </div>
        </section>

        {/* ── B. Your Story ─────────────────────────────────────────────────── */}
        <section className="card-section space-y-4 p-6">
          <h2 className="border-b border-neutral-100 pb-2 text-lg font-semibold font-display">Your Story</h2>

          <div>
            <label htmlFor="seller-bio" className="block text-sm font-medium mb-1">Bio</label>
            <CharCounter
              id="seller-bio"
              name="bio"
              maxLength={500}
              rows={4}
              defaultValue={fullSeller.bio ?? ""}
              placeholder="Tell buyers a bit about yourself and your craft."
              className={textareaClass}
            />
          </div>

          <div>
            <label htmlFor="profile-story-title" className="block text-sm font-medium mb-1">Story title</label>
            <input
              id="profile-story-title"
              name="storyTitle"
              defaultValue={fullSeller.storyTitle ?? ""}
              placeholder="e.g. How I got into woodworking"
              className={inputClass}
            />
          </div>

          <div>
            <label htmlFor="seller-story" className="block text-sm font-medium mb-1">Story</label>
            <CharCounter
              id="seller-story"
              name="storyBody"
              maxLength={2000}
              rows={8}
              defaultValue={fullSeller.storyBody ?? ""}
              placeholder="Share your full story with buyers..."
              className={textareaClass}
            />
          </div>

          <div>
            <p className="block text-sm font-medium mb-1">Workshop photo</p>
            <p className="text-xs text-neutral-500 mb-2">
              A photo of your workspace or tools.
            </p>
            <ProfileWorkshopUploader initialUrl={fullSeller.workshopImageUrl} />
          </div>

          <div>
            <p className="block text-sm font-medium mb-1">Workshop gallery</p>
            <p className="text-xs text-neutral-500 mb-2">
              Add supporting photos of your workspace, process, and finished details.
            </p>
            <GalleryUploader
              initialUrls={fullSeller.galleryImageUrls ?? []}
              initialAltTexts={fullSeller.galleryAltTexts ?? []}
              maxImages={8}
            />
          </div>
        </section>

        {/* ── C. Social Links ───────────────────────────────────────────────── */}
        <section className="card-section space-y-4 p-6">
          <h2 className="border-b border-neutral-100 pb-2 text-lg font-semibold font-display">Social Links</h2>

          {(
            [
              ["instagramUrl", "Instagram", "https://instagram.com/yourhandle"],
              ["facebookUrl", "Facebook", "https://facebook.com/yourpage"],
              ["pinterestUrl", "Pinterest", "https://pinterest.com/yourprofile"],
              ["tiktokUrl", "TikTok", "https://tiktok.com/@yourhandle"],
              ["websiteUrl", "Website", "https://yourwebsite.com"],
            ] as const
          ).map(([field, label, placeholder]) => (
            <div key={field}>
              <label htmlFor={`profile-${field}`} className="block text-sm font-medium mb-1">{label}</label>
              <input
                id={`profile-${field}`}
                name={field}
                type="url"
                autoComplete="url"
                defaultValue={(fullSeller[field] as string | null) ?? ""}
                placeholder={placeholder}
                className={inputClass}
              />
            </div>
          ))}
        </section>

        {/* ── D. Shop Policies ──────────────────────────────────────────────── */}
        <section className="card-section space-y-4 p-6">
          <h2 className="border-b border-neutral-100 pb-2 text-lg font-semibold font-display">Shop Policies</h2>

          <div>
            <label htmlFor="profile-return-policy" className="block text-sm font-medium mb-1">Return policy</label>
            <textarea
              id="profile-return-policy"
              name="returnPolicy"
              autoComplete="off"
              rows={4}
              maxLength={SELLER_PROFILE_TEXT_LIMITS.policy}
              defaultValue={fullSeller.returnPolicy ?? ""}
              className={textareaClass}
              placeholder="Describe your return / refund policy..."
            />
          </div>

          <div>
            <label htmlFor="profile-custom-order-policy" className="block text-sm font-medium mb-1">Custom order policy</label>
            <textarea
              id="profile-custom-order-policy"
              name="customOrderPolicy"
              autoComplete="off"
              rows={4}
              maxLength={SELLER_PROFILE_TEXT_LIMITS.policy}
              defaultValue={fullSeller.customOrderPolicy ?? ""}
              className={textareaClass}
              placeholder="Describe how you handle custom orders..."
            />
          </div>

          <div>
            <label htmlFor="profile-shipping-policy" className="block text-sm font-medium mb-1">Shipping policy</label>
            <textarea
              id="profile-shipping-policy"
              name="shippingPolicy"
              autoComplete="off"
              rows={4}
              maxLength={SELLER_PROFILE_TEXT_LIMITS.policy}
              defaultValue={fullSeller.shippingPolicy ?? ""}
              className={textareaClass}
              placeholder="Describe your shipping timelines, carriers, etc."
            />
          </div>
        </section>

        {/* ── E. Custom Orders & Availability ───────────────────────────────── */}
        <section className="card-section space-y-4 p-6">
          <h2 className="border-b border-neutral-100 pb-2 text-lg font-semibold font-display">Custom Orders &amp; Availability</h2>

          <div className="flex items-center gap-2">
            <input
              id="acceptsCustomOrders"
              name="acceptsCustomOrders"
              type="checkbox"
              defaultChecked={fullSeller.acceptsCustomOrders}
              className={checkboxClass}
            />
            <label htmlFor="acceptsCustomOrders" className="text-sm">
              I accept custom orders
            </label>
          </div>

          <div className="flex items-center gap-2">
            <input
              id="acceptingNewOrders"
              name="acceptingNewOrders"
              type="checkbox"
              defaultChecked={fullSeller.acceptingNewOrders}
              className={checkboxClass}
            />
            <label htmlFor="acceptingNewOrders" className="text-sm">
              Currently accepting new orders
            </label>
          </div>

          <div>
            <label htmlFor="profile-custom-order-turnaround" className="block text-sm font-medium mb-1">
              Custom order turnaround (days)
            </label>
            <input
              id="profile-custom-order-turnaround"
              type="number"
              inputMode="numeric"
              name="customOrderTurnaroundDays"
              autoComplete="off"
              min={1}
              defaultValue={fullSeller.customOrderTurnaroundDays ?? ""}
              className={`${inputClass} w-40`}
            />
          </div>
        </section>

        {/* ── F. Gift Wrapping ───────────────────────────────────────────────── */}
        <section className="card-section space-y-4 p-6">
          <h2 className="border-b border-neutral-100 pb-2 text-lg font-semibold font-display">Gift Wrapping</h2>

          <div className="flex items-center gap-2">
            <input
              id="offersGiftWrapping"
              name="offersGiftWrapping"
              type="checkbox"
              defaultChecked={fullSeller.offersGiftWrapping}
              className={checkboxClass}
            />
            <label htmlFor="offersGiftWrapping" className="text-sm">
              I offer gift wrapping
            </label>
          </div>

          <div>
            <label htmlFor="profile-gift-wrapping-price" className="block text-sm font-medium mb-1">
              Gift wrapping price (USD)
            </label>
            <input
              id="profile-gift-wrapping-price"
              aria-describedby="gift-wrap-price-hint"
              type="text"
              inputMode="decimal"
              pattern={"\\d+(\\.\\d{1,2})?|\\.\\d{1,2}"}
              name="giftWrappingPriceCents"
              autoComplete="off"
              defaultValue={
                fullSeller.giftWrappingPriceCents != null
                  ? (fullSeller.giftWrappingPriceCents / 100).toFixed(2)
                  : ""
              }
              placeholder="e.g. 5.00"
              className={`${inputClass} w-40`}
            />
            <p id="gift-wrap-price-hint" className="mt-1 text-sm text-muted-foreground">
              When enabled, a blank price means free gift wrapping.
            </p>
          </div>
        </section>

        {/* ── G. FAQs ───────────────────────────────────────────────────────── */}
        <section className="card-section space-y-4 p-6">
          <h2 className="border-b border-neutral-100 pb-2 text-lg font-semibold font-display">FAQs</h2>
          <ShopFaqEditor key={fullSeller.faqs.map((faq) => faq.id).join()} faqs={fullSeller.faqs.map(({ id, question, answer }) => ({ id, question, answer }))} />
        </section>

        {/* ── H. Featured Listings ──────────────────────────────────────────── */}
        <section className="card-section space-y-4 p-6">
          <div>
            <h2 className="border-b border-neutral-100 pb-2 text-lg font-semibold font-display">Featured Listings</h2>
            <p className="mt-1 text-sm text-neutral-500">
              Choose up to {SELLER_FEATURED_LISTING_LIMIT} active listings for the top of your profile.
            </p>
          </div>
          {eligibleListings.length === 0 ? (
            <p className="text-sm text-neutral-500">No public, orderable listings are available to feature.</p>
          ) : (
            <FeaturedListingEditor
              key={featured.join()}
              listings={eligibleListings.map((listing) => ({ id: listing.id, title: listing.title, photoUrl: listing.photos[0]?.url ?? null }))}
              featuredIds={featured}
              hiddenIds={(fullSeller.featuredListingIds ?? []).filter((id) => !eligibleListingIds.has(id))}
            />
          )}
        </section>

        {/* Pinned on every size, so a long page never hides the only Save.
            On phones it floats clear of the bottom edge: a bar touching that
            edge makes iOS Safari paint its toolbar area a solid colour. */}
        <div className="sticky mx-[2vw] bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-40 rounded-[1.75rem] border border-[#2C1F1A]/10 bg-[#F7F5F0]/95 p-2 shadow-[0_18px_40px_-20px_rgba(44,31,26,0.55)] backdrop-blur-md sm:mx-0 sm:bottom-4 sm:flex sm:items-center sm:justify-between sm:gap-4 sm:rounded-2xl sm:px-4 sm:py-3">
          <p className="hidden text-sm text-neutral-600 sm:block">Your changes save when you press Save profile.</p>
          <SubmitButton className="btn btn-primary w-full sm:w-auto" pendingLabel="Saving…">
            Save profile
          </SubmitButton>
        </div>
      </ActionForm>
    </main>
  );
}

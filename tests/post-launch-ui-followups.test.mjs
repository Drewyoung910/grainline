import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { listingDomainPreparationMigrationPath } from "./helpers/listing-domain-preparation-migration-path.mjs";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("post-launch UI follow-ups", () => {
  it("keeps Clerk OAuth callbacks on path routing in App Router catch-all pages", () => {
    assert.match(source("src/app/sign-in/[[...sign-in]]/page.tsx"), /routing="path"/);
    assert.match(source("src/app/sign-in/[[...sign-in]]/page.tsx"), /path="\/sign-in"/);
    assert.match(source("src/app/sign-up/[[...sign-up]]/page.tsx"), /routing="path"/);
    assert.match(source("src/app/sign-up/[[...sign-up]]/page.tsx"), /path="\/sign-up"/);
  });

  it("refreshes Stripe Connect status after hosted onboarding returns", () => {
    const wizard = source("src/app/dashboard/onboarding/OnboardingWizard.tsx");
    const statusRoute = source("src/app/api/stripe/connect/status/route.ts");
    const sellerButton = source("src/app/dashboard/seller/StripeConnectButton.tsx");

    assert.match(wizard, /\/api\/stripe\/connect\/status/);
    assert.match(wizard, /stripe_return=1/);
    assert.match(sellerButton, /\/dashboard\/seller\?stripe_return=1/);
    assert.match(statusRoute, /stripe\.accounts\.retrieve/);
    assert.match(statusRoute, /mirrorStripeChargesEnabled/);
    assert.match(statusRoute, /route: "\/api\/stripe\/connect\/status"/);
  });

  it("keeps shop identity and workshop gallery canonical on the shop profile page", () => {
    const settings = source("src/app/dashboard/seller/page.tsx");
    const profile = source("src/app/dashboard/profile/page.tsx");

    assert.doesNotMatch(settings, /name="displayName"/);
    assert.doesNotMatch(settings, /name="bio"/);
    assert.doesNotMatch(settings, /GalleryUploader/);
    assert.match(profile, /GalleryUploader/);
    assert.match(profile, /galleryImageUrlsTouched/);
    assert.match(profile, /Workshop gallery/);
  });

  it("keeps private street addresses manual while workshop search stays locality-only", () => {
    assert.doesNotMatch(source("src/components/ShippingAddressForm.tsx"), /AddressAutocomplete|address\/autocomplete/);
    assert.match(source("src/components/LocationPicker.tsx"), /SellerLocationSearch/);
    assert.match(source("src/components/SellerLocationSearch.tsx"), /\/api\/seller\/location\/search/);
    assert.doesNotMatch(source("src/components/SellerShipFromAddressFields.tsx"), /AddressAutocomplete|address\/autocomplete/);
    assert.match(source("src/components/ShippingAddressForm.tsx"), /autoComplete="address-line1"/);
    assert.match(source("src/components/SellerShipFromAddressFields.tsx"), /autoComplete="address-line1"/);
    assert.match(source("src/app/api/seller/location/search/route.ts"), /normalizeSellerLocationSearchQuery/);
    assert.match(source("src/lib/sellerLocationSearchState.ts"), /broad US locality or postal code/);
  });

  it("allows seller blog publishing before Stripe but requires an actual seller profile", () => {
    const page = source("src/app/dashboard/blog/new/page.tsx");
    assert.match(page, /if \(!isStaff && !seller\) redirect\("\/dashboard"\)/);
    assert.match(page, /Create a maker profile before publishing blog posts/);
    assert.doesNotMatch(page, /chargesEnabled/);
  });

  it("shows the Guild Master path before Guild Member approval and avoids sparkle icons", () => {
    const verification = source("src/app/dashboard/verification/page.tsx");
    const dashboard = source("src/components/WorkspaceSidebar.tsx");

    assert.match(verification, /GUILD_MASTER_PREVIEW_REQUIREMENTS/);
    assert.match(verification, /Available after Guild Member approval/);
    assert.doesNotMatch(dashboard, /Sparkles/);
    assert.match(dashboard, /Shield/);
  });

  it("keeps icon-only Guild badges accessible", () => {
    const badge = source("src/components/GuildBadge.tsx");

    assert.match(badge, /const label = isMember \? "Guild Member" : "Guild Master"/);
    assert.match(badge, /aria-label=\{label\}/);
    assert.match(badge, /title=\{label\}/);
  });

  it("keeps profile media uploaders aligned with the design system", () => {
    for (const path of [
      "src/components/ProfileBannerUploader.tsx",
      "src/components/ProfileAvatarUploader.tsx",
      "src/components/ProfileWorkshopUploader.tsx",
    ]) {
      const text = source(path);
      assert.match(text, /border-neutral-200/);
      assert.match(text, /btn btn-sm btn-primary/, "uploads use the shared button");
      assert.doesNotMatch(text, /bg-black/);
    }
  });

  it("keeps search dropdowns useful even when data-backed popular tags are empty", () => {
    const searchBar = source("src/components/SearchBar.tsx");
    const blogSearchBar = source("src/components/BlogSearchBar.tsx");
    const globals = source("src/app/globals.css");

    assert.match(searchBar, /FALLBACK_POPULAR_SEARCHES/);
    assert.match(searchBar, /popularSearchPresentation\(\{/);
    assert.match(searchBar, /popularLoadedRef\.current \|\| popularLoadingRef\.current/);
    assert.match(searchBar, /onPointerEnter=\{\(\) => void loadPopularTags\(\)\}/);
    assert.match(searchBar, /aria-label="Clear search"/);
    assert.match(searchBar, /params\.delete\("q"\)/);
    assert.match(searchBar, /openDropdown\(\)/);
    assert.match(globals, /@keyframes search-pop-in/);
    assert.match(globals, /\.animate-search-pop-out/);
    assert.match(blogSearchBar, /FALLBACK_BLOG_TOPICS/);
    assert.match(blogSearchBar, /popularTags\.length > 0 \? popularTags : FALLBACK_BLOG_TOPICS/);
    assert.match(blogSearchBar, /aria-label="Search"/);
    assert.match(blogSearchBar, /group-hover:bg-neutral-100/);
    assert.match(blogSearchBar, /group-active:bg-neutral-200\/70/);
  });

  it("invalidates popular search caches when public listing or blog visibility changes", () => {
    assert.match(source("src/lib/searchCache.ts"), /popular-listing-tags/);
    assert.match(source("src/lib/searchCache.ts"), /popular-blog-tags/);
    assert.match(source("src/lib/popularBlogTags.ts"), /unstable_cache/);
    assert.match(source("src/app/dashboard/listings/new/page.tsx"), /revalidateListingSearchCaches/);
    assert.match(source("src/app/dashboard/listings/[id]/edit/page.tsx"), /revalidateListingSearchCaches/);
    assert.match(source("src/app/dashboard/listings/actions.ts"), /revalidateListingSearchCaches/);
    assert.match(source("src/app/api/admin/listings/[id]/review/route.ts"), /revalidateListingSearchCaches/);
    assert.match(source("src/app/api/listings/[id]/stock/route.ts"), /refreshCommittedInventoryCaches/);
    assert.match(source("src/app/dashboard/blog/new/page.tsx"), /revalidateBlogSearchCaches/);
    assert.match(source("src/app/dashboard/blog/[id]/edit/page.tsx"), /revalidateBlogSearchCaches/);
  });

  it("uses the site's pill buttons and an espresso progress bar in the onboarding wizard", () => {
    const wizard = source("src/app/dashboard/onboarding/OnboardingWizard.tsx");
    assert.match(wizard, /btn btn-primary/);
    assert.match(wizard, /h-full bg-\[#2C1F1A\]/);
    assert.doesNotMatch(wizard, /bg-\[#635bff\]/);
    assert.doesNotMatch(wizard, /bg-amber-500 hover:bg-amber-600/);
  });

  it("keeps browse and mobile detail photos at 4:5 while showing the full desktop photo", () => {
    assert.match(source("src/components/ListingCard.tsx"), /aspect-\[4\/5\]/);
    const gallery = source("src/components/ListingGallery.tsx");
    // The frame height is shared with the loading skeleton, so the two can't drift.
    const frame = source("src/lib/photoMotion.ts");
    assert.match(gallery, /LISTING_GALLERY_FRAME_HEIGHT/);
    assert.match(source("src/app/listing/[id]/loading.tsx"), /LISTING_GALLERY_FRAME_HEIGHT/);
    assert.match(gallery, /className={`h-full w-full object-cover lg:object-contain /);
    assert.match(gallery, /touch-pinch-zoom rounded-xl/);
    assert.match(gallery, /overflow-hidden rounded-xl/);
    assert.match(frame, /aspect-\[4\/5\] h-auto/);
    assert.match(frame, /calc\(100svh-var\(--site-header-offset\)-14rem\),30rem/);
    assert.doesNotMatch(gallery, /h-\[350px\]|h-\[400px\]|h-\[500px\]/);
    // Upload-time crop is intentionally NOT forced on listing photos so the
    // lightbox can show the original aspect. Cards crop via CSS object-cover.
    // Match the actual UploadButton element — endpoint immediately followed by
    // `appearance` (or other non-cropAspect prop) means cropAspect is NOT set.
    const photoManager = source("src/components/PhotoManager.tsx");
    assert.match(photoManager, /<UploadButton\s+endpoint="listingImage"\s+appearance/);
    assert.doesNotMatch(source("src/app/dashboard/listings/[id]/edit/page.tsx"), /AddPhotosButton/);
    // Re-crop affordances still pass cropAspect={4/5} so sellers can opt in to
    // 4:5 thumbnail framing on existing photos.
    assert.match(photoManager, /<ImageRecropButton[\s\S]*?cropAspect=\{4 \/ 5\}/);
    assert.match(source("src/components/EditPhotoGrid.tsx"), /<ImageRecropButton[\s\S]*?cropAspect=\{4 \/ 5\}/);
  });

  it("keeps made-to-order variants from exposing stock checkboxes", () => {
    const variant = source("src/components/VariantEditor.tsx");
    const variantState = source("src/lib/variantEditorState.ts");
    const wrapper = source("src/components/ListingTypeVariantSection.tsx");
    assert.match(wrapper, /onListingTypeChange=\{setType\}/);
    assert.match(variant, /listingType = "MADE_TO_ORDER"/);
    assert.match(variant, /!isMadeToOrder &&/);
    assert.match(variant, /serializeVariantGroups\(groups, isMadeToOrder\)/);
    assert.match(variantState, /inStock: isMadeToOrder \? true : option\.inStock/);
  });

  it("keeps variant price typing raw until blur", () => {
    const variant = source("src/components/VariantEditor.tsx");
    const variantState = source("src/lib/variantEditorState.ts");
    assert.match(variantState, /priceDraft\?: string/);
    assert.match(variant, /updateOption\(gi, oi, "priceDraft", e\.target\.value\)/);
    assert.match(variant, /focusedPriceKey/);
    assert.match(variant, /focusedPriceKey === key[\s\S]*?toFixed\(2\)/);
    assert.doesNotMatch(variant, /focusedPriceKey === key[^\n]*String\(opt\.priceAdjustCents \/ 100\)/);
    assert.match(variant, /onBlur=/);
    assert.doesNotMatch(variant, /value=\{opt\.priceAdjustCents === 0 \? "" : \(opt\.priceAdjustCents \/ 100\)\.toFixed\(2\)\}/);
  });

  it("prevents accidental listing form submit and restores values after server errors", () => {
    const actionForm = source("src/components/ActionForm.tsx");
    assert.match(actionForm, /preventEnterSubmit/);
    assert.match(actionForm, /preserveOnError/);
    assert.match(actionForm, /restoreFormValues/);
    assert.match(actionForm, /field\.type === "file"/);
    assert.match(actionForm, /field\.checked = values\?\.some/);
    assert.match(source("src/app/dashboard/listings/new/page.tsx"), /preventEnterSubmit preserveOnError/);
    assert.match(source("src/app/dashboard/listings/[id]/edit/page.tsx"), /preventEnterSubmit preserveOnError/);
    assert.match(source("src/app/dashboard/listings/custom/page.tsx"), /preventEnterSubmit preserveOnError/);
  });

  it("uses one left disclosure marker in listing shop policies", () => {
    assert.doesNotMatch(source("src/app/listing/[id]/page.tsx"), /▾/);
  });

  it("keeps light avatars visible on light surfaces", () => {
    assert.doesNotMatch(source("src/app/seller/[id]/page.tsx"), /ring-white/);
    assert.match(source("src/app/seller/[id]/page.tsx"), /ring-4 ring-\[#F7F5F0\] shadow-sm/);
    // The header trigger is the one avatar with a hairline (its hover cue);
    // thread avatars sit on a cream disc instead of a hairline.
    assert.match(source("src/components/UserAvatarMenu.tsx"), /ring-1 ring-current\/25 shadow-sm/);
    assert.match(source("src/components/UserAvatarMenu.tsx"), /borderRadius: "9999px"/);
    assert.match(source("src/components/ThreadMessages.tsx"), /h-8 w-8 items-center justify-center overflow-hidden rounded-full bg-\[#EFEAE0\]/);
  });

  it("uses direct order message links and touch-friendly listing gallery controls", () => {
    const buyerOrder = source("src/app/dashboard/orders/[id]/page.tsx");
    const gallery = source("src/components/ListingGallery.tsx");

    assert.match(buyerOrder, /href=\{messageHref\}/);
    assert.doesNotMatch(buyerOrder, /href="\/messages"[\s\S]*Message maker/);
    assert.match(gallery, /touch-pan-y/);
    const navigation = source("src/lib/usePhotoNavigation.ts");
    assert.match(gallery, /usePhotoSwipe[\s\S]*mainPhotoRef : undefined/);
    assert.match(gallery, /usePhotoNavigation\(lightboxOpen, photos.length, setLightboxIndex, dialogRef\)/);
    assert.match(navigation, /addEventListener\("touchmove"/);
    assert.match(navigation, /passive: false/);
    assert.match(navigation, /horizontalLocked/);
    assert.match(navigation, /event\.preventDefault\(\)/);
    assert.match(gallery, /aria-label="Previous photo"/);
    assert.match(gallery, /aria-label="Next photo"/);
    assert.match(gallery, /left-0 top-0 inline-flex h-11 w-11/);
    assert.match(gallery, /hidden min-h-11 min-w-11[\s\S]*lg:inline-flex lg:group-hover\/gallery:opacity-100/);
  });

  it("keeps listing detail constrained on narrow mobile viewports", () => {
    const listingPage = source("src/app/listing/[id]/page.tsx");
    const purchasePanel = source("src/components/ListingPurchasePanel.tsx");
    const variantSelector = source("src/components/VariantSelector.tsx");

    assert.match(listingPage, /overflow-x-hidden/);
    assert.match(listingPage, /grid min-w-0/);
    assert.match(listingPage, /min-w-0 overflow-x-hidden/);
    assert.match(purchasePanel, /min-w-0 space-y-4 overflow-x-hidden/);
    assert.match(variantSelector, /flex min-w-0 flex-wrap gap-2/);
    assert.match(variantSelector, /max-w-full whitespace-normal break-words/);
  });

  it("queues and promptly processes Stripe order confirmations through the shared worker", () => {
    const webhook = source("src/app/api/stripe/webhook/route.ts");

    assert.match(webhook, /sendOrderTransactionalEmailWithFallback/);
    assert.match(
      webhook,
      /processNewlyEnqueuedEmailOutboxJob\(\s*enqueued,\s*processEmailOutboxJobById/,
    );
    assert.doesNotMatch(webhook, /sendRenderedEmail\(/);
    assert.match(webhook, /enqueueEmailOutbox/);
    assert.match(webhook, /renderOrderConfirmedBuyerEmail/);
    assert.match(webhook, /renderOrderConfirmedSellerEmail/);
    assert.match(webhook, /renderFirstSaleCongratsEmail/);
    assert.match(webhook, /shouldSendEmail\(sellerUserId, "EMAIL_NEW_ORDER"\)/);
    assert.match(webhook, /dedupKey: `order-confirmed-buyer:\$\{order\.orderId\}`/);
    assert.match(webhook, /dedupKey: `order-confirmed-seller:\$\{order\.orderId\}`/);
    assert.match(webhook, /dedupKey: firstSaleCongratsDedupKey\(order\.sellerProfileId\)/);
  });

  it("supports workshop gallery alt text, reordering, and buyer-facing alt attributes", () => {
    const galleryUploader = source("src/components/GalleryUploader.tsx");
    const profilePage = source("src/app/dashboard/profile/page.tsx");
    const sellerGallery = source("src/components/SellerGallery.tsx");
    const schema = source("prisma/schema.prisma");

    assert.match(schema, /galleryAltTexts\s+String\[\]\s+@default\(\[\]\)/);
    assert.match(galleryUploader, /name="galleryAltTexts"/);
    assert.match(galleryUploader, /draggable/);
    assert.match(galleryUploader, /Move gallery image/);
    assert.match(galleryUploader, /Save alt text/);
    assert.match(profilePage, /galleryAltTexts/);
    assert.match(sellerGallery, /imageAltTexts/);
    assert.match(sellerGallery, /alt=\{url\.alt \|\| `Gallery image \$\{i \+ 1\}`\}/);
  });

  it("uses solid warm-cream page backgrounds instead of page-wide amber gradients", () => {
    assert.match(source("src/components/Header.tsx"), /bg-\[#F7F5F0\]/);
    assert.match(source("src/app/page.tsx"), /bg-\[#F7F5F0\]/);
    assert.match(source("src/app/browse/page.tsx"), /bg-\[#F7F5F0\]/);
    assert.match(source("src/app/listing/[id]/page.tsx"), /bg-\[#F7F5F0\]/);
    // The only header gradient is the small dark scrim over the homepage
    // photo; no page-wide amber gradients.
    assert.doesNotMatch(source("src/components/Header.tsx"), /bg-gradient-to-b[^"`]*from-amber/);
  });

  it("adds order timeline context without a redundant payment-confirmed step", () => {
    const timeline = source("src/components/OrderTimeline.tsx");
    const buyerOrder = source("src/app/dashboard/orders/[id]/page.tsx");
    const sellerOrder = source("src/app/dashboard/sales/[orderId]/page.tsx");

    assert.match(timeline, /Estimated delivery:/);
    assert.match(timeline, /processingWindowDetail/);
    assert.match(buyerOrder, /estimatedDeliveryDate=\{order\.estimatedDeliveryDate\}/);
    assert.match(sellerOrder, /processingTimeMinDays=\{processingMins\.length/);
    assert.doesNotMatch(timeline, /Payment confirmed/);
  });

  it("renames the staff reconciliation queue away from old flagged-order wording", () => {
    assert.match(source("src/app/admin/flagged/page.tsx"), /Orders Needing Review/);
    assert.match(source("src/app/admin/layout.tsx"), /Orders Needing Review/);
    assert.match(source("src/components/AdminMobileNav.tsx"), /Needs Review/);
    assert.doesNotMatch(source("src/app/admin/flagged/page.tsx"), /No flagged orders/);
    assert.doesNotMatch(source("src/app/dashboard/orders/[id]/page.tsx"), /shipping detail change/);
    assert.doesNotMatch(source("src/app/dashboard/sales/[orderId]/page.tsx"), /Shipping address or rate changed/);
    assert.doesNotMatch(source("src/app/admin/orders/[id]/page.tsx"), /Shipping address or rate changed/);
    assert.match(source("src/app/admin/orders/[id]/page.tsx"), /This order has a staff review hold/);
  });

  it("dashboard listing card click goes to public path for active and to preview URL for non-public statuses", () => {
    const dashboard = source("src/app/dashboard/listings/(manage)/page.tsx");
    // The card link branches on isPublicStatus and appends ?preview=1 for the
    // owner-preview case so DRAFT/HIDDEN/REJECTED/PENDING_REVIEW don't 404.
    assert.match(dashboard, /isPublicStatus = l\.status === "ACTIVE" \|\| l\.status === "SOLD" \|\| l\.status === "SOLD_OUT"/);
    assert.match(dashboard, /\?preview=1`/);
    const workshopData = source("src/lib/workshopData.ts");
    assert.match(workshopData, /listingOwnerWorkshopPage\(actorUserId, \{/);
    assert.match(source("src/lib/listingOwnerAccess.ts"),
      /function listingOwnerWorkshopPage\([\s\S]*?summaryRowsReader\(\{[^}]*includeArchived: false/);
    assert.doesNotMatch(workshopData, /prisma\.listing\./);
  });

  it("AI alt-text backfill helper exists and is wired into every reviewListingWithAI path", () => {
    const helper = source("src/lib/photoAltTextBackfill.ts");
    const publishActions = source("src/app/seller/[id]/shop/actions.ts");
    const editPage = source("src/app/dashboard/listings/[id]/edit/page.tsx");
    const newPage = source("src/app/dashboard/listings/new/page.tsx");
    const customPage = source("src/app/dashboard/listings/custom/page.tsx");
    const addPhotosRoute = source("src/app/api/listings/[id]/photos/route.ts");
    const listingAuthority = source(listingDomainPreparationMigrationPath());

    assert.match(helper, /export async function backfillEmptyAltTexts/);
    assert.match(helper, /withDbUserContext\(actorUserId/);
    assert.match(helper, /grainline_listing_owner_alt_text_backfill/);
    assert.match(helper, /reviewedImageUrls\.length > 10/);
    assert.doesNotMatch(helper, /(?:prisma|client)\.photo\.(?:findMany|updateMany)/);
    assert.match(listingAuthority, /source_photo_urls IS DISTINCT FROM p_reviewed_image_urls/);
    assert.match(listingAuthority, /photo\."altText" IS NULL OR photo\."altText" = ''/);
    assert.match(helper, /import \{ logServerError \} from "@\/lib\/serverErrorLogger"/);
    assert.match(helper, /source: "photo_alt_text_backfill"/);
    assert.doesNotMatch(helper, /Sentry\.captureException/);
    assert.doesNotMatch(helper, /console\.error\(/);
    assert.match(publishActions, /import \{ backfillEmptyAltTexts \}/);
    assert.match(publishActions, /backfillEmptyAltTexts\(listing\.seller\.userId, listing\.id, aiResult\.altTexts, reviewedImageUrls\)/);
    // Edit page intentionally runs AI re-review on Save for ACTIVE listings.
    // The old immediate photo API is disabled so uploads/re-crops/reorders
    // cannot kick a seller into review before they press Save.
    assert.match(editPage, /backfillEmptyAltTexts/);
    const backfillCalls = editPage.match(/backfillEmptyAltTexts\(actor\.id, listingId, aiResult\.altTexts, reviewedImageUrls\)/g) ?? [];
    assert.equal(backfillCalls.length, 2, "expected both Save/review paths to use the actor-bound backfill authority");
    assert.match(editPage, /photoManifestJson/);
    assert.match(editPage, /updateListingOwnerContent\(tx, \{/);
    assert.match(editPage, /photos: photoManifest\.photos\.map/);
    assert.doesNotMatch(editPage, /tx\.photo\.(?:create|updateMany)/);
    assert.match(customPage, /import \{ backfillEmptyAltTexts \}/);
    assert.match(customPage, /backfillEmptyAltTexts\(seller\.userId, created\.id, aiResult\.altTexts, reviewedImageUrls\)/);
    assert.doesNotMatch(customPage, /prisma\.photo\.findMany\(\{\s*where: \{ listingId: created\.id \}/s);
    assert.doesNotMatch(addPhotosRoute, /reviewListingWithAI/);
    assert.doesNotMatch(addPhotosRoute, /listingPhotoAiRatelimit/);
    assert.doesNotMatch(addPhotosRoute, /status: ListingStatus\.PENDING_REVIEW/);
    assert.doesNotMatch(addPhotosRoute, /prisma\.photo\.createMany/);
    assert.match(addPhotosRoute, /status: HTTP_STATUS\.GONE/);
    // Catch returns now include altTexts so TypeScript can union the success
    // type without a property-missing error.
    const editAltTextsInCatch = editPage.match(/altTexts: \[\] as string\[\]/g) ?? [];
    assert.equal(editAltTextsInCatch.length, 1, "expected altTexts in the Save/review catch return");
    // New listing path was already there — sanity check it still backfills.
    assert.match(newPage, /aiResult\.altTexts/);
  });

  it("publish from edit redirects PENDING_REVIEW to preview URL with status-aware banner", () => {
    const editPage = source("src/app/dashboard/listings/[id]/edit/page.tsx");
    const listingPage = source("src/app/listing/[id]/page.tsx");

    // updateListing redirect: ACTIVE/SOLD/SOLD_OUT → public, PENDING_REVIEW →
    // preview URL, everything else → edit page with saved=1.
    assert.match(editPage, /finalStatus === ListingStatus\.PENDING_REVIEW/);
    assert.match(editPage, /\$\{publicListingPath\(listingId, finalTitle\)\}\?preview=1/);
    assert.match(editPage, /\?saved=1/);
    // saved=pending can remain in historical comments, but no redirect should use it.
    assert.doesNotMatch(editPage, /redirect\([^)]*saved=pending/);
    // Preview banner now branches on status so PENDING_REVIEW shows the right
    // "under review" message instead of the generic preview message.
    assert.match(listingPage, /listing\.status === "PENDING_REVIEW"/);
    assert.match(listingPage, /Under review/);
  });

  it("header uses a wider container and lets the desktop search fill its slot", () => {
    const header = source("src/components/Header.tsx");
    assert.match(header, /max-w-\[1600px\]/);
    assert.doesNotMatch(header, /max-w-6xl/);
    // Search grows to the reviewed 820px cap, the text nav follows it, and
    // the tools sit at the far right without an oversized avatar gap.
    assert.match(header, /data-header-search-slot className="flex min-w-\[240px\] max-w-\[820px\] flex-1"/);
    assert.match(header, /data-header-actions className="ml-auto flex shrink-0 items-center gap-2"/);
  });

  it("keeps metro SEO page widths matched to their content density", () => {
    const metroBrowse = source("src/app/browse/[metroSlug]/page.tsx");
    const metroCategory = source("src/app/browse/[metroSlug]/[category]/page.tsx");
    const makersMetro = source("src/app/makers/[metroSlug]/page.tsx");
    const commissionParam = source("src/app/commission/[param]/page.tsx");
    const docs = source("CLAUDE.md");

    for (const gridPage of [metroBrowse, metroCategory, makersMetro]) {
      assert.match(gridPage, /max-w-\[1600px\]/);
      assert.match(gridPage, /font-display text-3xl/);
    }

    assert.match(commissionParam, /<main className="max-w-4xl mx-auto px-4 sm:px-6 pb-16 pt-8">/);
    assert.match(commissionParam, /font-display text-3xl/);
    assert.match(docs, /metro branch of `\/commission\/\[param\]` intentionally stays `max-w-4xl`/);
    assert.doesNotMatch(docs, /metro branch of `\/commission\/\[param\]` use `max-w-\[1600px\]`/);
  });

  it("ImageCropModal renders through a portal so re-crop pointer events don't bubble into draggable parents", () => {
    const modal = source("src/components/ImageCropModal.tsx");
    assert.match(modal, /import \{ createPortal \} from "react-dom"/);
    assert.match(modal, /createPortal\(modal, document\.body\)/);
    // Mount guard prevents SSR mismatch — ensures portal only renders client-side.
    assert.match(modal, /const \[mounted, setMounted\] = React\.useState\(false\)/);
  });

  it("EditPhotoGrid stages photo changes in the listing form until Save", () => {
    const grid = source("src/components/EditPhotoGrid.tsx");
    const docs = source("CLAUDE.md");
    // Photo interactions stay client-side until the parent edit form submits
    // photoManifestJson to updateListing.
    assert.match(grid, /photosKey = initialPhotos\.map\(\(p\) => `\$\{p\.id\}:\$\{p\.url\}`\)\.join\("\|"\)/);
    assert.match(grid, /useEffect\(\(\) => \{[\s\S]*?setPhotos\(initialPhotos\)/);
    assert.match(grid, /name="photoManifestJson"/);
    assert.match(grid, /Photo changes are staged until you press Save/);
    assert.doesNotMatch(grid, /onReorder/);
    assert.doesNotMatch(grid, /onDelete/);
    assert.doesNotMatch(grid, /onReplace/);
    assert.doesNotMatch(grid, /onSaveAltTexts/);
    // Alt-text merge keeps in-progress local edits per existing photo id.
    assert.match(grid, /const altTexts = \{[\s\S]*?p\.altText \?\? ""[\s\S]*?\.\.\.altEdits,/);
    assert.match(grid, /Object\.hasOwn\(prev, p\.id\).*next\[p\.id\] = prev\[p\.id\]/);
    assert.match(docs, /Do not reintroduce immediate server actions for reorder\/delete\/re-crop\/alt\s+text\./);
    assert.match(docs, /There is no separate "Save alt texts"\s+server action on the edit page\./);
    assert.doesNotMatch(docs, /Inline alt text editing per photo with "Save alt texts" button/);
    assert.doesNotMatch(docs, /saveAltTextsAction/);
  });

  it("ThreadMessages reconnects SSE without consuming the message-list polling budget", () => {
    const thread = source("src/components/ThreadMessages.tsx");
    const stream = source("src/app/api/messages/[id]/stream/route.ts");

    assert.match(thread, /es\.addEventListener\("reconnect"/);
    assert.match(thread, /scheduleReconnect\(100\)/);
    assert.match(thread, /Math\.min\(1000 \* \(2 \*\* Math\.min\(consecutiveFailures, 5\)\), 30_000\)/);
    assert.match(thread, /document\.addEventListener\("visibilitychange", onVisibilityChange\)/);
    assert.match(thread, /if \(closed \|\| document\.hidden\) return/);
    assert.doesNotMatch(thread, /window\.setInterval/);
    assert.doesNotMatch(thread, /startPolling/);
    assert.match(stream, /event: reconnect\\ndata: \{\}\\n\\n/);
    assert.match(stream, /50_000/);
  });

  it("message thread uses card-section styling and shows a friendly empty state", () => {
    const threadPage = source("src/app/messages/[id]/page.tsx");
    const thread = source("src/components/ThreadMessages.tsx");
    // The thread uses the page's cream canvas and an open messenger layout.
    assert.match(threadPage, /overflow-x-clip bg-\[#F7F5F0\]/);
    // The site header scrolls away on threads (Header.tsx `pinned`), so a page
    // offset here would leave a strip of messages showing above this header.
    assert.match(threadPage, /sticky top-0 z-10/);
    // Messages scroll inside the pane rather than a card within a card.
    assert.match(thread, /touch-pan-y overflow-x-hidden overflow-y-auto overscroll-contain/);
    // Empty-state visual when there are no messages yet.
    assert.match(thread, /msgs\.length === 0 &&/);
    assert.match(thread, /Start the conversation/);
  });

  it("keeps launch polish surfaces on the dark cream system color", () => {
    const reviews = source("src/components/ReviewComposer.tsx");
    const sellerPage = source("src/app/seller/[id]/page.tsx");
    const customOrder = source("src/components/CustomOrderRequestForm.tsx");
    const composer = source("src/components/MessageComposer.tsx");
    const mapSection = source("src/components/MakersMapSection.tsx");
    const map = source("src/components/AllSellersMap.tsx");
    const globals = source("src/app/globals.css");

    assert.match(reviews, /bg-\[#EFEAE0\]/);
    assert.match(sellerPage, /bg-\[#EFEAE0\][\s\S]*?Shop Policies/);
    assert.match(sellerPage, /bg-\[#EFEAE0\][\s\S]*?FAQs/);
    assert.match(customOrder, /bg-\[#F7F5F0\]/);
    assert.match(composer, /bg-\[#F7F5F0\]/);
    assert.match(mapSection, /mobileInitialZoom=\{2\.05\}/);
    assert.match(map, /matchMedia\("\(max-width: 640px\)"\)/);
    assert.match(map, /resolvedInitialZoom/);
    assert.match(globals, /calc\(100% - 16px\)/);
    assert.doesNotMatch(globals, /calc\(100% - 32px\)/);
  });

  it("keeps the homepage map compact without shrinking the full map page", () => {
    const homepage = source("src/app/page.tsx");
    const mapSection = source("src/components/MakersMapSection.tsx");
    const allSellersMap = source("src/components/AllSellersMap.tsx");
    const mapPage = source("src/app/map/page.tsx");

    const homepageMapCall = homepage.match(/<MakersMapSection\b[\s\S]*?\/>/)?.[0];
    const sectionMapCall = mapSection.match(/<AllSellersMap\b[\s\S]*?\/>/)?.[0];
    const fallbackCall = allSellersMap.match(/<MapFallback\b[\s\S]*?\/>/)?.[0];
    const explorer = source("src/components/MakersMapExplorer.tsx");
    const fullMapCall = explorer.match(/<AllSellersMap\b[\s\S]*?\/>/)?.[0];

    assert.ok(homepageMapCall, "homepage should render MakersMapSection");
    assert.ok(sectionMapCall, "MakersMapSection should render AllSellersMap");
    assert.ok(fallbackCall, "AllSellersMap should retain a WebGL fallback");
    assert.ok(fullMapCall, "the full map explorer should render AllSellersMap");

    assert.match(homepageMapCall, /\bcompact\b/);
    assert.match(mapSection, /compact = false/);
    assert.match(mapSection, /compact\?: boolean/);
    assert.match(mapSection, /h-\[300px\] sm:h-\[320px\] lg:h-\[340px\]/);
    assert.match(mapSection, /h-\[420px\]/);
    assert.match(sectionMapCall, /height="100%"/);
    assert.match(fallbackCall, /className="[^"]*h-full/);
    assert.match(fallbackCall, /className="[^"]*w-full/);
    assert.match(allSellersMap, /className="relative h-full"/);
    // Both map actions use the shared pill buttons (46px tall).
    assert.equal((mapSection.match(/className="btn btn-(?:primary|secondary)[^"]*"/g) ?? []).length, 2);
    assert.match(mapSection, /grid grid-cols-2/);

    assert.match(allSellersMap, /height = 520/);
    assert.match(mapPage, /<MakersMapExplorer points=\{points\}/);
    // The frame sets the height, and the list reports what the map shows.
    assert.match(fullMapCall, /height="100%"/);
    assert.match(fullMapCall, /onVisiblePointsChange=\{onVisiblePointsChange\}/);
    assert.match(explorer, /lg:h-\[clamp\(30rem,74dvh,46rem\)\]/);
    assert.doesNotMatch(fullMapCall, /\bcompact\b/);
  });

  it("uses the database-maintained public blog identity mirrors", () => {
    const homepage = source("src/app/page.tsx");

    assert.match(
      homepage,
      /authorName:\s*true,[\s\S]*authorImageUrl:\s*true,[\s\S]*authorSellerName:\s*true,[\s\S]*authorSellerAvatarUrl:\s*true/,
      "homepage blog queries should load the maintained public author identity",
    );
    assert.match(homepage, /publicBlogAuthorPresentation\(p, "Former author"\)/);
    assert.doesNotMatch(
      homepage,
      /sellerProfile:\s*\{\s*select:\s*\{\s*displayName:\s*true,\s*avatarImageUrl:\s*true/,
    );
  });

  it("keeps text entry on the shared field-focus contract without local halos", () => {
    const globals = source("src/app/globals.css");
    const blogComment = source("src/components/BlogCommentForm.tsx");
    const messageComposer = source("src/components/MessageComposer.tsx");
    const docs = source("CLAUDE.md");

    const textFocus = /:where\(input, textarea, select, \[contenteditable="true"\]\):not\([^\n]+\):focus-visible\s*\{([^}]+)\}/.exec(globals)?.[1];
    assert.ok(textFocus, "text entry retains its shared focus rule");
    assert.match(textFocus, /outline: none;/);
    // Drew, 2026-12-13 and 14: not a dark outline, and not a crisp ring. A soft
    // oak light, defined once and shared by fields and the shells around them.
    const everyday = globals.slice(0, globals.indexOf("@media (prefers-contrast: more)"));
    assert.match(everyday, /--field-focus-edge: rgb\(195 154 104 \/ 0\.45\);/);
    const glow = /--field-focus-glow: ([^;]+);/.exec(everyday)?.[1] ?? "";
    assert.match(glow, /^0 0 22px /);
    assert.doesNotMatch(glow, /0 0 0 \d/, "a spread with no blur draws a ring");
    assert.match(globals, /@media \(prefers-contrast: more\) \{\s*:root \{\s*--field-focus-edge: #7a5527;/);
    assert.equal(globals.match(/border-color: var\(--field-focus-edge\);/g)?.length, 2, "fields and field shells share one edge");
    assert.equal(globals.match(/box-shadow: var\(--field-focus-glow\);/g)?.length, 2, "and one glow");
    assert.match(globals, /@utility field-shell \{[\s\S]*?&:focus-within/);
    assert.doesNotMatch(globals, /border-color: #a8a29e;/);
    assert.match(messageComposer, /field-shell/);
    assert.doesNotMatch(messageComposer, /focus-within:/);
    assert.match(globals, /:where\(\[tabindex="-1"\]\):focus \{\s*outline: none;/);
    assert.match(globals, /outline: 2px solid #78716c;/, "keyboard focus remains visible without espresso frames");
    assert.match(blogComment, /rounded-md border border-neutral-200 bg-white/);
    assert.doesNotMatch(blogComment, /focus:border|focus:ring/);
    for (const path of [
      "src/components/SellerNotesForm.tsx",
      "src/components/InventoryQuantityControl.tsx",
      "src/components/BanUserButton.tsx",
      "src/app/admin/users/page.tsx",
    ]) {
      assert.doesNotMatch(source(path), /focus(?:-visible)?:ring/, `${path} inherits the shared field focus`);
    }
    // The composer is a pill: the field is borderless and the pill takes the
    // shared focus edge.
    assert.doesNotMatch(messageComposer, /focus:border|focus:ring/);
    assert.match(docs, /Blog comment form[\s\S]*inherits the sitewide text-field focus treatment/);
    assert.match(docs, /MessageComposer\.tsx[\s\S]*sitewide field-focus treatment/);
    assert.doesNotMatch(docs, /Blog comment form[\s\S]{0,160}focus:border-stone-500/);
  });

  it("keeps the Fable newsletter and follow CTA placement honest", () => {
    const homepage = source("src/app/page.tsx");
    const blogPost = source("src/app/blog/[slug]/page.tsx");
    const following = source("src/app/account/following/page.tsx");
    const docs = source("CLAUDE.md");

    assert.doesNotMatch(homepage, /NewsletterSignup/);
    assert.match(homepage, /import \{ getCachedPublicSellerStats \} from "@\/lib\/publicSellerStats"/);
    assert.match(homepage, /import FollowButton from "@\/components\/FollowButton"/);
    assert.match(homepage, /sellerPublicFeaturedMakers\(\)/);
    assert.match(homepage, /spotlight\.storyBody \?\? spotlight\.bio/);
    assert.match(homepage, /spotlight\.yearsInBusiness/);
    assert.match(homepage, /spotlight\.createdAt/);
    assert.match(homepage, /home-featured-makers-v5/);
    assert.match(homepage, /spotlight\.isFoundingMaker/);
    assert.match(homepage, /spotlight\.foundingMakerNumber/);
    assert.match(homepage, /const featuredMakerIds = featuredMakers\.map\(\(\{ maker \}\) => maker\.id\)/);
    assert.match(homepage, /sellerPublicFollowStateBatch\(\s*featuredMakerIds,\s*meDbId \?\? undefined,\s*\)/);
    assert.match(homepage, /followStates\.map\(\(state\) => \[state\.sellerProfileId, state\.followerCount\]\)/);
    assert.match(homepage, /followStates\.filter\(\(state\) => state\.following\)\.map\(\(state\) => state\.sellerProfileId\)/);
    assert.match(homepage, /getCachedPublicSellerStats\(featuredMakers\[0\]\.maker\.id\)/);
    assert.match(homepage, /<h2 className="font-display text-2xl font-semibold sm:text-3xl">In the Workshop<\/h2>/);
    assert.match(homepage, /href=\{publicSellerPath\(spotlight\.id, spotlight\.displayName\)\}[\s\S]*Visit the Workshop[\s\S]*<ChevronRight size=\{14\} className="[^"]*group-hover:translate-x-0\.5[^"]*" \/>/);
    assert.match(homepage, /hover:underline[\s\S]*Visit the Workshop/);
    assert.match(homepage, /meDbId !== spotlight\.userId && \(/);
    assert.match(homepage, /initialFollowing=\{featuredFollowing\.has\(spotlight\.id\)\}/);
    assert.match(homepage, /initialCount=\{featuredFollowerCounts\.get\(spotlight\.id\) \?\? 0\}/);
    assert.match(homepage, /meDbId !== also\.userId && \(/);
    assert.match(homepage, /initialFollowing=\{featuredFollowing\.has\(also\.id\)\}/);
    assert.match(homepage, /hover:underline[\s\S]*Visit shop\s*<ChevronRight size=\{14\} className="[^"]*group-hover:translate-x-0\.5[^"]*" \/>/);
    assert.match(blogPost, /const isMakerPost = post\.authorType === "MAKER" && !!post\.sellerProfileId/);
    assert.match(blogPost, /const viewerIsAuthor = !!meId && post\.authorId === meId/);
    assert.match(blogPost, /!viewerIsAuthor && \(/);
    assert.match(blogPost, /<FollowButton[\s\S]*sellerProfileId=\{post\.sellerProfileId\}[\s\S]*initialCount=\{authorFollowerCount\}/);
    assert.match(blogPost, /<NewsletterSignup \/>/);
    assert.match(following, /href="\/account\/feed"[\s\S]*btn btn-sm btn-primary/);
    assert.doesNotMatch(following, /href="\/account\/feed"[\s\S]{0,160}text-amber-700/);
    assert.match(docs, /In the Workshop spotlight[\s\S]*getCachedPublicSellerStats\(\)[\s\S]*FollowButton/);
    assert.match(docs, /The homepage stops here; it intentionally does not render `NewsletterSignup`/);
    assert.match(docs, /maker posts show a Follow-the-maker card[\s\S]*staff posts show `NewsletterSignup`/);
  });

  it("keeps anchored public content clear of the sticky navigation", () => {
    const blogPost = source("src/app/blog/[slug]/page.tsx");
    const sellerPage = source("src/app/seller/[id]/page.tsx");

    assert.match(blogPost, /id=\{`comment-\$\{c\.id\}`\} data-scroll-anchor/);
    for (const section of ["shop", "about", "policies"]) {
      assert.match(
        sellerPage,
        new RegExp(`id="${section}"[^>]*data-scroll-anchor[^>]*scroll-mt-\\[calc\\(var\\(--site-header-offset\\)\\+3\\.75rem\\)\\]`),
      );
    }
  });

  it("hides inert blog discovery controls before launch but keeps an active type filter escapable", () => {
    const blog = source("src/app/blog/page.tsx");
    assert.match(blog, /const showDiscoveryControls = Boolean\(isSearching \|\| typeFilter \|\| total > 0\)/);
    assert.match(blog, /\{showDiscoveryControls && \([\s\S]*?<BlogSearchBar/);
    assert.match(blog, /No posts of this type yet/);
  });

  it("keeps the map maker card an overlay pinned to the map container", () => {
    const allSellersMap = source("src/components/AllSellersMap.tsx");
    const sellersMap = source("src/components/SellersMap.tsx");
    const makerCard = source("src/components/MakerMapCard.tsx");
    const makerCardReads = source("src/lib/makerMapCards.ts");
    const mapCardRoute = source("src/app/api/seller/[id]/map-card/route.ts");

    // The maker card is a React overlay pinned inside the map container —
    // NOT a maplibre popup — so it can never be clipped by map bounds and
    // map pan/scroll can't dismiss it. Pins set selectedPin; map background
    // clicks clear it; markers are retained and removed on cleanup.
    for (const mapSource of [allSellersMap, sellersMap]) {
      assert.doesNotMatch(mapSource, /maplibregl\.Popup/);
      assert.match(mapSource, /const cardCache = useMemo<MakerMapCardCache>/);
      assert.match(mapSource, /setSelectedPin\(\{/);
      assert.match(mapSource, /map\.on\("click", \(\) => setSelectedPin\(null\)\)/);
      assert.match(mapSource, /markerEl\.setAttribute\("role", "button"\)/);
      assert.match(mapSource, /markerEl\.setAttribute\("tabindex", "0"\)/);
      assert.match(mapSource, /markerEl\.setAttribute\("aria-label", `Show maker details for/);
      assert.match(mapSource, /markerEl\.addEventListener\("keydown"/);
      assert.match(mapSource, /<MakerMapCard/);
      assert.match(mapSource, /cache=\{cardCache\}/);
      assert.match(mapSource, /markers\.forEach\([\s\S]*?\.remove\(\)\)/);
    }

    // The homepage keeps marker instances by maker id so source-data and
    // resize events cannot cut a pin's entrance short. The full map's existing
    // array lifecycle remains valid because it does not animate those pins.
    assert.match(allSellersMap, /const markers = new Map<string, maplibregl\.Marker>\(\)/);
    assert.match(allSellersMap, /markers\.set\(id, marker\)/);
    assert.match(sellersMap, /const markers: maplibregl\.Marker\[\] = \[\]/);
    assert.match(sellersMap, /markers\.push\(marker\)/);

    assert.match(makerCard, /readMakerCard\(cache, sellerId,/);
    assert.match(makerCard, /cache: MakerMapCardCache/);
    assert.match(makerCard, /cardRef\.current\?\.focus\(\)/);
    assert.match(makerCard, /role="dialog"/);
    assert.doesNotMatch(makerCard, /aria-modal/);
    assert.match(makerCard, /tabIndex=\{-1\}/);
    assert.match(makerCard, /safeHttpsUrl\(loaded\?\.photoUrl\)/);
    assert.match(makerCard, /safeHttpsUrl\(loaded\?\.avatarUrl\)/);
    assert.match(makerCardReads, /fetch\(`\/api\/seller\/\$\{encodeURIComponent\(sellerId\)\}\/map-card`/);
    assert.match(makerCardReads, /decodeMakerMapCard\(await response\.json\(\)\)/);
    assert.match(makerCard, /aria-label="Close maker details"/);
    assert.match(makerCard, /bg-\[#F7F5F0\]/);
    assert.match(makerCard, /border-\[#F7F5F0\]/);
    assert.match(makerCard, /map-card-in/);
    assert.doesNotMatch(makerCard, /animate-menu-in/);
    // Content avatars have NO hairline (Drew rejected them) — thick border
    // matches the card background instead.
    assert.match(makerCard, /border-\[3px\] border-\[#F7F5F0\] bg-\[#EFEAE0\]/);
    assert.doesNotMatch(makerCard, /ring-1 ring-black\/10 bg-\[#EFEAE0\]/);
    assert.match(makerCard, /<X size=\{16\} aria-hidden="true" \/>/);
    assert.doesNotMatch(makerCard, /dangerouslySetInnerHTML|innerHTML/);
    assert.match(mapCardRoute, /safeRateLimit\(searchRatelimit, getIP\(req\)\)/);
    assert.match(mapCardRoute, /sellerPublicMapCard\(id\)/);
    assert.doesNotMatch(mapCardRoute, /prisma\.sellerProfile/);
    assert.match(mapCardRoute, /headers: \{ "Cache-Control": "public, max-age=300" \}/);
  });

  it("keeps listing similar makers public-scoped and visually bounded", () => {
    const listingPage = source("src/app/listing/[id]/page.tsx");
    const listingDetailAccess = source("src/lib/listingDetailAccess.ts");
    const similarMakers = source("src/components/SimilarMakers.tsx");
    const docs = source("CLAUDE.md");

    assert.match(listingPage, /import SimilarMakers from "@\/components\/SimilarMakers"/);
    assert.match(listingDetailAccess, /metroId: string \| null/);
    assert.match(listingDetailAccess, /cityMetroId: string \| null/);
    assert.match(listingDetailAccess, /row\.metroId === null/);
    assert.match(listingDetailAccess, /row\.cityMetroId === null/);
    assert.match(listingPage, /<SimilarMakers[\s\S]*listingId=\{listing\.id\}[\s\S]*viewerUserId=\{meId\}/);

    assert.match(similarMakers, /sellerPublicSimilarMakers\(/);
    assert.doesNotMatch(similarMakers, /prisma\.sellerProfile|activeSellerProfileWhere|publicListingWhere/);
    assert.match(similarMakers, /const MAX_SIMILAR_MAKERS = 4/);
    assert.match(similarMakers, /listingId,[\s\S]*MAX_SIMILAR_MAKERS/);
    assert.match(similarMakers, /border-\[3px\] border-\[#EFEAE0\] bg-white/);
    assert.doesNotMatch(similarMakers, /ring-1 ring-black\/10 bg-white/);
    assert.doesNotMatch(similarMakers, /import GuildBadge|<GuildBadge/);
    assert.doesNotMatch(similarMakers, /lat: true|lng: true|radiusMeters: true/);
    assert.match(docs, /Similar-maker cards use `sellerPublicSimilarMakers\(\)`[\s\S]*grainline_seller_public_similar_makers/);
    assert.match(docs, /Listing detail[\s\S]*SimilarMakers\.tsx[\s\S]*blockedUserIds/);
  });

  it("header icon-only buttons share the hover-circle pattern", () => {
    const header = source("src/components/Header.tsx");
    const bell = source("src/components/NotificationBell.tsx");
    const messageIconLink = source("src/components/MessageIconLink.tsx");
    const unreadBadge = source("src/components/UnreadBadge.tsx");
    // The cart remains public, while the messages control is rendered only
    // through the signed-in MessageIconLink.
    // Native title tooltips were replaced by the styled IconHoverTip labels
    // The cart link name carries the badge count for screen readers.
    assert.match(header, /aria-label=\{cartLabel\}/);
    assert.match(header, /`Cart, \$\{visibleCartCount\} \$\{visibleCartCount === 1 \? "item" : "items"\}`/);
    assert.doesNotMatch(header, /title="Cart"/);
    assert.match(header, /<IconHoverTip label="Cart" \/>/);
    assert.match(header, /<Show when="signed-in">\s*<MessageIconLink key=\{activeUserId \?\? "signed-out"\} href=\{messagesHref\} \/>\s*<\/Show>/);
    assert.doesNotMatch(header, /sign-in\?redirect_url=\/messages/);
    assert.match(bell, /\{!open && <IconHoverTip label="Notifications" \/>\}/);
    assert.match(messageIconLink, /<IconHoverTip label="Messages" \/>/);
    assert.match(source("src/components/UserAvatarMenu.tsx"), /\{!open && <IconHoverTip label="Account" \/>\}/);
    assert.match(source("src/components/UserAvatarMenu.tsx"), /clearCloseTimer\(\);[\s\S]*setClosing\(false\);[\s\S]*setOpen\(true\);/);
    // Icon buttons follow the header color: cream over the homepage photo,
    // dark on frosted paper.
    assert.match(header, /relative inline-flex h-10 w-10 items-center justify-center rounded-full text-current transition-\[background-color,scale\] duration-200 ease-out \[@media\(hover:hover\)\]:hover:bg-current\/10/);
    assert.match(header, /border-b border-\[#2C1F1A\]\/\[0\.08\] py-1 pl-5 pr-2/);
    assert.match(header, /from-\[#F7F5F0\] via-\[#F7F5F0\]\/75/);
    assert.match(messageIconLink, /h-10 w-10 items-center justify-center rounded-full text-current transition-\[background-color,scale\] duration-200 ease-out \[@media\(hover:hover\)\]:hover:bg-current\/10/);
    assert.match(bell, /h-10 w-10 items-center justify-center rounded-full text-current transition-\[background-color,scale\] duration-200 ease-out \[@media\(hover:hover\)\]:hover:bg-current\/10/);
    assert.match(bell, /<div className="relative flex" ref=\{containerRef\}>/);
    for (const text of [header, bell, unreadBadge]) {
      assert.match(text, /absolute -top-1 -right-1 inline-flex h-5 min-w-5/);
    }
    assert.match(header, /inner span is the 40×40 visible hover circle/);
    assert.match(bell, /"border-b border-\[#2C1F1A\]\/\[0\.08\]"/);
    assert.doesNotMatch(bell, /notificationUnreadClass/);
    assert.doesNotMatch(bell, /!n\.read \? "bg-amber-50" : ""/);
  });

  it("relative time labels do not render future timestamps as just now", () => {
    for (const path of ["src/app/account/feed/FeedClient.tsx", "src/components/NotificationBell.tsx"]) {
      const text = source(path);
      assert.match(text, /if \(!Number\.isFinite\(timestamp\)\) return "recently"/);
      assert.match(text, /if \(diff < -60000\) return date\.toLocaleDateString/);
      assert.match(text, /if \(mins < 1\) return "just now"/);
    }
  });

  it("cart page has skeleton loading and friendly empty-state card", () => {
    const cart = source("src/app/cart/page.tsx");
    assert.match(cart, /CartLoadingSkeleton/);
    assert.match(cart, /animate-pulse/);
    assert.match(cart, /CartEmptyState/);
    assert.match(cart, /Browse the workshop/);
    // Suspense fallback also uses the skeleton, not the plain "Loading…" text.
    assert.match(cart, /<Suspense fallback=\{<CartLoadingSkeleton \/>}/);
    assert.match(cart, /aria-label="Loading cart"/);
    assert.match(cart, /Mirrors the Cart \/ Address \/ Shipping \/ Payment progress pill/);
    assert.match(cart, /border-b border-neutral-200\/70 pb-3/);
    assert.match(cart, /size-20 shrink-0 animate-pulse/);
  });

  it("keeps customer-photo galleries scoped to publicly viewable listing detail pages", () => {
    const sellerPage = source("src/app/seller/[id]/page.tsx");
    const customerPhotosPage = source("src/app/seller/[id]/customer-photos/page.tsx");
    const customerPhotoAccess = source("src/lib/listingReviewHistoryAccess.ts");
    const listingAuthority = source(listingDomainPreparationMigrationPath());
    const sitemap = source("src/app/sitemap.ts");

    assert.match(sellerPage, /listingPublicCustomerPhotoPage\(/);
    assert.match(customerPhotosPage, /sellerPublicCustomerPhotoHeader\(meId, sellerId\)/);
    assert.match(customerPhotosPage, /listingPublicCustomerPhotoPage\(\s*meId,\s*seller\.id/s);
    assert.match(customerPhotoAccess, /grainline_listing_public_customer_photo_page/);
    assert.doesNotMatch(customerPhotosPage, /prisma\.(?:review|reviewPhoto|listing)\./);
    assert.match(listingAuthority, /listing\."sellerPubliclyOrderable" = true/);
    assert.match(listingAuthority, /review\."reviewerAccountActive" = true/);
    assert.match(listingAuthority, /FROM public\."Block" AS relationship/);
    assert.match(sitemap, /sellerPublicSitemapPage\(\s*"CUSTOMER_PHOTOS"/s);
    assert.match(sitemap, /chunk\.kind === "customerPhotos"/);
    assert.match(sitemap, /publicSellerPath\(s\.id, s\.displayName\)}\/customer-photos/);
  });

  it("serializes Founding Maker number assignment instead of relying on bounded retries", () => {
    const founding = source("src/lib/foundingMaker.ts");
    const foundingCore = source("src/lib/foundingMakerCore.ts");
    const foundingAuthority = source(
      "prisma/migrations/20261020060000_prepare_seller_profile_founding_maker_grant/migration.sql",
    );
    const repairRoute = source("src/app/api/cron/founding-maker-repair/route.ts");
    const vercel = source("vercel.json");

    assert.match(founding, /maybeGrantFoundingMakerWithClient\(prisma, sellerProfileId\)/);
    assert.match(foundingCore, /grainline_seller_service_founding_maker_grant/);
    assert.match(foundingAuthority, /pg_advisory_xact_lock\(913337, 250\)/);
    assert.equal((foundingAuthority.match(/listing\.status = 'ACTIVE'/g) ?? []).length, 2);
    assert.match(foundingAuthority, /MAX\(grant_row\."foundingMakerNumber"\)/);
    assert.match(foundingAuthority, /INSERT INTO public\."FoundingMakerGrant"/);
    assert.match(foundingAuthority, /existing_number/);
    assert.doesNotMatch(foundingCore, /sellerProfile\.aggregate/);
    assert.match(founding, /import \{ logServerError \} from "@\/lib\/serverErrorLogger"/);
    assert.match(founding, /logServerError\(err, \{/);
    assert.match(founding, /source: "founding_maker_grant"/);
    assert.doesNotMatch(founding, /Sentry\.captureException\(err/);
    assert.doesNotMatch(founding, /console\.error\("\[founding-maker\] grant failed", err\)/);
    assert.doesNotMatch(founding, /FOUNDING_MAKER_GRANT_ATTEMPTS/);
    assert.doesNotMatch(founding, /isUniqueConstraintError\(err\)/);
    assert.doesNotMatch(founding, /currentCount \+ 1/);
    assert.doesNotMatch(foundingCore, /sellerProfile\.(?:findUnique|updateMany)/);

    assert.match(founding, /export const FOUNDING_MAKER_REPAIR_LISTING_SCAN_LIMIT = 250/);
    assert.match(founding, /export const FOUNDING_MAKER_REPAIR_SELLER_LIMIT = 25/);
    assert.match(founding, /repairMissedFoundingMakerGrants/);
    assert.match(founding, /prisma\.foundingMakerGrant\.aggregate/);
    assert.match(founding, /prisma\.foundingMakerGrant\.findMany/);
    assert.match(founding, /sellerId: \{ notIn: grantedSellerIds \}/);
    assert.doesNotMatch(founding, /seller:\s*\{\s*isFoundingMaker:/s);
    assert.match(founding, /await maybeGrantFoundingMaker\(sellerId\)/);
    assert.match(founding, /remainingSlots/);
    assert.match(repairRoute, /verifyCronRequest\(request\)/);
    assert.match(repairRoute, /withSentryCronMonitor\("founding-maker-repair", \{ value: "10 17 \* \* \*"/);
    assert.match(repairRoute, /beginCronRun\("founding-maker-repair"\)/);
    assert.match(repairRoute, /repairMissedFoundingMakerGrants\(\)/);
    assert.match(repairRoute, /source: "cron_founding_maker_repair"/);
    assert.match(vercel, /"path": "\/api\/cron\/founding-maker-repair"[\s\S]*"schedule": "10 17 \* \* \*"/);
  });
});

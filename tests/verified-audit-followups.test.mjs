import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { describe, it } from "node:test";
import { commissionDomainPreparationMigrationPath } from "./helpers/commission-domain-preparation-migration-path.mjs";
import { listingDomainPreparationMigrationPath } from "./helpers/listing-domain-preparation-migration-path.mjs";

function source(path) {
  return readFileSync(path, "utf8");
}

function tsSourceFiles(dir) {
  const entries = readdirSync(dir);
  const files = [];
  for (const entry of entries) {
    const path = `${dir}/${entry}`;
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (["node_modules", ".next", ".git"].includes(entry)) continue;
      files.push(...tsSourceFiles(path));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      files.push(path);
    }
  }
  return files;
}

describe("verified audit follow-up guardrails", () => {
  it("does not keep obsolete root Prisma demo seeds outside typecheck", () => {
    const tsconfig = source("tsconfig.json");

    assert.equal(existsSync("prisma/seed.ts"), false);
    assert.equal(existsSync("prisma/seed-bulk.ts"), false);
    assert.doesNotMatch(tsconfig, /prisma\/seed\.ts/);
    assert.doesNotMatch(tsconfig, /prisma\/seed-bulk\.ts/);
    const packageJson = JSON.parse(source("package.json"));
    const seedScript = packageJson.scripts?.["seed:metros"];
    assert.match(seedScript, /node --env-file=\.env --experimental-strip-types prisma\/seeds\/metros\.ts/);
    assert.doesNotMatch(seedScript, /npx (dotenv-cli|ts-node)\b/);
  });

  it("keeps Stripe checkout code lazy-loaded off listing page crawls", () => {
    const buyNowButton = source("src/components/BuyNowButton.tsx");

    assert.match(buyNowButton, /dynamic\(\(\) => import\("\.\/BuyNowCheckoutModal"\),/);
    assert.doesNotMatch(buyNowButton, /import BuyNowCheckoutModal from "\.\/BuyNowCheckoutModal"/);
    assert.match(buyNowButton, /const \[hasOpened, setHasOpened\]/);
    assert.match(buyNowButton, /\{hasOpened && \(/);
    assert.match(source("src/components/EmbeddedCheckoutPanel.tsx"), /loadStripe/);
  });


  it("validates new message recipients and listing context before creating a conversation", () => {
    const text = source("src/app/messages/new/page.tsx");
    assert.match(text, /canStartConversationWith/);
    assert.match(text, /sellerParticipantConversationListingTarget/);
    assert.match(text, /userBlockPairIsBlocked\(me\.id, other\.id\)/);
    assert.doesNotMatch(text, /prisma\.block\.findFirst/);
    assert.equal(text.includes("contextListingId: listing"), false);
  });

  it("keeps commission close and interest creation behind atomic open-state predicates", () => {
    const patchRoute = source("src/app/api/commission/[id]/route.ts");
    const interestRoute = source("src/app/api/commission/[id]/interest/route.ts");
    const interestAccess = source("src/lib/commissionInterestMessageAccess.ts");
    const commissionPreparation = source(
      commissionDomainPreparationMigrationPath,
    );
    const serviceSql = source("docs/rls-drafts/conversation-message-service-authority.sql");
    const transitionFunction = commissionPreparation.slice(
      commissionPreparation.indexOf("CREATE FUNCTION public.grainline_commission_request_owner_transition"),
      commissionPreparation.indexOf("CREATE FUNCTION public.grainline_commission_account_deletion_prepare"),
    );
    const commissionFunction = serviceSql.slice(
      serviceSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_message_create_commission_interest"),
      serviceSql.indexOf("CREATE OR REPLACE FUNCTION public.grainline_message_send_custom_order_ready"),
    );
    assert.match(patchRoute, /transitionOwnerCommissionRequest\(/);
    assert.doesNotMatch(patchRoute, /commissionRequest\.(?:update|updateMany|findFirst)/);
    assert.match(transitionFunction, /request\."buyerId" = actor_id[\s\S]*FOR UPDATE/);
    assert.match(transitionFunction, /request_row\.status <> 'OPEN'/);
    assert.match(transitionFunction, /UPDATE public\."CommissionRequest"/);
    assert.match(interestRoute, /createCommissionInterestMessage\(\{/);
    assert.match(interestAccess, /createActorCommissionInterest\(input\)/);
    assert.match(commissionFunction, /commission\.status = 'OPEN'/);
    assert.match(commissionFunction, /commission\."expiresAt" IS NULL/);
    assert.match(commissionFunction, /FROM public\."CommissionRequest"[\s\S]*FOR UPDATE/);
    assert.match(commissionFunction, /UPDATE public\."CommissionRequest"/);
  });

  it("keeps commission near-me reads on bounded parameterized authorities", () => {
    const page = source("src/app/commission/page.tsx");
    const access = source("src/lib/commissionRequestAccess.ts");
    const preparation = source(
      commissionDomainPreparationMigrationPath,
    );

    assert.match(page, /publicCommissionRequestCount\(meId, requestFilter\)/);
    assert.match(page, /publicCommissionRequestPage\(meId/);
    assert.doesNotMatch(page, /\$queryRawUnsafe|CommissionRequest"/);
    assert.match(access, /grainline_commission_request_public_count/);
    assert.match(access, /grainline_commission_request_public_page/);
    assert.doesNotMatch(access, /\$queryRawUnsafe/);
    assert.match(preparation, /p_near_radius_meters NOT BETWEEN 1000 AND 500000/);
    assert.match(preparation, /p_viewer_lat IS NULL[\s\S]*p_near_radius_meters/);
    assert.match(page, /const requestedPage = parseBoundedPositiveIntParam\(sp\.page, 1, 1000\)/);
    assert.match(page, /page = Math\.min\(requestedPage, Math\.max\(1, Math\.ceil\(total \/ pageSize\)\)\)/);
    assert.doesNotMatch(page, /Number\.parseInt\(sp\.page/);
  });

  it("keeps order total displays and emails on the gift-wrap-aware helper", () => {
    const paths = [
      "src/app/account/page.tsx",
      "src/app/account/orders/page.tsx",
      "src/app/dashboard/orders/page.tsx",
      "src/app/dashboard/orders/[id]/page.tsx",
      "src/lib/workshopQueue.ts",
      "src/app/dashboard/sales/[orderId]/page.tsx",
      "src/app/admin/orders/page.tsx",
      "src/app/admin/orders/[id]/page.tsx",
      "src/app/admin/flagged/page.tsx",
      "src/app/admin/cases/[id]/page.tsx",
      "src/app/dashboard/analytics/page.tsx",
      "src/lib/email.ts",
    ];

    for (const path of ["src/app/dashboard/page.tsx", "src/app/dashboard/sales/page.tsx"]) {
      assert.match(source(path), /workshopPayment\(/, `${path} should use the shared seller total`);
    }
    for (const path of paths) {
      assert.match(source(path), /orderTotalCents/, `${path} should use orderTotalCents()`);
    }
    assert.match(
      source("src/app/api/seller/analytics/recent-sales/route.ts"),
      /giftWrappingPriceCents: sale\.giftWrappingPriceCents/,
    );
    assert.match(
      source("prisma/migrations/20260901060000_prepare_order_seller_analytics_authority/migration.sql"),
      /source_order\."giftWrappingPriceCents"/,
    );
    assert.match(source("src/app/api/stripe/webhook/route.ts"), /giftWrappingPriceCents: order\.giftWrappingPriceCents/);
  });

  it("allows post-delivery case creation without offering not-received reasons", () => {
    const page = source("src/app/dashboard/orders/[id]/page.tsx");
    const form = source("src/components/OpenCaseForm.tsx");
    assert.match(page, /order\.estimatedDeliveryDate == null \|\| order\.estimatedDeliveryDate <= now/);
    assert.match(page, /!caseWindowClosed/);
    assert.match(page, /!hasRefund/);
    assert.match(page, /allowNotReceived=\{!isTerminal\}/);
    assert.match(form, /allowNotReceived \|\| value !== "NOT_RECEIVED"/);
    assert.match(form, /useState\(allowNotReceived \? "NOT_RECEIVED" : "DAMAGED"\)/);
  });

  it("documents the current Stripe API version pin", () => {
    assert.match(source("src/lib/stripe.ts"), /apiVersion: "2025-10-29\.clover"/);
    assert.match(source("CLAUDE.md"), /pins `"2025-10-29\.clover"` explicitly/);
  });

  it("keeps runtime security docs aligned with current Next and header config", () => {
    const lock = JSON.parse(source("package-lock.json"));
    const resolvedNext = lock.packages?.["node_modules/next"]?.version;
    assert.equal(resolvedNext, "16.4.6");
    assert.match(source("package.json"), /"next": "\^16\.4\.6"/);
    assert.match(lock.packages?.[""]?.dependencies?.next ?? "", /^\^16\.4\.6$/);
    assert.match(source("CLAUDE.md"), /Next\.js 16\.4\.6/);
    assert.doesNotMatch(source("CLAUDE.md"), /Next\.js 16\.2\.4/);

    assert.match(source("next.config.ts"), /Cross-Origin-Opener-Policy", value: "same-origin-allow-popups"/);
    assert.match(source("CLAUDE.md"), /`Cross-Origin-Opener-Policy` \| `same-origin-allow-popups`/);
  });

  it("keeps terms acceptance enforced server-side instead of only in the signup form", () => {
    const middleware = source("src/middleware.ts");
    const identityAccess = source("src/lib/userIdentityAccess.ts");
    assert.match(middleware, /isTermsAcceptanceAllowed/);
    assert.match(middleware, /userClerkGate\(prisma, userId\)/);
    assert.match(identityAccess, /\| "termsAcceptedAt"/);
    assert.match(identityAccess, /\| "termsVersion"/);
    assert.match(identityAccess, /\| "ageAttestedAt"/);
    assert.match(identityAccess, /gate\.termsAcceptedAt/);
    assert.match(identityAccess, /gate\.termsVersion/);
    assert.match(identityAccess, /gate\.ageAttestedAt/);
    assert.match(middleware, /shouldRequireTermsAcceptance\(account\)/);
    assert.match(middleware, /return termsRequiredFor\(req, requestId\)/);
    assert.match(middleware, /new URL\(acceptTermsPathForRedirect\(url\.pathname \+ url\.search\), req\.url\)/);
    assert.match(middleware, /NextResponse\.redirect\(acceptUrl\)/);
    assert.match(source("src/lib/internalReturnUrl.ts"), /\/accept-terms\?redirect_url=\$\{encodeURIComponent\(safePath\)\}/);

    const acceptRoute = source("src/app/api/account/accept-terms/route.ts");
    assert.match(acceptRoute, /termsAccepted: z\.literal\(true\)/);
    assert.match(acceptRoute, /ageAttested: z\.literal\(true\)/);
    assert.match(acceptRoute, /termsVersion: z\.literal\(CURRENT_TERMS_VERSION\)/);
    assert.match(acceptRoute, /acceptUserOwnerLegalTerms\(tx, \{/);
    assert.match(acceptRoute, /userId: me\.id/);
    assert.match(acceptRoute, /termsVersion: CURRENT_TERMS_VERSION/);

    const acceptForm = source("src/app/accept-terms/AcceptTermsForm.tsx");
    assert.match(acceptForm, /fetch\("\/api\/account\/accept-terms"/);
    assert.match(acceptForm, /window\.location\.assign\(safeInternalPath\(redirectUrl, "\/account"\)\)/);
  });

  it("keeps Stripe setup reachable from the final onboarding summary", () => {
    const wizard = source("src/app/dashboard/onboarding/OnboardingWizard.tsx");
    assert.match(wizard, /Connect Stripe Payouts/);
    assert.match(wizard, /onClick=\{handleConnectStripe\}/);
    assert.match(wizard, /body: JSON\.stringify\(\{ returnUrl: "\/dashboard\/onboarding\?stripe_return=1" \}\)/);
    assert.match(wizard, /disabled=\{loading \|\| !canComplete\}/);
    assert.doesNotMatch(wizard, /bg-stone-50/);
    assert.match(wizard, /className="card-section p-8/);
    assert.match(wizard, /font-display/);
  });

  it("keeps unavailable sellers from losing new-listing form data on publish", () => {
    const page = source("src/app/dashboard/listings/new/page.tsx");
    assert.match(page, /PUBLISH_REQUIRES_STRIPE_MESSAGE/);
    assert.match(page, /PUBLISH_REQUIRES_ACTIVE_SHOP_MESSAGE/);
    assert.match(page, /return \{ ok: false, error: PUBLISH_REQUIRES_STRIPE_MESSAGE \}/);
    assert.match(page, /return \{ ok: false, error: PUBLISH_REQUIRES_ACTIVE_SHOP_MESSAGE \}/);
    assert.doesNotMatch(page, /redirect\("\/dashboard\/listings\/new\?error=stripe"\)/);
    assert.match(page, /disabled=\{Boolean\(publishBlockedMessage\)\}/);
    assert.match(page, /Save as Draft/);
  });

  it("marks label-cost clawback failures for durable admin reconciliation", () => {
    const labelRoute = source("src/app/api/orders/[id]/label/route.ts");
    const authority = source(
      "prisma/migrations/20260901140000_prepare_order_label_authority/migration.sql",
    );
    assert.match(labelRoute, /claimSellerLabelPurchase/);
    assert.match(authority, /FOR UPDATE OF candidate/);
    assert.match(authority, /"labelClaimStatus" = 'PROVIDER_PENDING'/);
    assert.match(labelRoute, /settleLabelClawback/);
    assert.match(source("src/lib/labelClawbackProvider.ts"), /labelClawbackIdempotencyKey/);
    assert.match(labelRoute, /finalizeLabelClawback/);
    const retryLib = source("src/lib/labelClawbackRetry.ts");
    assert.match(retryLib, /claimLabelClawbackBatch\(1\)/);
    assert.match(retryLib, /settleLabelClawback/);
    assert.match(retryLib, /finalizeLabelClawback/);
    assert.match(authority, /FOR UPDATE OF source_order SKIP LOCKED/);
    assert.match(authority, /"labelClawbackRetryCount" = target_order\."labelClawbackRetryCount" \+ 1/);
    assert.match(authority, /next_status := 'MANUAL_REVIEW'/);
    assert.match(source("src/lib/labelClawbackState.ts"), /Staff must retry or manually reconcile/);
    assert.match(source("src/app/api/cron/label-clawback-retry/route.ts"), /processLabelClawbackRetryBatch/);
    assert.match(source("vercel.json"), /\/api\/cron\/label-clawback-retry/);
    assert.match(source("prisma/schema.prisma"), /labelClawbackStatus/);
  });

  it("keeps public middleware scoped to actual public seller and cron-auth surfaces", () => {
    const middleware = source("src/middleware.ts");
    assert.match(middleware, /"\/seller\/\(\(\?!payouts\|map\)\[\^\/\]\+\)"/);
    assert.match(middleware, /"\/seller\/\(\(\?!payouts\|map\)\[\^\/\]\+\)\/shop\(\.\*\)"/);
    assert.match(middleware, /"\/api\/seller\/\(\[\^\/\]\+\)\/view"/);
    assert.match(middleware, /"\/api\/cases\/\(\[\^\/\]\+\)\/escalate"/);
    assert.match(middleware, /\/\^\\\/api\\\/cases\\\/\[\^\/\]\+\\\/escalate\$\/\.test\(pathname\)/);
    assert.doesNotMatch(middleware, /"\/seller\(\.\*\)"/);
  });

  it("keeps stale public links and singular routes from returning dead pages", () => {
    assert.match(source("src/app/account/following/page.tsx"), /href="\/map"/);
    assert.doesNotMatch(source("src/app/account/following/page.tsx"), /href="\/sellers"/);
    assert.match(source("src/app/dashboard/analytics/page.tsx"), /publicSellerShopPath\(data\.sellerProfileId, null\)/);
    assert.match(source("src/app/seller/map/page.tsx"), /redirect\("\/map"\)/);
    assert.match(source("src/app/seller/payouts/page.tsx"), /redirect\("\/dashboard\/seller"\)/);
    assert.match(source("src/app/api/stripe/connect/create/route.ts"), /new URL\("\/dashboard\/seller"/);
    assert.doesNotMatch(source("src/app/api/stripe/connect/create/route.ts"), /\/seller\/payouts/);
  });

  it("keeps global blog search suggestions on the public blog visibility predicate", () => {
    const text = source("src/app/api/search/suggestions/route.ts");
    assert.match(text, /grainline_seller_public_blog_author/);
    assert.doesNotMatch(text, /LEFT JOIN "SellerProfile" sp ON sp\.id = bp\."sellerProfileId"/);
    assert.doesNotMatch(text, /seller_user/);
    assert.match(text, /bp\."authorId" != ALL\(\$\{blockedUserIds\}\)/);
    assert.match(text, /bp\."sellerProfileId" != ALL\(\$\{blockedSellerIds\}\)/);
  });

  it("keeps public marketplace surfaces on shared visibility predicates", () => {
    const publicSurfacePaths = [
      "src/app/page.tsx",
      "src/app/about/page.tsx",
      "src/app/browse/[metroSlug]/page.tsx",
      "src/app/browse/[metroSlug]/[category]/page.tsx",
      "src/app/makers/[metroSlug]/page.tsx",
      "src/app/map/page.tsx",
      "src/app/sellers/map/page.tsx",
      "src/app/layout.tsx",
      "src/app/sitemap.ts",
      "src/app/why-grainline/page.tsx",
    ];
    for (const path of publicSurfacePaths) {
      const text = source(path);
      assert.doesNotMatch(text, /chargesEnabled: true,\s*vacationMode: false,\s*user: \{ banned: false, deletedAt: null \}/, `${path} should use seller visibility helpers`);
      assert.doesNotMatch(text, /seller: \{ vacationMode: false, chargesEnabled: true/, `${path} should use listing visibility helpers`);
    }

    const qualityScore = source("src/lib/quality-score.ts");
    assert.match(qualityScore, /sellerServiceQualityScoreBatch\(cursorId, BATCH_SIZE\)/);
    assert.doesNotMatch(qualityScore, /JOIN "SellerProfile"|stripeAccountVersion/);
    const qualityScoreAuthority = source(
      "prisma/migrations/20261020235988_prepare_seller_profile_quality_score_authorities/migration.sql",
    );
    assert.match(qualityScoreAuthority, /seller\."stripeAccountSupported" = true/);
    assert.doesNotMatch(qualityScoreAuthority, /stripeAccountVersion/);
    const similarListings = source("src/app/api/listings/[id]/similar/route.ts");
    assert.match(similarListings, /sellerActorSimilarListingCandidates\(viewerUserId, id\)/);
    assert.doesNotMatch(similarListings, /JOIN "SellerProfile"|stripeAccountVersion/);
    const similarListingAuthority = source(
      "prisma/migrations/20261020235987_prepare_seller_profile_similar_listing_candidates/migration.sql",
    );
    assert.match(similarListingAuthority, /seller\."stripeAccountSupported" = true/);
    assert.doesNotMatch(similarListingAuthority, /stripeAccountVersion/);
    const globalSuggestions = source("src/app/api/search/suggestions/route.ts");
    assert.match(globalSuggestions, /listingPublicTitleSuggestions\(meDbId, q\)/);
    assert.doesNotMatch(globalSuggestions, /grainline_seller_public_follower_listing_target/);
    assert.doesNotMatch(globalSuggestions, /JOIN "SellerProfile"|stripeAccountVersion/);
    const listingPublicCatalog = source("src/lib/listingPublicCatalogAccess.ts");
    assert.match(
      listingPublicCatalog,
      /grainline_listing_public_title_suggestions\(\$\{query\}::text\)/,
    );
    const listingPreparation = source(listingDomainPreparationMigrationPath());
    const titleSuggestionAuthority = listingPreparation.slice(
      listingPreparation.indexOf(
        "CREATE FUNCTION public.grainline_listing_public_title_suggestions(",
      ),
      listingPreparation.indexOf(
        "REVOKE ALL ON FUNCTION public.grainline_listing_public_title_suggestions(text)",
      ),
    );
    assert.match(titleSuggestionAuthority, /listing\."sellerPubliclyOrderable" = true/);
    assert.match(titleSuggestionAuthority, /FROM public\."Block" AS blocked_pair/);
    for (const path of [
      "src/app/blog/page.tsx",
      "src/app/api/blog/search/route.ts",
      "src/app/api/blog/search/suggestions/route.ts",
    ]) {
      const text = source(path);
      assert.match(text, /grainline_seller_public_blog_author/);
      assert.doesNotMatch(text, /JOIN "SellerProfile"|stripeAccountVersion/);
    }
    const publicAggregateAuthority = source(
      "prisma/migrations/20261019060000_prepare_seller_profile_public_marketplace_counts/migration.sql",
    );
    for (const path of [
      "src/lib/popularTags.ts",
      "src/lib/popularBlogTags.ts",
      "src/lib/site-metrics-snapshot.ts",
    ]) {
      assert.doesNotMatch(source(path), /JOIN "SellerProfile"|prisma\.\$queryRaw/);
    }
    assert.match(publicAggregateAuthority, /seller\."stripeAccountSupported" = true/);
    for (const path of [
      "src/app/listing/[id]/page.tsx",
      "src/app/messages/[id]/page.tsx",
      "src/lib/conversationStartState.ts",
      "src/lib/listingVisibility.ts",
      "src/lib/sellerVisibility.ts",
    ]) {
      const text = source(path);
      assert.match(text, /stripeAccountSupported/, `${path} should use the public-safe seller capability snapshot`);
      assert.doesNotMatch(text, /stripeAccountVersion/, `${path} should not read the private Stripe account version`);
    }
    const blogVisibility = source("src/lib/blogVisibility.ts");
    assert.match(blogVisibility, /authorSellerPubliclyOrderable/);
    assert.doesNotMatch(blogVisibility, /stripeAccountVersion/);
    const visibilityMirrors = source(
      "prisma/migrations/20261020235989_prepare_seller_profile_public_visibility_mirrors/migration.sql",
    );
    assert.match(visibilityMirrors, /seller\."stripeAccountSupported" = true/);
    assert.doesNotMatch(visibilityMirrors, /stripeAccountVersion/);
    for (const path of [
      "prisma/migrations/20261020040000_prepare_seller_profile_account_feed_cards/migration.sql",
      "prisma/migrations/20261020235000_prepare_seller_profile_public_commission_interests/migration.sql",
      "prisma/migrations/20261020235990_prepare_seller_profile_public_review_vote_target/migration.sql",
      "prisma/migrations/20261020235995_prepare_seller_profile_participant_conversation_listing_target/migration.sql",
      "prisma/migrations/20261020235996_prepare_seller_profile_conversation_context_listing/migration.sql",
      "prisma/migrations/20261020235997_prepare_seller_profile_actor_report_resource_target/migration.sql",
    ]) {
      const text = source(path);
      assert.match(text, /"stripeAccountSupported" = true/);
      assert.doesNotMatch(text, /stripeAccountVersion/);
    }
    const customerPhotosPage = source("src/app/seller/[id]/customer-photos/page.tsx");
    assert.match(customerPhotosPage, /sellerPublicCustomerPhotoHeader\(meId, sellerId\)/);
    assert.doesNotMatch(customerPhotosPage, /prisma\.sellerProfile\./);
    for (const path of [
      "src/app/seller/[id]/page.tsx",
      "src/app/seller/[id]/shop/page.tsx",
    ]) {
      const text = source(path);
      assert.match(text, /sellerPublicProfile\(viewerUserId, sellerId\)/);
      assert.doesNotMatch(text, /prisma\.sellerProfile\./);
    }
    assert.doesNotMatch(source("src/app/page.tsx"), /featuredMakerWhere/);
    assert.match(source("src/lib/conversationStartState.ts"), /listing\.seller\.stripeAccountSupported/);
    for (const path of [
      "prisma/migrations/20261020235995_prepare_seller_profile_participant_conversation_listing_target/migration.sql",
      "prisma/migrations/20261020235996_prepare_seller_profile_conversation_context_listing/migration.sql",
      "prisma/migrations/20261020235997_prepare_seller_profile_actor_report_resource_target/migration.sql",
    ]) {
      assert.match(source(path), /seller\."stripeAccountSupported" = true/);
    }
  });

  it("keeps footer metro links behind a tagged cache and invalidates metro assignment changes", () => {
    const footerMetros = source("src/lib/footerMetros.ts");
    const layout = source("src/app/layout.tsx");
    const geoMetro = source("src/lib/geo-metro.ts");
    const newListing = source("src/app/dashboard/listings/new/page.tsx");
    const sellerSettings = source("src/app/dashboard/seller/page.tsx");

    assert.match(footerMetros, /FOOTER_METROS_CACHE_TAG = "footer-metros"/);
    assert.match(footerMetros, /unstable_cache/);
    assert.match(footerMetros, /revalidate: 300/);
    assert.match(footerMetros, /tags: \[FOOTER_METROS_CACHE_TAG\]/);
    assert.match(footerMetros, /revalidateTag\(FOOTER_METROS_CACHE_TAG, "max"\)/);
    assert.match(layout, /getFooterMetros\(\)\.catch\(\(\) => \[\]\)/);
    assert.doesNotMatch(layout, /prisma\.metro\.findMany/);
    assert.match(geoMetro, /revalidateFooterMetrosCache\(\)/);
    assert.match(newListing, /revalidateFooterMetrosCache\(\)/);
    assert.match(sellerSettings, /revalidateFooterMetrosCache\(\)/);
  });

  it("documents current notification polling once instead of stale fixed intervals", () => {
    assert.doesNotMatch(source("CLAUDE.md"), /polls `GET \/api\/notifications` every \*\*5 minutes\*\*/);
    assert.match(source("CLAUDE.md"), /adaptive 60s\/5min\/15min\/stop polling/);
  });

  it("keeps a visible become-maker path for non-sellers", () => {
    assert.match(source("src/app/layout.tsx"), /href="\/become-a-maker"/);
    assert.match(source("src/app/become-a-maker/page.tsx"), /signUpPathForRedirect\("\/dashboard"\)/);
    assert.match(source("src/app/become-a-maker/page.tsx"), /redirect\(userId \? "\/dashboard"/);
    assert.match(source("src/middleware.ts"), /"\/become-a-maker"/);
    assert.match(source("src/app/account/page.tsx"), /!sellerProfile &&/);
    assert.match(source("src/app/account/page.tsx"), /Become a Maker/);
    assert.match(source("src/components/UserAvatarMenu.tsx"), /!hasSeller &&/);
    assert.match(source("src/components/UserAvatarMenu.tsx"), /Start Selling/);
    const header = source("src/components/Header.tsx");
    assert.ok(
      /!hasSeller &&/.test(header) || /hasSeller\s*\?\s*\([\s\S]*\)\s*:\s*\([\s\S]*Start Selling/.test(header),
      "Header must keep a signed-in non-seller Start Selling path",
    );
    assert.match(header, /Start Selling/);
  });

  it("blocks broad Prisma user relation selects in source code", () => {
    for (const path of tsSourceFiles("src")) {
      const text = source(path);

      assert.doesNotMatch(text, /include:\s*\{\s*user:\s*true\b/, `${path} should not include full user rows`);
      assert.doesNotMatch(text, /select:\s*\{\s*user:\s*true\b/, `${path} should not select full user rows`);
    }
  });
});

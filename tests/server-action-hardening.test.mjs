import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("server action hardening guardrails", () => {
  it("keeps onboarding actions current-seller scoped and first-party media constrained", () => {
    const actions = source("src/app/dashboard/onboarding/actions.ts");
    const ownerAccess = source("src/lib/sellerOwnerPrivateAccess.ts");

    assert.match(actions, /userAccountByClerkId\(prisma, userId\)/);
    assert.match(actions, /sellerOwnerOnboardingMutationState\(me\.id\)/);
    assert.match(actions, /if \(me\.banned \|\| me\.deletedAt\) throw/);
    assert.match(actions, /verifyFirstPartyMediaUrlForPersistence\(\{/);
    assert.match(actions, /allowedEndpoints: \["galleryImage"\]/);
    assert.match(actions, /clerkUserId: seller\.clerkUserId/);
    assert.match(actions, /advanceSellerOwnerOnboardingStep\(prisma, \{/);
    assert.match(ownerAccess, /grainline_seller_owner_onboarding_step_update/);
    assert.match(ownerAccess, /\$\{input\.expectedStep\}::integer/);
  });

  it("keeps admin server actions behind local active-staff gates", () => {
    const adminActions = source("src/app/admin/actions.ts");
    assert.match(adminActions, /userClerkGate\(prisma,\s*userId\)/);
    assert.match(adminActions, /user\.banned/);
    assert.match(adminActions, /user\.deletedAt/);
    assert.match(adminActions, /user\.role !== "EMPLOYEE"\s*&&\s*user\.role !== "ADMIN"/);

    const supportActions = source("src/app/admin/support/actions.ts");
    assert.match(supportActions, /requireAdminPageAccess\(\)/);
    assert.match(supportActions, /if \(!user\) throw new Error\("Admin PIN required"\)/);
    assert.match(supportActions, /const admin = await requireAdmin\(\)/);
    assert.match(supportActions, /actorUserId: admin\.id/);
  });

  it("keeps listing action follower fanout and AI-review failures observable without rolling back primary work", () => {
    const shopActions = source("src/app/seller/[id]/shop/actions.ts");
    const createPage = source("src/app/dashboard/listings/new/page.tsx");
    const creationReview = source("src/lib/listingCreationAIReview.ts");

    assert.match(shopActions, /source: "listing_activation_follower_fanout"/);
    assert.match(shopActions, /sellerProfileId: listing\.sellerId/);
    assert.match(shopActions, /if \(!listing\.isPrivate\) \{\s*await sendFirstListingCongratsIfFirst\(\{/);
    assert.match(
      shopActions,
      /if \(shouldNotifyFollowers && !listing\.isPrivate\) \{\s*queueFollowerFanoutForActiveListing\(listing\);\s*\}/,
    );
    assert.match(shopActions, /sellerUserId: listing\.seller\.userId/);
    assert.match(shopActions, /source: "listing_publish_ai_review"/);
    assert.match(shopActions, /source: "listing_publish_ai_review_followup"/);
    assert.match(shopActions, /source: "listing_publish_ai_error_mark_failed"/);
    assert.match(shopActions, /import \{ logServerError \} from "@\/lib\/serverErrorLogger"/);
    assert.match(shopActions, /logServerError\(error, \{/);
    assert.match(shopActions, /logServerError\(updateError, \{/);
    for (const sourceTag of [
      "listing_publish_ai_review",
      "listing_publish_ai_review_followup",
      "listing_publish_ai_error_mark_failed",
    ]) {
      const sourceIndex = shopActions.indexOf(`source: "${sourceTag}"`);
      const blockStart = shopActions.lastIndexOf("catch", sourceIndex);
      const block = shopActions.slice(blockStart, sourceIndex + 160);
      assert.match(block, /logServerError\((error|updateError), \{/);
      assert.doesNotMatch(block, /Sentry\.captureException\((error|updateError), \{/);
    }
    const publishAiStart = shopActions.indexOf("const aiResult = await reviewListingWithAI({");
    const publishAiEnd = shopActions.indexOf("}).catch((error) => {", publishAiStart);
    const publishAiPayload = shopActions.slice(publishAiStart, publishAiEnd);
    assert.ok(publishAiStart >= 0 && publishAiEnd > publishAiStart, "publish AI-review payload must be present");
    assert.match(publishAiPayload, /listingId: listing\.id,/);
    assert.match(publishAiPayload, /sellerId: listing\.sellerId,/);

    assert.match(createPage, /source: "listing_create_ai_review"/);
    assert.match(createPage, /source: "listing_create_ai_error_mark_failed"/);
    assert.match(createPage, /source: "listing_create_follower_fanout"/);
    assert.match(createPage, /source: "listing_create_geo_metro_assignment"/);
    assert.match(createPage, /logServerError\(error, \{/);
    assert.match(createPage, /logServerError\(updateError, \{/);
    assert.match(createPage, /logServerError\(e, \{/);
    assert.doesNotMatch(createPage, /console\.error\("\[listing-create\]/);
    assert.match(createPage, /listingOwnerAiReviewContext\(seller\.userId, created\.id\)/);
    assert.match(createPage, /applyVersionBoundListingAiReviewTransition\(\s*seller\.userId,\s*\{/);
    assert.match(createPage, /reviewedAt: reviewedListingVersion,/);
    assert.match(createPage, /if \(reviewApplied\) \{\s*await backfillEmptyAltTexts/s);
    assert.match(createPage, /reviewedImageUrls/);
    assert.match(creationReview, /sellerId: input\.sellerId,/);
    assert.match(creationReview, /status: shouldHold \? "PENDING_REVIEW" : "ACTIVE",/);
    assert.match(creationReview, /reviewedUpdatedAt: input\.reviewedUpdatedAt,/);
    const createFanoutBlock = createPage.slice(createPage.lastIndexOf("fanOutListingToFollowers"));
    assert.doesNotMatch(createFanoutBlock, /catch \{ \/\* non-fatal \*\/ \}/);
  });
});

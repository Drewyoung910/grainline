import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const { AccountAccessError, accountAccessPageRedirectPath } =
  await import("../src/lib/accountAccessError.ts");

function source(path) {
  return readFileSync(path, "utf8");
}

describe("R49 account-state route guardrails", () => {
  it("uses account-state helpers before returning signed-in user-specific GET data", () => {
    const routePaths = [
      "src/app/api/messages/unread-count/route.ts",
      "src/app/api/follow/[sellerId]/route.ts",
      "src/app/api/search/suggestions/route.ts",
      "src/app/api/account/feed/route.ts",
      "src/app/api/listings/recently-viewed/route.ts",
    ];

    for (const routePath of routePaths) {
      const text = source(routePath);
      assert.match(text, /ensureUserByClerkId/);
      assert.match(text, /accountAccessErrorResponse/);
      assert.equal(
        text.includes("prisma.user.findUnique({ where: { clerkId: userId }"),
        false,
        `${routePath} should not bypass banned/deleted account checks with direct Clerk lookup`,
      );
    }
  });

  it("uses account-state helpers before rendering private saved-page owner data", () => {
    const savedPage = source("src/app/account/saved/page.tsx");

    assert.match(savedPage, /ensureUserByClerkId\(userId\)/);
    assert.match(savedPage, /accountAccessPageRedirectPath\(error\)/);
    assert.match(
      savedPage,
      /if \(accountRedirect\) redirect\(accountRedirect\)/,
    );
    assert.equal(
      savedPage.includes("prisma.user.findUnique({ where: { clerkId: userId }"),
      false,
      "account saved page should not bypass banned/deleted account checks with direct Clerk lookup",
    );
  });

  it("routes deleted page sessions separately while preserving suspended-account routing", () => {
    assert.equal(
      accountAccessPageRedirectPath(
        new AccountAccessError("suspended", "ACCOUNT_SUSPENDED"),
      ),
      "/banned",
    );
    assert.equal(
      accountAccessPageRedirectPath(
        new AccountAccessError("deleted", "ACCOUNT_DELETED"),
      ),
      "/account/deleted",
    );
    assert.equal(accountAccessPageRedirectPath(new Error("unexpected")), null);

    for (const path of ["src/lib/ensureUser.ts", "src/lib/ensureSeller.ts"]) {
      const accountGuard = source(path);
      const deletedCheck = accountGuard.indexOf(
        path.endsWith("ensureUser.ts")
          ? "if (result.user.deletedAt)"
          : "if (me.deletedAt)",
      );
      const suspendedCheck = accountGuard.indexOf(
        path.endsWith("ensureUser.ts")
          ? "if (result.user.banned)"
          : "if (me.banned)",
      );
      assert.ok(
        deletedCheck >= 0 && suspendedCheck > deletedCheck,
        `${path} must classify the real deleted+banned row as deleted`,
      );
    }

    const bannedPage = source("src/app/banned/page.tsx");
    const pageAuth = source("src/lib/pageAuth.ts");
    const savedPage = source("src/app/account/saved/page.tsx");
    const sellerPage = source("src/app/dashboard/seller/page.tsx");
    const adminVerificationPage = source("src/app/admin/verification/page.tsx");

    assert.match(
      bannedPage,
      /const account = await userClerkGate\(prisma, userId\)/,
    );
    assert.match(
      bannedPage,
      /if \(account\?\.deletedAt\) redirect\("\/account\/deleted"\)/,
    );
    for (const page of [pageAuth, savedPage, sellerPage]) {
      assert.match(page, /accountAccessPageRedirectPath\(error\)/);
      assert.doesNotMatch(
        page,
        /isAccountAccessError\(error\)\) redirect\("\/banned"\)/,
      );
    }
    assert.match(
      adminVerificationPage,
      /if \(me\.deletedAt\) redirect\("\/account\/deleted"\);\s+if \(me\.banned\) redirect\("\/banned"\);/,
    );
  });

  it("keeps review seller side effects behind a fresh seller-account check", () => {
    const text = source("src/app/api/reviews/route.ts");
    assert.equal(
      (text.match(/sellerActorReviewListingTarget\(me\.id, listingId\)/g) ?? [])
        .length,
      2,
      "review creation must refresh the seller target after the review write",
    );
    assert.match(
      text,
      /listingForOwnerCheck && listingForOwnerCheck\.seller\.ownerAccountActive !== true/,
    );
    assert.match(
      text,
      /if \(listing\?\.seller\.userId && listing\.seller\.ownerAccountActive === true\)/,
    );
    assert.doesNotMatch(text, /seller:\s*\{[\s\S]*?user:\s*\{/);
  });

  it("keeps reciprocal block cleanup atomic and logs checkout cleanup failures", () => {
    const text = source("src/app/api/users/[id]/block/route.ts");
    assert.match(text, /createUserBlock\(me\.id, blockedId\)/);
    assert.match(text, /logServerError\(error, \{/);
    assert.match(text, /source: "block_checkout_session_expiry"/);
    assert.doesNotMatch(
      text,
      /prisma\.(?:follow|favorite|stockNotification)\./,
    );
    assert.equal(text.includes("catch { /* non-fatal */ }"), false);
  });

  it("keeps authenticated user-state reads rate-limited before fan-out database reads", () => {
    const shippingRoute = source(
      "src/app/api/account/shipping-address/route.ts",
    );
    assert.match(
      shippingRoute,
      /safeRateLimit\(shippingAddressRatelimit, userId\)/,
    );
    assert.ok(
      shippingRoute.indexOf("safeRateLimit(shippingAddressRatelimit, userId)") <
        shippingRoute.indexOf("name: user.shippingName ?? null"),
      "shipping-address GET should rate-limit before returning the saved address",
    );
    assert.doesNotMatch(shippingRoute, /prisma\.user\./);

    const savedSearchRoute = source("src/app/api/search/saved/route.ts");
    const savedSearchGet = savedSearchRoute.slice(
      savedSearchRoute.indexOf("export async function GET"),
      savedSearchRoute.indexOf("export async function DELETE"),
    );
    assert.match(
      savedSearchRoute,
      /safeRateLimit\(savedSearchRatelimit, userId\)/,
    );
    assert.ok(
      savedSearchGet.indexOf("safeRateLimit(savedSearchRatelimit, userId)") <
        savedSearchGet.indexOf("listOwnerSavedSearches(me.id, prisma)"),
      "saved-search GET should rate-limit before listing current-user saved searches",
    );

    const feedRoute = source("src/app/api/account/feed/route.ts");
    assert.match(feedRoute, /safeRateLimit\(accountFeedRatelimit, me\.id\)/);
    assert.doesNotMatch(feedRoute, /safeRateLimitOpen\(accountFeedRatelimit/);
    assert.ok(
      feedRoute.indexOf("safeRateLimit(accountFeedRatelimit, me.id)") <
        feedRoute.indexOf("ownerFollowedSellerIds("),
      "account-feed GET should fail closed before fan-out feed queries",
    );

    const recentlyViewedRoute = source(
      "src/app/api/listings/recently-viewed/route.ts",
    );
    assert.match(
      recentlyViewedRoute,
      /safeRateLimit\(searchRatelimit, `recently-viewed:\$\{getIP\(req\)\}`\)/,
    );
    assert.doesNotMatch(
      recentlyViewedRoute,
      /safeRateLimitOpen\(searchRatelimit/,
    );
    assert.ok(
      recentlyViewedRoute.indexOf("safeRateLimit(searchRatelimit") <
        recentlyViewedRoute.indexOf(
          "sellerPublicRecentlyViewedListings(meId, ids)",
        ),
      "recently-viewed GET should fail closed before public listing reads",
    );
  });

  it("keeps account feed page size bounded even when limit is malformed", () => {
    const feedRoute = source("src/app/api/account/feed/route.ts");

    assert.match(
      feedRoute,
      /parseBoundedPositiveIntParam\(url\.searchParams\.get\("limit"\), 20, 50\)/,
    );
    assert.doesNotMatch(
      feedRoute,
      /Math\.min\(parseInt\(url\.searchParams\.get\("limit"/,
    );
  });

  it("canonicalizes saved-search tag order before duplicate lookup and create", () => {
    const savedSearchRoute = source("src/app/api/search/saved/route.ts");
    const savedSearchOwnerAccess = source("src/lib/savedSearchOwnerAccess.ts");

    assert.match(savedSearchRoute, /function normalizeSavedSearchTags/);
    assert.match(
      savedSearchRoute,
      /normalizeTags\(tags \?\? \[\], DEFAULT_MAX_TAGS \+ 1\)\.sort\(\(a, b\) => a\.localeCompare\(b\)\)/,
    );
    assert.match(
      savedSearchRoute,
      /const normalizedTags = normalizeSavedSearchTags\(tags\)/,
    );
    assert.match(savedSearchRoute, /tags: normalizedTags/);
    assert.match(savedSearchOwnerAccess, /tags: \{ equals: criteria\.tags \}/);
    assert.match(savedSearchOwnerAccess, /tags: criteria\.tags/);
  });

  it("minimizes saved-search coordinates before GET transport", () => {
    const savedSearchRoute = source("src/app/api/search/saved/route.ts");
    const getStart = savedSearchRoute.indexOf("export async function GET");
    const deleteStart = savedSearchRoute.indexOf(
      "export async function DELETE",
      getStart,
    );
    const getRoute = savedSearchRoute.slice(getStart, deleteStart);

    assert.match(
      savedSearchRoute,
      /function savedSearchCoordinateForTransport\(value: number \| null\)/,
    );
    assert.match(savedSearchRoute, /Number\(value\.toFixed\(2\)\)/);
    // Stored at the same precision as it is sent: about a mile.
    assert.doesNotMatch(savedSearchRoute, /toFixed\(5\)/);
    assert.match(savedSearchRoute, /const normalizedLat = savedSearchCoordinateForTransport\(lat \?\? null\)/);
    assert.match(savedSearchRoute, /const normalizedLng = savedSearchCoordinateForTransport\(lng \?\? null\)/);
    assert.match(getRoute, /searches\.map\(\(search\) => \(\{/);
    assert.match(
      getRoute,
      /lat: savedSearchCoordinateForTransport\(search\.lat\)/,
    );
    assert.match(
      getRoute,
      /lng: savedSearchCoordinateForTransport\(search\.lng\)/,
    );
    assert.ok(
      getRoute.indexOf("listOwnerSavedSearches(me.id, prisma)") <
        getRoute.indexOf("searches.map"),
      "saved-search GET should minimize coordinates after loading the current user's rows",
    );
  });

  it("keeps saved-search dedupe, 25 cap, and create in one serializable transaction", () => {
    const savedSearchRoute = source("src/app/api/search/saved/route.ts");
    const savedSearchOwnerAccess = source("src/lib/savedSearchOwnerAccess.ts");

    assert.match(
      savedSearchRoute,
      /withSerializableDbUserContext\(me\.id, async \(tx\) =>/,
    );
    assert.doesNotMatch(savedSearchRoute, /withSerializableRetry/);
    assert.doesNotMatch(savedSearchRoute, /prisma\.\$transaction/);
    assert.ok(
      savedSearchRoute.indexOf(
        "findDuplicateOwnerSavedSearch(me.id, criteria, tx)",
      ) < savedSearchRoute.indexOf("countOwnerSavedSearches(me.id, tx)") &&
        savedSearchRoute.indexOf("countOwnerSavedSearches(me.id, tx)") <
          savedSearchRoute.indexOf(
            "createOwnerSavedSearch(me.id, criteria, tx)",
          ),
      "saved-search POST should dedupe, count, and create inside the serializable transaction",
    );
    assert.match(
      savedSearchOwnerAccess,
      /SavedSearchOwnerAccessClient = DbUserContextTransactionClient/,
    );
    assert.match(savedSearchOwnerAccess, /db\.savedSearch\.findFirst/);
    assert.match(savedSearchOwnerAccess, /db\.savedSearch\.count/);
    assert.match(savedSearchOwnerAccess, /db\.savedSearch\.create/);
  });

  it("prevents blocked users from creating favorite notifications", () => {
    const text = source("src/app/api/favorites/route.ts");
    const migrationRoot = process.env.FAVORITE_PREPARATION_MIGRATION_PATH;
    const migration = source(
      migrationRoot
        ? `${migrationRoot}/migration.sql`
        : "prisma/migrations/20261028010000_prepare_favorite_authorities/migration.sql",
    );

    assert.match(text, /addOwnerFavorite\(me\.id, listingId\)/);
    assert.match(text, /favorite\.resultStatus === "BLOCKED"/);
    assert.doesNotMatch(text, /prisma\.block|prisma\.favorite/);
    assert.match(migration, /grainline_user_block_pair_lock\(target_user_id\)/);
    assert.match(migration, /FROM public\."Block" AS relationship/);
    assert.ok(
      text.indexOf('favorite.resultStatus === "BLOCKED"') <
        text.indexOf("await createNotification"),
      "favorite POST should refuse a blocked atomic result before notifying the seller",
    );
  });
});

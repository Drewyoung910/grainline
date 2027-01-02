import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  SELLER_PROFILE_PUBLIC_CONSUMER_CONTRACTS,
  verifySellerProfilePublicConsumerContracts,
} from "../scripts/seller-profile-public-consumer-contracts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("every SellerProfile source consumer has a bounded authority contract", () => {
  const result = verifySellerProfilePublicConsumerContracts(root);
  assert.equal(result.consumerFiles, 0);
  assert.equal(Object.keys(SELLER_PROFILE_PUBLIC_CONSUMER_CONTRACTS).length, 0);
  assert.equal(result.directWrites, 0);
  assert.equal(result.coordinateFiles, 0);
  // Three direct EmailSuppression write arguments and the StockNotification
  // listing-availability query leave the opaque frontier when those checks
  // move behind their fixed SQL authorities.
  // The 2026-11-04 fix branch: C-1882 removes seven build-time factory reads,
  // C-261 adds three to empty-page metadata and C-1890 removes one residual.
  // UserReport preparation moves three target-validation factories behind its
  // actor-bound SQL authority.
  // Email-service least privilege removes eight additional app-side query
  // shapes by moving their bounded behavior behind fixed SQL authorities.
  // Commission preparation removes fifteen reviewed app-side factory calls.
  // AdminAuditLog preparation removes its deletion selector and retry payload
  // construction from the app-side opaque frontier.
  // Linked blog comments add three non-target visibleBlogCommentWhere reads.
  // Listing-wide cart stock adds one actor-bound ownerCartItemWhere aggregate.
  // Two CartItem writes now specify quantity directly.
  // Versioned review edits replace one bulk ReviewPhoto createMany input with
  // exact per-photo writes inside the guarded transaction.
  // The shared city catalog and canonical blog URLs remove three sitemap reads.
  assert.equal(result.reviewedOpaqueShapes, 77);
  assert.equal(result.reviewedOpaqueFactoryShapes, 11);
  assert.equal(result.opaqueTargetPredicates, 0);
  // The public author count/slice share a memoized predicate; one existing
  // BlogPost factory use is now the returned `where`, not SellerProfile access.
  assert.equal(result.opaqueNonTargetFactoryCalls, 70);
  assert.equal(result.opaqueNonTargetResiduals, 7);
  assert.deepEqual(result.contractCounts, {
    PUBLIC_PROFILE: 0,
    PUBLIC_ELIGIBILITY: 0,
    PUBLIC_MAP: 0,
    OWNER: 0,
    PARTICIPANT: 0,
    STAFF: 0,
    SERVICE: 0,
    TRANSACTION: 0,
  });
});

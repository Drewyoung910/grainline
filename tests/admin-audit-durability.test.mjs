import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { listingDomainPreparationMigrationPath } from "./helpers/listing-domain-preparation-migration-path.mjs";
import { supportRequestPreparationMigrationPath } from "./helpers/support-request-preparation-migration-path.mjs";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("admin audit durability", () => {
  it("keeps best-effort audit logging distinct from strict transactional audit logging", () => {
    const audit = source("src/lib/audit.ts");

    assert.match(audit, /export class AdminAuditLogError extends Error/);
    assert.match(audit, /export async function logAdminAction\(input: AdminAuditLogInput\): Promise<string \| null>/);
    assert.match(audit, /export async function logAdminActionOrThrow/);
    assert.match(audit, /throw new AdminAuditLogError\(\)/);
    assert.match(audit, /import \{ sanitizeEmailOutboxError \} from '\.\/emailOutboxSanitize'/);
    assert.match(audit, /console\.error\('Audit log failed:', sanitizeEmailOutboxError\(error\)\)/);
    assert.doesNotMatch(audit, /console\.error\('Audit log failed:', error\)/);
    assert.match(audit, /Sentry\.captureException\(error, \{\s*tags: \{ source: 'audit_log', action \}/);
    assert.match(audit, /extra: \{ adminId, targetType, targetId \}/);
    assert.doesNotMatch(audit, /return ''/);
    assert.match(audit, /Cannot automatically undo this ban because its audit metadata is incomplete/);
    assert.match(audit, /source: 'admin_undo_stripe_account_verify'/);
    assert.match(audit, /console\.error\('Failed to verify Stripe account during admin undo:', sanitizeEmailOutboxError\(err\)\)/);
    assert.doesNotMatch(audit, /console\.error\('Failed to verify Stripe account during admin undo:', err\)/);
    // Provider errors now go to the fenced worker, outside the undo transaction.
    const worker = source("src/lib/userClerkLifecycleSync.ts");
    assert.match(worker, /const sanitizedError = sanitizeEmailOutboxError\(error\)/);
    assert.match(worker, /grainline_user_clerk_lifecycle_fail\([\s\S]*\$\{sanitizedError\}::text/);
    assert.doesNotMatch(audit, /await unbanClerkUser\(/);
    assert.doesNotMatch(audit, /error: error instanceof Error \? error\.message : String\(error\)/);
  });

  it("co-commits high-risk admin mutations with their audit rows", () => {
    for (const path of [
      "src/app/admin/blog/page.tsx",
      "src/app/admin/broadcasts/page.tsx",
      "src/app/api/admin/reviews/[id]/route.ts",
    ]) {
      const text = source(path);
      assert.match(text, /logAdminActionOrThrow/, `${path} must use strict audit logging`);
      assert.match(
        text,
        /(?:prisma\.\$transaction\(async \(tx\) => \{|withDbUserContext\([^,]+,\s*async \(tx\) => \{)[\s\S]*client: tx/s,
        `${path} must audit inside the mutation transaction`,
      );
    }

    const listingRemoval = source("src/app/api/admin/listings/[id]/route.ts");
    const listingRemovalTransition = source(listingDomainPreparationMigrationPath());
    assert.match(listingRemoval, /sellerProfileStaffListingRemovalTransition\(/);
    assert.match(listingRemoval, /if \(!transition\.applied \|\| !transition\.auditId\)/);
    assert.match(
      listingRemovalTransition,
      /CREATE FUNCTION public\.grainline_seller_staff_listing_remove_transition[\s\S]*UPDATE public\."Listing"[\s\S]*INSERT INTO public\."AdminAuditLog"/,
      "listing removal must co-commit its status and audit witness in one database transition",
    );

    const reportResolve = source("src/app/api/admin/reports/[id]/resolve/route.ts");
    const reportTransition = source(
      "prisma/migrations/20261030020000_prepare_user_report_authorities/migration.sql",
    );
    assert.match(reportResolve, /resolveUserReport\(getOrderStaffReadClient\(\), \{/);
    assert.match(
      reportTransition,
      /UPDATE public\."UserReport"[\s\S]*INSERT INTO public\."AdminAuditLog"/,
      "report resolution must co-commit its status and audit witness",
    );
    assert.match(reportTransition, /BEGIN;[\s\S]*COMMIT;/);

    const supportActions = source("src/app/admin/support/actions.ts");
    const supportTransition = source(supportRequestPreparationMigrationPath());
    assert.match(supportActions, /transitionSupportRequest\(\{/);
    assert.match(
      supportTransition,
      /UPDATE public\."SupportRequest"[\s\S]*INSERT INTO public\."AdminAuditLog"/,
      "support status transitions must co-commit their mutation and audit witness",
    );
    assert.match(supportTransition, /BEGIN;[\s\S]*COMMIT;/);

    const listingReview = source("src/app/api/admin/listings/[id]/review/route.ts");
    const listingReviewTransition = source(
      "prisma/migrations/20261020235999_prepare_seller_profile_staff_listing_review_transition/migration.sql",
    );
    assert.match(listingReview, /sellerProfileStaffListingReviewTransition\(/);
    assert.match(listingReview, /if \(!transition\.auditId\)/);
    assert.match(
      listingReviewTransition,
      /UPDATE public\."Listing"[\s\S]*INSERT INTO public\."AdminAuditLog"/,
      "listing review must co-commit its status and audit witness in one database transition",
    );
    assert.match(listingReviewTransition, /BEGIN;[\s\S]*COMMIT;/);

    const verification = source("src/app/admin/verification/page.tsx");
    const guildTransition = source(
      "prisma/migrations/20261014220000_prepare_seller_profile_private_guild_staff_transition_authority/migration.sql",
    );
    const featureTransition = source(
      "prisma/migrations/20261020140000_prepare_seller_profile_staff_feature_transition/migration.sql",
    );
    const guildAccess = source("src/lib/sellerGuildStaffPrivateAccess.ts");
    assert.match(verification, /applySellerGuildStaffTransition\(getOrderStaffReadClient\(\), \{/);
    assert.match(verification, /applySellerStaffFeatureTransition\(getOrderStaffReadClient\(\), \{/);
    assert.match(verification, /if \(!approval\?\.applied \|\| !approval\.auditId\)/);
    assert.match(verification, /if \(!result\?\.applied\) return/);
    assert.match(guildAccess, /if \(result\?\.applied && !result\.auditId\)/);
    assert.match(guildAccess, /Seller feature transition omitted its audit witness/);
    for (const authority of [guildTransition, featureTransition]) {
      assert.match(authority, /UPDATE public\."SellerProfile"[\s\S]*INSERT INTO public\."AdminAuditLog"/);
    }
    assert.doesNotMatch(verification, /prisma\.sellerProfile\.(?:create|update|delete|upsert)/);

    const orderActions = source("src/app/admin/actions.ts");
    const orderAuthority = source("docs/rls-drafts/order-staff-mutation-authority.sql");
    assert.match(orderActions, /markStaffOrderReviewed\([\s\S]*?admin\.id,[\s\S]*?orderId,[\s\S]*?getOrderStaffReadClient\(\)/);
    assert.match(orderActions, /staffClient\.\$transaction\(async \(tx\) =>/);
    assert.match(orderActions, /appendStaffOrderNote\([\s\S]*?admin\.id,[\s\S]*?orderId,[\s\S]*?evidence[\s\S]*?tx/);
    assert.match(orderActions, /recordStaffOrderLabelVoided\(admin\.id, orderId, tx\)/);
    assert.match(orderActions, /throw new LabelVoidTransitionError\(labelStatus\)/);
    assert.match(orderActions, /appendStaffOrderNote\([\s\S]*?admin\.id,[\s\S]*?orderId,[\s\S]*?note,[\s\S]*?getOrderStaffReadClient\(\)/);
    assert.doesNotMatch(orderActions, /prisma\.order\.(?:update|updateMany)/);
    assert.equal(
      (orderAuthority.match(/INSERT INTO public\."AdminAuditLog"/g) ?? []).length,
      3,
      "each fixed staff Order mutation must co-commit one audit row",
    );
    assert.equal(
      (orderAuthority.match(/SELECT source_order\.\* INTO locked_order[\s\S]*?FOR UPDATE;/g) ?? []).length,
      3,
      "each fixed staff Order mutation must lock its source row",
    );
  });
});

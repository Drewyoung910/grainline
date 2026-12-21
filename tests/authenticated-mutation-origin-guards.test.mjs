import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function routeSource(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

function assertGuardBefore(path, snippets, handler = "POST") {
  const source = routeSource(path);
  const handlerIndex = source.indexOf(`export async function ${handler}(`);
  assert.ok(handlerIndex > -1, `${path} must contain ${handler}`);
  const handlerSource = source.slice(handlerIndex);
  const guardIndex = handlerSource.indexOf("if (getExplicitCrossOriginPostRejection(");

  assert.ok(guardIndex > -1, `${path} must reject explicit cross-origin requests`);
  for (const snippet of snippets) {
    const snippetIndex = handlerSource.indexOf(snippet);
    assert.ok(snippetIndex > -1, `${path} must contain ${snippet}`);
    assert.ok(guardIndex < snippetIndex, `${path} must check origin before ${snippet}`);
  }
}

describe("authenticated mutation origin boundaries", () => {
  it("guards account and seller state before identity, parsing, or writes", () => {
    assertGuardBefore("src/app/api/account/accept-terms/route.ts", [
      "await auth()",
      "readOptionalBoundedJson(req",
      "acceptUserOwnerLegalTerms(tx",
    ]);
    assertGuardBefore("src/app/api/account/notifications/preferences/route.ts", [
      "await auth()",
      "readBoundedJson(request",
      "updateUserOwnerNotificationPreference(tx",
    ]);
    assertGuardBefore("src/app/api/account/shipping-address/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "updateUserOwnerShippingAddress(prisma",
    ], "PUT");
    assertGuardBefore("src/app/api/listings/[id]/stock/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "prepareListingStockMutation(tx",
    ], "PATCH");
    assertGuardBefore("src/app/api/seller/vacation/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "sellerOwnerVacationUpdate(",
    ]);
    assertGuardBefore("src/app/api/seller/broadcast/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "prisma.$transaction(async (tx)",
    ]);
    assertGuardBefore("src/app/api/blog/[slug]/comments/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "prisma.blogComment.create(",
    ]);
    assertGuardBefore("src/app/api/verification/apply/route.ts", [
      "await ensureSeller()",
      "readBoundedJson(req",
      "applyOwnerGuildMemberVerification(me.id",
    ]);
  });

  it("guards upload and Stripe Connect provider work before identity or I/O", () => {
    assertGuardBefore("src/app/api/upload/image/route.ts", [
      "await auth()",
      "await req.formData()",
      "new PutObjectCommand(",
    ]);
    assertGuardBefore("src/app/api/upload/presign/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "presignDirectUploadUrl({",
    ]);
    assertGuardBefore("src/app/api/upload/verify/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "new HeadObjectCommand(",
    ]);
    assertGuardBefore("src/app/api/stripe/connect/create/route.ts", [
      "await auth()",
      "createStripeConnectV2Account({",
      "stripe.accountLinks.create({",
    ]);
    assertGuardBefore("src/app/api/stripe/connect/dashboard/route.ts", [
      "await auth()",
      "stripe.accounts.createLoginLink(",
    ]);
    assertGuardBefore("src/app/api/stripe/connect/login-link/route.ts", [
      "await auth()",
      "stripe.accounts.createLoginLink(",
    ]);
  });

  it("guards review and commission writes before identity, parsing, or mutation", () => {
    assertGuardBefore("src/app/api/reviews/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "prisma.$transaction(async (tx)",
    ]);
    assertGuardBefore("src/app/api/reviews/[id]/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "prisma.$transaction(async (tx)",
    ], "PATCH");
    assertGuardBefore("src/app/api/reviews/[id]/route.ts", [
      "await auth()",
      "prisma.$transaction(async (tx)",
    ], "DELETE");
    assertGuardBefore("src/app/api/reviews/[id]/reply/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "sellerOwnerReviewReply(",
    ]);
    assertGuardBefore("src/app/api/commission/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "createOwnerCommissionRequest(",
    ]);
    assertGuardBefore("src/app/api/commission/[id]/route.ts", [
      "await auth()",
      "readBoundedJson(req",
      "transitionOwnerCommissionRequest(",
    ], "PATCH");
  });

  it("guards PIN and admin mutations before identity, PIN, parsing, or writes", () => {
    assertGuardBefore("src/app/api/admin/verify-pin/route.ts", [
      "await auth()",
      "readOptionalBoundedJson(req",
      "res.cookies.set(",
    ]);
    assertGuardBefore("src/app/api/admin/email/route.ts", [
      "await auth()",
      "requireStaffAdminPinForApi(",
      "sendRenderedEmail(",
    ]);
    assertGuardBefore("src/app/api/admin/reviews/[id]/route.ts", [
      "await auth()",
      "requireStaffAdminPinForApi(",
      "tx.review.delete(",
    ], "DELETE");
    assertGuardBefore("src/app/api/admin/audit/[id]/undo/route.ts", [
      "await auth()",
      "requireStaffAdminPinForApi(",
      "undoAdminAction(",
    ]);
    assertGuardBefore("src/app/api/admin/listings/[id]/route.ts", [
      "await auth()",
      "requireStaffAdminPinForApi(",
      "sellerProfileStaffListingRemovalTransition(",
    ], "DELETE");
    assertGuardBefore("src/app/api/admin/listings/[id]/review/route.ts", [
      "await auth()",
      "requireStaffAdminPinForApi(",
      "sellerProfileStaffListingReviewTransition(",
    ], "PATCH");
    assertGuardBefore("src/app/api/admin/users/[id]/ban/route.ts", [
      "await auth()",
      "requireStaffAdminPinForApi(",
      "banUser(",
    ]);
    assertGuardBefore("src/app/api/admin/users/[id]/ban/route.ts", [
      "await auth()",
      "requireStaffAdminPinForApi(",
      "unbanUser(",
    ], "DELETE");
    assertGuardBefore("src/app/api/admin/reports/[id]/resolve/route.ts", [
      "await auth()",
      "requireStaffAdminPinForApi(",
      "resolveUserReport(",
    ]);
  });
});

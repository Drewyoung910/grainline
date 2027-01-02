import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DELETED_ACCOUNT_EMAIL_DOMAIN,
  PROVIDER_DELETED_PENDING_BAN_REASON,
  isDeletedStaffDirectoryAccount,
  userStaffDirectoryAccountState,
} from "../src/lib/userStaffDirectoryState.ts";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

test("admin Users list recognises deleted accounts from the database's deletion markers", () => {
  // Provider ids are case-sensitive and commonly include uppercase
  // characters. The database stores the original id in the placeholder.
  const id = "user_2NNEqL2nrIRdJ194ndJqAHwEfxC";
  assert.equal(
    userStaffDirectoryAccountState({
      id,
      email: `deleted+${id}@deleted.thegrainline.local`,
      banned: true,
      banReason: "Account deleted at user's request",
    }),
    "deleted",
  );
  assert.equal(
    userStaffDirectoryAccountState({
      id,
      email: "maker@example.com",
      banned: true,
      banReason: PROVIDER_DELETED_PENDING_BAN_REASON,
    }),
    "deletion_pending",
  );
  assert.equal(
    userStaffDirectoryAccountState({
      id,
      email: "maker@example.com",
      banned: true,
      banReason: "Counterfeit listings",
    }),
    "banned",
  );
  // Another user's placeholder email does not mark this row deleted.
  assert.equal(
    userStaffDirectoryAccountState({
      id,
      email: "deleted+someoneelse@deleted.thegrainline.local",
      banned: true,
      banReason: null,
    }),
    "banned",
  );
  assert.equal(
    userStaffDirectoryAccountState({ id, email: "buyer@example.com", banned: false, banReason: null }),
    "active",
  );
  assert.equal(isDeletedStaffDirectoryAccount("deleted"), true);
  assert.equal(isDeletedStaffDirectoryAccount("deletion_pending"), true);
  assert.equal(isDeletedStaffDirectoryAccount("banned"), false);
});

test("deleted-account markers stay aligned with the database functions that write them", () => {
  const deletion = source(
    "prisma/migrations/20261006020000_prepare_user_account_deletion_authorities/migration.sql",
  );
  assert.ok(
    deletion.includes(`email = 'deleted+' || account_user.id || '${DELETED_ACCOUNT_EMAIL_DOMAIN}'`),
  );
  assert.ok(deletion.includes(`"banReason" = '${PROVIDER_DELETED_PENDING_BAN_REASON}'`));
});

test("admin Users list hides Unban and Email for deleted accounts", () => {
  const page = source("src/app/admin/users/page.tsx");
  assert.match(page, /const accountState = userStaffDirectoryAccountState\(u\)/);
  assert.match(page, /const deleted = isDeletedStaffDirectoryAccount\(accountState\)/);
  assert.match(
    page,
    /\{deleted \? \(\s*<span className="text-xs text-neutral-500">No actions<\/span>\s*\) : \(\s*<>[\s\S]*<BanUserButton[\s\S]*Email\s*<\/Link>\s*\)\}\s*<\/>\s*\)\}/,
  );
  assert.match(page, /\{deleted \? \(\s*<div>\s*<span className="text-xs text-neutral-700 font-medium">Deleted<\/span>/);
  // The email route refuses banned recipients, so banned rows say so instead
  // of opening a composer.
  assert.match(page, /\{u\.banned \? \([\s\S]*No email while banned/);
});

test("review queue explains an approve or reject that the server skipped", () => {
  const buttons = source("src/components/ReviewListingButtons.tsx");
  assert.match(buttons, /if \(data\?\.skipped\) \{/);
  assert.match(buttons, /"Listing is no longer pending review\."/);
});

test("admin blog queue states when it shows fewer pending comments than the badge", () => {
  const page = source("src/app/admin/blog/page.tsx");
  const deleteButton = source("src/app/admin/blog/DeleteCommentButton.tsx");
  assert.match(page, /const PENDING_COMMENT_LIMIT = 30;/);
  assert.match(page, /take: PENDING_COMMENT_LIMIT \+ 1/);
  assert.match(page, /pendingCommentQueueFull \? `\$\{PENDING_COMMENT_LIMIT\}\+` : pendingComments\.length/);
  assert.doesNotMatch(page, /\{pendingComments\.length\}\s*<\/span>/);
  // The View link renders only through the public-visibility check.
  assert.equal((page.match(/href=\{`\/blog\/\$\{post\.slug\}`\}/g) ?? []).length, 1);
  assert.match(page, /publishedPostHiddenReason\(post, now\)/);
  assert.match(source("src/lib/blogVisibility.ts"), /post\.publishedAt > now\) return "Scheduled"/);
  assert.match(page, /\{postViewControl\(p\)\}/);
  assert.match(page, /<DeleteCommentButton action=\{deleteComment\.bind\(null, c\.id\)\} \/>/);
  assert.match(deleteButton, /useFormStatus/);
  assert.match(deleteButton, /window\.confirm\("Delete this blog comment\? This cannot be undone\."\)/);
  assert.match(deleteButton, /disabled=\{pending\}/);
  assert.match(deleteButton, /pending \? "Deleting…" : "Delete"/);
});

test("admin ban controls refresh server state and bound their reason", () => {
  const button = source("src/components/BanUserButton.tsx");
  assert.match(button, /maxLength=\{500\}/);
  assert.match(button, /router\.refresh\(\)/);
});

test("admin moderation links avoid known 404 targets", () => {
  const reports = source("src/app/admin/reports/page.tsx");
  assert.match(reports, /\$\{listingPathMap\.get\(r\.targetId\)\}\?preview=admin/);
  assert.match(reports, /\?preview=admin#reviews/);
  assert.doesNotMatch(reports, /\?\? `\/listing\/\$\{r\.targetId\}`/);
  assert.doesNotMatch(reports, /\?\? `\/seller\/\$\{r\.targetId\}`/);
  assert.match(reports, /reportUserById\.get\(r\.reportedId\)\?\.deletedAt \? \(/);

  const reviews = source("src/app/admin/reviews/page.tsx");
  assert.match(reviews, /publicListingPath\(r\.listing\.id, r\.listing\.title\)\}\?preview=admin/);

  const broadcasts = source("src/app/admin/broadcasts/page.tsx");
  assert.doesNotMatch(broadcasts, /:\s*"#"/);
  assert.match(broadcasts, /sellerTarget && sellerShopLinkable \? \(/);
});

test("admin reviews page lets staff expand the full review text", () => {
  const reviews = source("src/app/admin/reviews/page.tsx");
  assert.doesNotMatch(reviews, /line-clamp-3">\{r\.comment\}/);
  assert.match(reviews, /<ExpandableText\s+text=\{r\.comment\}/);
  assert.doesNotMatch(reviews, /toggleClassName="[^"]*amber/);

  const expandable = source("src/components/ExpandableText.tsx");
  // Optional prop; callers that omit it keep the component's default toggle styling.
  assert.match(expandable, /toggleClassName\?: string;/);
  assert.match(expandable, /className=\{toggleClassName \?\? "/);
});

test("admin reviews page exposes review deletion only to ADMIN", () => {
  const reviews = source("src/app/admin/reviews/page.tsx");
  assert.match(
    reviews,
    /\{staff\.role === "ADMIN" && \(\s*<DeleteReviewButton reviewId=\{r\.id\} \/>\s*\)\}/,
  );
  assert.equal((reviews.match(/<DeleteReviewButton reviewId=\{r\.id\} \/>/g) ?? []).length, 1);
});

test("admin queues retain practical narrow-screen navigation", () => {
  for (const path of [
    "src/app/admin/orders/page.tsx",
    "src/app/admin/cases/page.tsx",
    "src/app/admin/flagged/page.tsx",
  ]) {
    const page = source(path);
    assert.match(page, /sticky right-0 bg-white/);
    assert.match(page, /flex flex-col items-center gap-3[^"]*sm:flex-row/);
  }

  const reports = source("src/app/admin/reports/page.tsx");
  assert.match(reports, /flex flex-col items-start gap-4 sm:flex-row/);
  assert.match(reports, /← Back to first/);
  assert.match(reports, /staff\.role === "ADMIN" \? \(/);

  const reviewQueue = source("src/app/admin/review/page.tsx");
  assert.match(reviewQueue, /publicListingPath\(listing\.id, listing\.title\)[\s\S]*?\?preview=admin/);

  const reviews = source("src/app/admin/reviews/page.tsx");
  assert.match(reviews, /aria-label=\{`Open review photo \$\{index \+ 1\}`\}/);

  const users = source("src/app/admin/users/page.tsx");
  assert.match(users, /flex min-w-0 flex-col gap-2 sm:flex-row/);
  assert.match(users, /htmlFor="admin-user-search"/);
  assert.match(users, /min-w-0 w-full flex-1/);
  assert.match(users, /users\.length === 0/);
  assert.match(users, /colSpan=\{5\}/);
  assert.match(users, /sticky right-0 bg-neutral-50/);
  assert.match(users, /bg-white group-hover:bg-neutral-50/);
});

test("admin verification pagination returns staff to the queue they paged", () => {
  const verification = source("src/app/admin/verification/page.tsx");
  assert.match(verification, /return `verification-\$\{queue\}`/);
  assert.match(
    verification,
    /return `\/admin\/verification\?\$\{params\.toString\(\)\}#\$\{staffQueueFragment\(queue\)\}`/,
  );
  assert.match(verification, /href=\{`\/admin\/verification#\$\{staffQueueFragment\(queue\)\}`\}/);
  assert.match(verification, /scroll-mt-\[calc\(var\(--site-header-offset\)\+4rem\)\]/);
  for (const queue of ["member-pending", "master-pending", "member-active", "master-active", "revoked"]) {
    assert.match(
      verification,
      new RegExp(`id=\\{staffQueueFragment\\("${queue}"\\)\\}`),
    );
  }
});

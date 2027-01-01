import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  previousNotificationCoreSource,
  reviewReplyNoticeSource,
  reviewReplyPreferencesSource,
} from "./helpers/review-reply-preferences-source.mjs";

const read = path => readFileSync(path, "utf8");
const core = "grainline_notification_create_core";
const sender = reviewReplyNoticeSource();
const source = previousNotificationCoreSource();
function definition(text) {
  const start = text.indexOf("CREATE OR REPLACE FUNCTION public." + core + "(");
  const end = "$" + core + "$;";
  assert.ok(start >= 0 && text.indexOf(end, start) > start);
  return text.slice(start, text.indexOf(end, start) + end.length);
}
function ordered(text, values) {
  let pos = -1;
  for (const value of values) {
    pos = text.indexOf(value, pos + 1);
    assert.ok(pos >= 0, value);
  }
}

test("review reply extends only the review source and keeps the rest of the prior authority unchanged", () => {
  const current = definition(sender);
  const start = current.indexOf("  ELSIF p_source_type = 'review' AND p_type = 'REVIEW_REPLY' THEN");
  const end = current.indexOf("  ELSIF p_source_type = 'review' THEN", start);
  assert.ok(end > start && start > 0);
  assert.equal(
    (current.slice(0, start) + current.slice(end)).replace(
      "AND p_type NOT IN ('NEW_REVIEW', 'REVIEW_REPLY'))",
      "AND p_type <> 'NEW_REVIEW')",
    ), definition(source),
  );
  for (const sql of [sender, reviewReplyPreferencesSource()]) {
    assert.doesNotMatch(sql, /^\s*(?:GRANT|REVOKE|CREATE ROLE|ALTER ROLE|DROP)\b/imu);
  }
  const review = current.slice(start, end);
  ordered(review, [
    "'/account/reviews?review='", "pg_catalog.replace(source_review.id, ':', '%3A')",
    "'A maker replied to your review'", "'Open My Reviews to read their reply.'",
    'source_listing.id = source_review."listingId"', 'source_seller.id = source_listing."sellerId"',
    "source_review.id = p_source_id", 'source_review."reviewerId" = p_user_id',
    'source_review."reviewerAccountActive"', 'source_review."sellerReplyAt" IS NOT NULL',
    'pg_catalog.btrim(source_review."sellerReply") <> \'\'', 'source_seller."userId" = p_related_user_id',
    'source_seller."ownerAccountActive"', "FOR SHARE OF source_review, source_listing, source_seller",
  ]);
  assert.equal(review.slice(review.indexOf("    SELECT"), review.indexOf("INTO notification_link")).trim(), `SELECT
      '/account/reviews?review=' || pg_catalog.replace(source_review.id, ':', '%3A'),
      'A maker replied to your review',
      'Open My Reviews to read their reply.'`);
});

test("buyer opt-out, either block and inactive actors stop the review source before the deduplicated insert", () => {
  const flat = definition(sender).replace(/\s+/gu, " ");
  ordered(flat, [
    "p_related_user_id IS NULL OR p_related_user_id = p_user_id",
    "ORDER BY notification_user_lock.id FOR SHARE",
    'SELECT recipient."notificationPreferences" INTO recipient_preferences',
    'recipient.banned = false AND recipient."deletedAt" IS NULL',
    "IF recipient_preferences -> (p_type::text) = 'false'::jsonb THEN RETURN NULL;",
    'related_user.banned = false AND related_user."deletedAt" IS NULL',
    "AND p_source_type IN ( 'blog_comment'", "'review', 'seller_broadcast' ) AND EXISTS",
    'source_block."blockerId" = p_user_id AND source_block."blockedId" = p_related_user_id',
    'source_block."blockerId" = p_related_user_id AND source_block."blockedId" = p_user_id) ) THEN RETURN NULL;',
    "p_type = 'REVIEW_REPLY' THEN", "p_user_id, p_type::text, p_source_type, p_source_id",
    'INSERT INTO public."Notification"', 'ON CONFLICT ("userId", "type", "dedupKey") DO NOTHING',
  ]);
  assert.match(read("prisma/schema.prisma"), /model Notification \{[^}]*@@unique\(\[userId, type, dedupKey\]\)/u);
  assert.doesNotMatch(read("src/app/api/reviews/[id]/reply/route.ts"), /email|outbox/iu);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function source(path) {
  return readFileSync(path, "utf8");
}

describe("blog dashboard action guardrails", () => {
  it("blocks suspended or deleted accounts inside blog server actions", () => {
    for (const path of [
      "src/app/dashboard/blog/new/page.tsx",
      "src/app/dashboard/blog/[id]/edit/page.tsx",
      "src/app/dashboard/blog/page.tsx",
    ]) {
      const text = source(path);
      assert.match(
        text,
        /(?:userClerkGate\(prisma,\s*(?:userId|uid)\)|banned:\s*true)/,
        `${path} must load account banned state inside the action/page`,
      );
      assert.match(
        text,
        /(?:userClerkGate\(prisma,\s*(?:userId|uid)\)|deletedAt:\s*true)/,
        `${path} must load account deletion state inside the action/page`,
      );
      assert.match(
        text,
        /banned\s*\|\|\s*[^;\n]*deletedAt/,
        `${path} must block suspended or deleted accounts`,
      );
    }
  });

  it("captures follower notification failures instead of silently swallowing them", () => {
    for (const [path, sourceTag] of [
      ["src/app/dashboard/blog/new/page.tsx", "blog_create_follower_notification"],
      ["src/app/dashboard/blog/[id]/edit/page.tsx", "blog_update_follower_notification"],
    ]) {
      const text = source(path);
      assert.match(text, /Sentry\.captureException/);
      assert.match(text, new RegExp(`source: "${sourceTag}"`));
      assert.doesNotMatch(text, /catch \{\s*\/\* non-fatal \*\/\s*\}/);
    }
  });

  it("deduplicates approved blog comment notifications per comment", () => {
    const adminBlog = source("src/app/admin/blog/page.tsx");
    const blogPost = source("src/app/blog/[slug]/page.tsx");

    assert.match(adminBlog, /blogComment\.updateMany\(\{\s*where: \{ id: commentId, approved: false \}/s);
    assert.match(adminBlog, /if \(approved\.count !== 1\) return/);
    assert.match(adminBlog, /link: `\/blog\/\$\{comment\.post\.slug\}#comment-\$\{commentId\}`/);
    assert.match(adminBlog, /type: "BLOG_COMMENT_REPLY"[\s\S]*dedupScope: commentId/);
    assert.match(adminBlog, /type: "NEW_BLOG_COMMENT"[\s\S]*dedupScope: commentId/);
    assert.equal((adminBlog.match(/sourceType: NOTIFICATION_SOURCE_TYPES\.BLOG_COMMENT/g) ?? []).length, 2);
    assert.equal((adminBlog.match(/sourceId: commentId/g) ?? []).length, 2);
    assert.match(blogPost, /id=\{`comment-\$\{c\.id\}`\}/);
  });

  it("removes source-specific blog comment notifications when staff delete a comment", () => {
    const adminBlog = source("src/app/admin/blog/page.tsx");
    const serviceSql = source("docs/rls-drafts/notification-service-authority.sql");

    assert.match(adminBlog, /deleteBlogCommentNotificationServiceRows\(tx, deleted\.id\)/);
    assert.doesNotMatch(adminBlog, /tx\.notification\.|sourceType: null|sourceId: null/);
    assert.match(serviceSql, /notification\."sourceType" = 'blog_comment'/);
    assert.match(serviceSql, /notification\."sourceId" = p_comment_id/);
  });

  it("does not treat archive and republish as a brand-new blog post", () => {
    const editPage = source("src/app/dashboard/blog/[id]/edit/page.tsx");
    const blogFanout = source("src/lib/followerBlogNotifications.ts");

    assert.match(editPage, /const transitioningToPublished = newStatus === "PUBLISHED" && existing\.status !== "PUBLISHED"/);
    assert.match(editPage, /const isFirstPublish = transitioningToPublished && existing\.publishedAt === null/);
    assert.match(editPage, /if \(isFirstPublish\) \{\s*publishedAt = new Date\(\);/);
    assert.match(editPage, /const publishedSellerProfileId = updated\.sellerProfileId/);
    assert.match(editPage, /if \(isFirstPublish && publishedSellerProfileId\)/);
    assert.match(editPage, /postId: updated\.id/);
    assert.match(editPage, /sellerProfileId: publishedSellerProfileId/);
    assert.match(blogFanout, /id: postId,[\s\S]*sellerProfileId,[\s\S]*authorType: "MAKER",[\s\S]*status: "PUBLISHED",[\s\S]*authorAccountActive: true/);
    assert.match(blogFanout, /const seller = await sellerPublicBlogAuthor\(sellerProfileId\)/);
    assert.match(blogFanout, /const sellerUserId = seller\.userId/);
    assert.match(
      blogFanout,
      /userFollowerNotificationPage\(prisma, \{\s*sourceType: NOTIFICATION_SOURCE_TYPES\.FOLLOWED_MAKER_NEW_BLOG,\s*sourceId: publicPost\.id,\s*afterFollowId: cursor,\s*limit: BLOG_FOLLOWER_FANOUT_PAGE_SIZE,/s,
    );
    assert.doesNotMatch(blogFanout, /prisma\.follow\.findMany|blocks:|blockedBy:/);
    assert.doesNotMatch(editPage, /else if \(newStatus !== "PUBLISHED"\) \{\s*publishedAt = null/);
  });

  it("guards blog edit status writes against stale reads", () => {
    const editPage = source("src/app/dashboard/blog/[id]/edit/page.tsx");

    assert.match(editPage, /updatedAt: true/);
    assert.match(editPage, /tx\.blogPost\.updateMany\(\{\s*where: \{\s*id,\s*authorId: author\.id,\s*status: existing\.status,\s*updatedAt: existing\.updatedAt/s);
    assert.match(editPage, /if \(claimed\.count === 0\) return null/);
    assert.match(editPage, /Post changed while saving\. Refresh and try again\./);
    assert.doesNotMatch(editPage, /prisma\.blogPost\.update\(\{\s*where: \{ id \}/);
  });

  it("validates blog status input instead of relying on enum casts", () => {
    const helper = source("src/lib/blogStatusInput.ts");
    const newPage = source("src/app/dashboard/blog/new/page.tsx");
    const editPage = source("src/app/dashboard/blog/[id]/edit/page.tsx");

    assert.match(helper, /CREATE_STATUSES/);
    assert.match(helper, /UPDATE_STATUSES/);
    assert.match(helper, /allowed\.has\(status as BlogPostStatus\)/);
    assert.match(newPage, /parseCreateBlogStatus\(formData\.get\("status"\)\)/);
    assert.match(editPage, /parseUpdateBlogStatus\(formData\.get\("status"\)\)/);
    assert.doesNotMatch(newPage, /formData\.get\("status"\) as/);
    assert.doesNotMatch(editPage, /formData\.get\("status"\) as/);
  });

  it("includes public blog tags in publish-time profanity checks", () => {
    const newPage = source("src/app/dashboard/blog/new/page.tsx");
    const editPage = source("src/app/dashboard/blog/[id]/edit/page.tsx");

    assert.match(newPage, /containsProfanity\(`\$\{title\} \$\{excerpt \?\? ""\} \$\{materialDisclosure \?\? ""\} \$\{body\} \$\{tags\.join\(" "\)\}`\)/);
    assert.match(editPage, /containsProfanity\(`\$\{title\} \$\{excerpt \?\? ""\} \$\{materialDisclosure \?\? ""\} \$\{body\} \$\{tags\.join\(" "\)\}`\)/);
  });

  it("supports material connection disclosures on blog posts", () => {
    const schema = source("prisma/schema.prisma");
    const migration = source("prisma/migrations/20260530061000_add_blog_material_disclosure/migration.sql");
    const form = source("src/components/BlogPostForm.tsx");
    const newPage = source("src/app/dashboard/blog/new/page.tsx");
    const editPage = source("src/app/dashboard/blog/[id]/edit/page.tsx");
    const publicPage = source("src/app/blog/[slug]/page.tsx");

    assert.match(schema, /materialDisclosure\s+String\?\s+@db\.VarChar\(500\)/);
    assert.match(migration, /ADD COLUMN "materialDisclosure" VARCHAR\(500\)/);
    assert.match(form, /name="materialDisclosure"/);
    assert.match(form, /maxLength=\{500\}/);
    assert.match(source("src/lib/blogInput.ts"), /sanitizeText\(String\(formData\.get\("materialDisclosure"\)/);
    for (const page of [newPage, editPage]) assert.match(page, /normalizeBlogOptionalText\(formData\)/);
    assert.match(newPage, /materialDisclosure,/);
    assert.match(editPage, /materialDisclosure: true/);
    assert.match(editPage, /materialDisclosure: post\.materialDisclosure \?\? ""/);
    assert.match(publicPage, /post\.materialDisclosure/);
    assert.match(publicPage, /Disclosure/);
  });

  it("retries create-time blog slug collisions instead of surfacing P2002", () => {
    const newPage = source("src/app/dashboard/blog/new/page.tsx");

    assert.match(newPage, /Prisma\.PrismaClientKnownRequestError/);
    assert.match(newPage, /error\.code !== "P2002"/);
    assert.match(newPage, /error\.meta\?\.target/);
    assert.match(newPage, /error\.meta\?\.driverAdapterError/);
    assert.match(newPage, /fields\.length === 1 && fields\[0\] === "slug"/);
    assert.match(newPage, /slug = `\$\{baseSlug\}-\$\{attempt\+\+\}`/);
  });
});

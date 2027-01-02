import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as privacy from "../src/lib/reviewAuthorPrivacy.ts";

const person = (id, authorName, replies = []) => ({
  id, body: `Comment ${id}`, createdAt: new Date("2026-12-31T02:30:00Z"), authorId: `user-${id}`, authorName,
  authorImageUrl: null, authorSellerAvatarUrl: null, authorSellerProfilePresent: false, replies,
});
const thread = () => [person("one", "Jordan Smithson", [person("two", "Casey Lee Rivera", [person("three", "robin@example.test")])])];

test("the public comment reader shortens every name in a thread", async () => {
  const { GET } = loadWithStubs("src/app/api/blog/[slug]/comments/route.ts", {
    zod: await import("zod"),
    "@/lib/reviewAuthorPrivacy": privacy,
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }), getIP: () => "ip" },
    "@/lib/privateResponse": { privateJson: (body) => body },
    "@/lib/blogVisibility": { publicBlogPostWhere: (where) => where },
    "@/lib/db": { prisma: {
      blogPost: { findFirst: async () => ({ id: "post" }) }, blogComment: { findMany: async () => thread() },
    } },
  });
  const json = JSON.stringify(await GET(new Request("https://example.test/x"), { params: Promise.resolve({ slug: "post" }) }));
  for (const name of ["Jordan S.", "Casey R.", "User"]) assert.ok(json.includes(`"name":"${name}"`), name);
  assert.doesNotMatch(json, /Smithson|Rivera|robin@/);
});

test("the story page shortens names before they reach the browser and counts replies", async () => {
  let sent;
  const post = {
    id: "post", slug: "post", title: "Story", body: "Body", type: "STANDARD", tags: [], featuredListingIds: [],
    authorId: "author", authorType: "STAFF", authorName: "Grainline", sellerProfileId: null,
    publishedAt: new Date("2026-12-01"), createdAt: new Date("2026-12-01"), updatedAt: new Date("2026-12-01"),
    comments: thread(),
  };
  const { default: Page } = loadWithStubs("src/app/blog/[slug]/page.tsx", {
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "@/lib/reviewAuthorPrivacy": privacy,
    "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
    "@/lib/blogCommentLimits": await import("../src/lib/blogCommentLimits.ts"),
    "@/lib/blog": await import("../src/lib/blog.ts"),
    "@/lib/blocks": { getBlockedUserIdsFor: async () => new Set() },
    "@/lib/queryParams": await import("../src/lib/queryParams.ts"),
    "@/lib/blogVisibility": {
      publicBlogPostWhere: (where) => where, viewerBlogPostWhere: (where) => where,
      publicBlogAuthorPresentation: () => ({ name: "Grainline", imageUrl: null }),
    },
    "@/components/BlogReplyToggle": { default: (props) => { sent = props; return null; } },
    "@/components/InitialsAvatar": { default: () => null },
    "@/lib/db": { prisma: new Proxy({}, { get: (_, table) => ({
      findFirst: async () => table === "blogPost" ? post : null, findUnique: async () => null, findMany: async () => [],
    }) }) },
  });
  const html = renderToStaticMarkup(await Page({
    params: Promise.resolve({ slug: "post" }), searchParams: Promise.resolve({}),
  }));
  assert.match(html, />Jordan S\.</);
  assert.match(html, /3 comments</);
  assert.doesNotMatch(html + JSON.stringify(sent), /Smithson|Rivera|robin@/);
  assert.equal(sent.replies[0].authorName, "Casey R.");
  const { BLOG_REPLY_COMMENT_LIMIT: replies, BLOG_NESTED_REPLY_COMMENT_LIMIT: nested } =
    await import("../src/lib/blogCommentLimits.ts");
  const heading = async comments => {
    post.comments = comments;
    const page = renderToStaticMarkup(await Page({
      params: Promise.resolve({ slug: "post" }), searchParams: Promise.resolve({}),
    }));
    return page;
  };
  const group = count => Array.from({ length: count }, (_, i) => person("child-" + i, "Oak"));
  // No more top-level threads, but either type of reply can still be capped.
  assert.match(await heading([person("root", "Oak", group(replies))]), new RegExp(">" + (1 + replies) + " comments shown<"));
  assert.match(await heading([person("root", "Oak", [person("r", "Oak", group(nested))])]), new RegExp(">" + (2 + nested) + " comments shown<"));
  assert.match(await heading([]), />No comments yet</);
  assert.match(await heading([person("only", "Oak")]), />1 comment</);
});

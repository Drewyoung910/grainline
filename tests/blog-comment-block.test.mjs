import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { z } from "zod";
import * as sanitize from "../src/lib/sanitize.ts";
import * as textLength from "../src/lib/textLength.ts";
import * as reviewAuthorPrivacy from "../src/lib/reviewAuthorPrivacy.ts";

function loadPost({ blocked = [], parent = null } = {}) {
  const created = [];
  const attempts = [];
  const blogCommentRatelimit = {};
  const dependencies = {
    "next/server": {},
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/db": {
      prisma: {
        blogPost: {
          findFirst: async () => ({ id: "post", authorId: "maker", title: "Post" }),
        },
        blogComment: {
          findUnique: async () => parent,
          create: async ({ data }) => {
            created.push(data);
            return { id: "comment" };
          },
        },
      },
    },
    "@/lib/userIdentityAccess": {
      userClerkGate: async () => ({ id: "me", banned: false, deletedAt: null }),
      userIdByClerkId: async () => ({ id: "me" }),
    },
    "@/lib/reviewAuthorPrivacy": reviewAuthorPrivacy,
    "@/lib/sanitize": sanitize,
    "@/lib/textLength": textLength,
    "@/lib/profanity": { containsProfanity: () => ({ flagged: false, matches: [] }) },
    "@/lib/profanityTelemetry": { captureProfanityFlag: () => {} },
    "@/lib/ratelimit": {
      blogCommentRatelimit,
      getIP: () => "1.1.1.1",
      rateLimitResponse: () => ({}),
      safeRateLimit: async (limiter, user) => {
        assert.equal(limiter, blogCommentRatelimit);
        attempts.push(user);
        return { success: true };
      },
      searchRatelimit: {},
    },
    "@/lib/blogVisibility": { publicBlogPostWhere: (where) => where },
    "@/lib/blogCommentLimits": {},
    "@/lib/requestBody": {
      isInvalidJsonBodyError: () => false,
      isRequestBodyTooLargeError: () => false,
      readBoundedJson: async (req) => req.body,
    },
    "@/lib/httpStatus": {
      HTTP_STATUS: { CREATED: 201, BAD_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, PAYLOAD_TOO_LARGE: 413 },
    },
    "@/lib/privateResponse": {
      privateJson: (body, init) => ({ body, status: init?.status ?? 200 }),
      privateResponse: (response) => response,
    },
    "@/lib/blocks": { getBlockedUserIdsFor: async () => new Set(blocked) },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    zod: { z },
  };
  const path = "src/app/api/blog/[slug]/comments/route.ts";
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInThisContext(`(function (exports, require) {${javascript}\n})`)(exports, (name) => {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw new Error(`Unexpected dependency ${name}`);
  });
  return { POST: exports.POST, created, attempts };
}

const context = { params: Promise.resolve({ slug: "post" }) };

test("a user blocked either way with the post author cannot comment", async () => {
  const { POST, created } = loadPost({ blocked: ["maker"] });
  const response = await POST({ body: { body: "hello" } }, context);
  assert.equal(response.status, 404);
  assert.equal(created.length, 0);
});

test("a user cannot reply to a comment author they are blocked with", async () => {
  const { POST, created } = loadPost({
    blocked: ["other"],
    parent: { id: "parent", postId: "post", parentId: null, approved: true, authorAccountActive: true, authorId: "other" },
  });
  const response = await POST({ body: { body: "hello", parentId: "parent" } }, context);
  assert.equal(response.status, 400);
  assert.equal(created.length, 0);
});

test("an unblocked user can still comment", async () => {
  const { POST, created } = loadPost();
  const response = await POST({ body: { body: "hello" } }, context);
  assert.equal(response.status, 201);
  assert.equal(created.length, 1);
});

for (const parentId of [undefined, "parent"]) {
  test(`a blog ${parentId ? "reply" : "comment"} that expands past 2,000 characters can be corrected`, async () => {
    const { POST, created, attempts } = loadPost({
      parent: { id: "parent", postId: "post", parentId: null, approved: true, authorAccountActive: true, authorId: "other" },
    });
    const send = (body) => POST({ body: { body, parentId } }, context);
    const refused = await send("½" + "a".repeat(1997) + "!");
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /2,000/);
    assert.deepEqual(created, []);

    const saved = await send("½" + "a".repeat(1996) + "🪵");
    assert.equal(saved.status, 201);
    assert.deepEqual(attempts, ["me", "me"]);
    assert.equal(created.length, 1);
    assert.equal(created[0].body, "1⁄2" + "a".repeat(1996) + "🪵");
    assert.equal(created[0].parentId, parentId ?? null);
    assert.equal(created[0].approved, false);
  });
}

test("blog comments keep the original input cap and require nonempty text after sanitizing", async () => {
  const { POST, created } = loadPost();
  assert.equal((await POST({ body: { body: " " + "a".repeat(2000) } }, context)).status, 400);
  assert.equal((await POST({ body: { body: "<b> </b>" } }, context)).status, 400);
  assert.deepEqual(created, []);
});

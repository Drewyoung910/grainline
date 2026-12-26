import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import sanitizeHtml from "sanitize-html";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.BLOG_FEATURED_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const blog = loadWithStubs(source("src/lib/blog.ts"));
const sanitize = loadWithStubs(source("src/lib/sanitize.ts"), {
  "sanitize-html": { default: sanitizeHtml },
  "./textNormalization.ts": loadWithStubs(source("src/lib/textNormalization.ts")),
});
const blogInput = loadWithStubs(source("src/lib/blogInput.ts"), {
  "@/lib/sanitize": sanitize,
  "@/lib/textLength": loadWithStubs(source("src/lib/textLength.ts")),
});
const listings = Array.from({ length: 7 }, (_, index) => ({ id: `listing-${index + 1}`, title: `Oak piece ${index + 1}`, photoUrl: `https://cdn.example/oak-${index + 1}.jpg` }));
const ids = listings.map(listing => listing.id);
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join("");
  return tree && typeof tree === "object" ? text(tree.props?.children) : "";
}

// Execute the actual form's hooks, JSX and checkbox handlers with an explicit
// React port. This is not a native form submission or browser focus proof.
function formFixture(featuredListingIds = []) {
  const slots = []; let cursor = 0;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
  };
  const loaded = loadWithStubs(source("src/components/BlogPostForm.tsx"), {
    react, "react/jsx-runtime": jsx, "@/lib/blog": blog,
    "@/components/ActionForm": { default: "action-form", SubmitButton: "submit-button" },
    "@/components/ListingPicker": { default: "listing-picker" },
  });
  // The real picker, drawn in place, so its checkboxes are the ones tested.
  const Picker = loadWithStubs(source("src/components/ListingPicker.tsx"), {
    "react/jsx-runtime": jsx, "@/components/icons": { Check: "check" }, "@/components/MediaImage": { default: "media-image" },
  }).default;
  const drawn = node => {
    if (Array.isArray(node)) return node.map(drawn);
    if (!node || typeof node !== "object") return node;
    if (node.type === "listing-picker") return Picker(node.props);
    return { ...node, props: { ...node.props, children: drawn(node.props?.children) } };
  };
  const render = () => {
    cursor = 0;
    return drawn(loaded.default({ action: async () => ({ ok: true }), isStaff: false, listings, defaultValues: { featuredListingIds } }));
  };
  const checkboxes = tree => nodes(tree).filter(node => node.type === "input" && node.props.name === "featuredListingIds");
  return {
    render, checkboxes,
    checkbox: (tree, id) => checkboxes(tree).find(node => node.props.value === id),
    submitted: tree => checkboxes(tree).filter(node => (node.props.checked ?? node.props.defaultChecked) && !node.props.disabled).map(node => node.props.value),
  };
}

test("featured selection: the editor shows its limit and leaves six chosen checkboxes submittable", () => {
  const f = formFixture(ids.slice(0, 6)), tree = f.render();
  assert.equal(f.checkbox(tree, ids[6]).props.disabled, true, "the seventh choice cannot silently become an unsaved selection");
  assert.match(text(nodes(tree).find(node => node.props?.id === "blog-featured-count")), /6 \/ 6 selected/);
  assert.deepEqual(f.submitted(tree), ids.slice(0, 6));
  assert.ok(f.checkboxes(tree).slice(0, 6).every(node => !node.props.disabled));
  assert.equal(nodes(tree).find(node => node.type === "submit-button").props.disabled, false);
});
test("featured selection: removing one at the limit enables a replacement and preserves all other choices", () => {
  const f = formFixture(ids.slice(0, 6)); let tree = f.render();
  assert.equal(f.checkbox(tree, ids[6]).props.disabled, true);
  f.checkbox(tree, ids[1]).props.onChange({ target: { checked: false } }); tree = f.render();
  assert.equal(f.checkbox(tree, ids[6]).props.disabled, false);
  f.checkbox(tree, ids[6]).props.onChange({ target: { checked: true } }); tree = f.render();
  assert.deepEqual(f.submitted(tree), [ids[0], ...ids.slice(2, 7)]);
  assert.equal(f.checkbox(tree, ids[1]).props.disabled, true);
  assert.match(text(nodes(tree).find(node => node.props?.id === "blog-featured-count")), /6 \/ 6 selected/);
});
test("featured selection: legacy over-limit defaults remain visible and recoverable instead of being truncated", () => {
  const f = formFixture(ids); let tree = f.render();
  assert.match(text(nodes(tree).find(node => node.props?.role === "alert")), /Choose up to 6 featured listings/);
  assert.deepEqual(f.submitted(tree), ids);
  assert.equal(nodes(tree).find(node => node.type === "submit-button").props.disabled, true);
  f.checkbox(tree, ids[6]).props.onChange({ target: { checked: false } }); tree = f.render();
  assert.equal(nodes(tree).some(node => node.props?.id === "blog-featured-error"), false);
  assert.equal(nodes(tree).find(node => node.type === "submit-button").props.disabled, false);
  assert.deepEqual(f.submitted(tree), ids.slice(0, 6));
});
test("featured selection: duplicate and unavailable defaults do not consume visible checkbox capacity", () => {
  const f = formFixture([ids[0], ids[0], "unavailable"]), tree = f.render();
  assert.deepEqual(f.submitted(tree), [ids[0]]);
  assert.ok(f.checkboxes(tree).every(node => !node.props.disabled));
  assert.match(text(nodes(tree).find(node => node.props?.id === "blog-featured-count")), /1 \/ 6 selected/);
});

test("featured selection: each choice shows its cover photo and its name", () => {
  const f = formFixture(), tree = f.render();
  const photos = nodes(tree).filter(node => node.type === "media-image");
  assert.deepEqual(photos.map(node => node.props.src), listings.map(listing => listing.photoUrl));
  assert.ok(listings.every(listing => text(tree).includes(listing.title)));
});

// Run the actual selection authority; eligibility is an explicit test port,
// not a claim about PostgreSQL policy or public/owner projection internals.
function authorityFixture(allowed = ids) {
  const reads = [];
  const loaded = loadWithStubs(source("src/lib/blogFeaturedListingAccess.ts"), {
    "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE" } }, "@/lib/blog": blog,
    "@/lib/listingOwnerAccess": { listingOwnerSummaryRows: async (...args) => { reads.push({ kind: "owner", args }); return allowed.map(id => ({ id })); } },
    "@/lib/listingPublicCatalogAccess": { listingPublicCatalogPage: async (...args) => { reads.push({ kind: "public", args }); return { listings: allowed.map(id => ({ id })) }; } },
  });
  return { reads, verify: loaded.verifiedBlogFeaturedListingIds };
}
for (const isStaff of [false, true]) {
  const role = isStaff ? "staff" : "maker";
  test(`featured selection: ${role} authority refuses seven distinct IDs before a catalog read`, async () => {
    const f = authorityFixture();
    await assert.rejects(f.verify({ actorUserId: "actor", isStaff, listingIds: ids }), error => error instanceof RangeError && /Choose up to 6/.test(error.message));
    assert.equal(f.reads.length, 0);
  });
  test(`featured selection: ${role} authority preserves all six and deduplicates without changing eligibility`, async () => {
    const f = authorityFixture(ids.slice(0, 6));
    assert.deepEqual(await f.verify({ actorUserId: "actor", isStaff, listingIds: [...ids.slice(0, 6), ids[0]] }), ids.slice(0, 6));
    assert.equal(f.reads.length, 1);
    if (isStaff) {
      assert.deepEqual(f.reads[0], { kind: "public", args: [null, { listingIds: ids.slice(0, 6) }, 0, 6] });
    } else {
      assert.deepEqual(f.reads[0], { kind: "owner", args: ["actor", { status: "ACTIVE" }] });
    }
    assert.deepEqual(await f.verify({ actorUserId: "actor", isStaff, listingIds: [ids[0], "not-eligible", "invalid/id"] }), [ids[0]]);
  });
}

test("featured selection: covers come from the maker's own active listings, and names survive a failed read", async () => {
  const load = read => loadWithStubs(source("src/lib/blogFeaturedListingAccess.ts"), {
    "@prisma/client": { ListingStatus: { ACTIVE: "ACTIVE" } }, "@/lib/blog": blog, "@/lib/listingOwnerAccess": { listingOwnerSummaryRows: read },
  }).listingsWithCovers;
  const rows = [{ id: "a", title: "Box" }, { id: "b", title: "Bowl" }], asked = [];
  const covers = load(async (...args) => { asked.push(args); return [{ id: "a", photos: [{ url: "https://cdn.example/a.jpg" }] }, { id: "b", photos: [] }]; });
  assert.deepEqual(await covers("actor", rows), [{ ...rows[0], photoUrl: "https://cdn.example/a.jpg" }, { ...rows[1], photoUrl: null }]);
  assert.deepEqual(asked, [["actor", { status: "ACTIVE" }]]);
  const offline = load(async () => { throw new Error("fixture read offline"); });
  assert.deepEqual(await offline("actor", rows), rows.map(row => ({ ...row, photoUrl: null })));
});

const enumValues = { STANDARD: "STANDARD", BEHIND_THE_BUILD: "BEHIND_THE_BUILD", MAKER_SPOTLIGHT: "MAKER_SPOTLIGHT", GIFT_GUIDE: "GIFT_GUIDE", WOOD_EDUCATION: "WOOD_EDUCATION" };
// The actual nested server actions execute with explicit identity, limiter,
// media, profanity, transaction and redirect ports. No real write/provider call.
async function actionFixture(kind, isStaff, { changeBeforeWrite = false } = {}) {
  const writes = [], f = authorityFixture();
  const existing = {
    id: "post-1", slug: "oak-build", title: "Oak build", body: "Build notes", authorId: "actor", sellerProfileId: "seller",
    status: "DRAFT", type: "STANDARD", publishedAt: null, updatedAt: new Date("2026-12-08T00:00:00Z"),
    tags: [], featuredListingIds: [], coverImageUrl: null, videoUrl: null, materialDisclosure: null, excerpt: null, metaDescription: null,
  };
  function changePost() { existing.updatedAt = new Date(existing.updatedAt.getTime() + 1); }
  const tx = { blogPost: {
    create: async ({ data }) => { writes.push(data); return { ...existing, ...data }; },
    updateMany: async ({ where, data }) => {
      if (changeBeforeWrite) changePost();
      if (where.updatedAt?.getTime() !== existing.updatedAt.getTime()) return { count: 0 };
      writes.push(data);
      return { count: 1 };
    },
    findUnique: async () => existing,
  } };
  const signal = (kind, href) => { throw Object.assign(new Error(kind), { kind, href }); };
  const page = loadWithStubs(source(kind === "create" ? "src/app/dashboard/blog/new/page.tsx" : "src/app/dashboard/blog/[id]/edit/page.tsx"), {
    "react/jsx-runtime": jsx,
    "next/navigation": { redirect: href => signal("redirect", href), notFound: () => signal("not-found") },
    "@clerk/nextjs/server": { auth: async () => ({ userId: "fixture-clerk" }) },
    "@/lib/userIdentityAccess": { userClerkGate: async () => ({ id: "actor", role: isStaff ? "ADMIN" : "USER", banned: false, deletedAt: null }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerBlogEditor: async () => ({ sellerProfileId: "seller", listings }) },
    "@prisma/client": { BlogPostType: enumValues, BlogAuthorType: { MAKER: "MAKER", STAFF: "STAFF" }, Prisma: { PrismaClientKnownRequestError: class extends Error {} } },
    "@/lib/blog": blog, "@/lib/blogStatusInput": loadWithStubs(source("src/lib/blogStatusInput.ts"), {
      "@prisma/client": { BlogPostStatus: { DRAFT: "DRAFT", PUBLISHED: "PUBLISHED", ARCHIVED: "ARCHIVED" } },
    }),
    "@/components/BlogPostForm": { default: "blog-form" },
    "@/lib/blogInput": blogInput,
    "@/lib/sanitize": sanitize,
    "@/lib/tags": { normalizeTags: values => values },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }), blogCreateRatelimit: {}, blogDraftRatelimit: {}, blogStatusRatelimit: {} },
    "@/lib/profanity": { containsProfanity: () => ({ flagged: false, matches: [] }) },
    "@/lib/blogFeaturedListingAccess": { verifiedBlogFeaturedListingIds: f.verify, listingsWithCovers: async (_actor, rows) => rows },
    "@/lib/db": { prisma: {
      blogPost: {
        findUnique: async ({ select }) => kind === "create" ? null
          : Object.fromEntries(Object.keys(select).map(key => [key, existing[key]])),
      },
      $transaction: async callback => callback(tx),
    } },
    "@/lib/directUploadLifecycle": { syncBlogPostDirectUploadReferences: async () => {} },
  }).default;
  const tree = await page({ params: Promise.resolve({ id: existing.id }) });
  const action = nodes(tree).find(node => node.type === "blog-form").props.action;
  return {
    writes, reads: f.reads, changePost,
    async submit(selected, overrides = {}) {
      const data = new FormData();
      for (const [key, value] of Object.entries({ title: "Oak build", body: "Build notes", type: "STANDARD", status: "DRAFT", ...overrides })) data.set(key, value);
      for (const id of selected) data.append("featuredListingIds", id);
      try { return await action(null, data); } catch (error) { if (error.kind === "redirect") return { redirect: error.href }; throw error; }
    },
  };
}
test("an old blog tab cannot overwrite edits saved since opening", async () => {
  const f = await actionFixture("edit", false);
  f.changePost();
  assert.match((await f.submit([])).error, /changed after you opened/);
  assert.deepEqual(f.writes, []);
});

test("a competing edit after the submit read still prevents the conditional write", async () => {
  const f = await actionFixture("edit", false, { changeBeforeWrite: true });
  assert.match((await f.submit([])).error, /changed while saving/);
  assert.deepEqual(f.writes, []);
});

for (const kind of ["create", "edit"]) {
  test(`blog ${kind} draft still saves blank optional fields as null`, async () => {
    const f = await actionFixture(kind, false);
    assert.deepEqual(await f.submit([], { materialDisclosure: "<b> </b>", excerpt: " " }), { redirect: "/dashboard/blog" });
    for (const field of ["materialDisclosure", "excerpt", "metaDescription"]) assert.equal(f.writes[0][field], null);
  });
  for (const [field, max, label] of [
    ["materialDisclosure", 500, /disclosure/i], ["excerpt", 200, /excerpt/i], ["metaDescription", 160, /meta description/i],
  ]) {
    test(`blog ${kind} draft keeps ${field} editable when a fraction expands past the limit`, async () => {
      const f = await actionFixture(kind, false), form = formFixture();
      assert.equal(form.render().props.preserveOnError, true);
      const input = () => nodes(form.render()).find(node => node.props?.name === field).props;
      const draft = "½" + "x".repeat(max - 5) + "🪵A2";
      assert.equal(draft.length, input().maxLength);
      input().onChange({ target: { value: draft } });
      const result = await f.submit([], { [field]: input().value });
      assert.equal(result.ok, false);
      assert.match(result.error, label);
      assert.ok(result.error.includes(String(max + 1)) && result.error.includes(String(max)));
      assert.equal(f.writes.length, 0);
      assert.equal(input().value, draft);
      input().onChange({ target: { value: draft.replace("x", "") } });
      assert.deepEqual(await f.submit([], { [field]: input().value }), { redirect: "/dashboard/blog" });
      assert.equal(f.writes.length, 1);
      assert.equal(f.writes[0][field], "1⁄2" + "x".repeat(max - 6) + "🪵A2");
    });
  }
  for (const isStaff of [false, true]) {
    const role = isStaff ? "staff" : "maker";
    test(`featured selection: actual ${role} ${kind} action returns a recoverable error for seven, without a write`, async () => {
      const f = await actionFixture(kind, isStaff), result = await f.submit(ids);
      assert.equal(result.ok, false, "do not redirect after silently saving only six");
      assert.match(result.error, /Choose up to 6 featured listings/);
      assert.equal(f.writes.length, 0); assert.equal(f.reads.length, 0);
    });
    test(`featured selection: actual ${role} ${kind} action saves every chosen ID within the limit`, async () => {
      const f = await actionFixture(kind, isStaff);
      assert.deepEqual(await f.submit(ids.slice(0, 6)), { redirect: "/dashboard/blog" });
      assert.equal(f.writes.length, 1); assert.deepEqual(f.writes[0].featuredListingIds, ids.slice(0, 6));
    });
  }
}

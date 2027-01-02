import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.MAKER_CARD_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const mapCards = loadWithStubs(source("src/lib/makerMapCards.ts"));
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const answer = (name = "Current Oak") => ({
  id: "oak", name, path: "/seller/oak", avatarUrl: "https://images.example/avatar.jpg",
  photoUrl: "https://images.example/cover.jpg", guildLevel: null,
  isFoundingMaker: false, foundingMakerNumber: null, city: "Austin", state: "TX",
  tagline: "Made in the workshop", rating: null,
});
const response = value => ({ ok: true, json: async () => value });
const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

function componentFixture(path, props, modules = {}) {
  const slots = [], effects = [];
  let cursor = 0, dirty = false, tree, closed = false, currentProps = props;
  const same = (a, b) => a && b && a.length === b.length && a.every((item, i) => Object.is(item, b[i]));
  const hooks = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], next => {
        const value = typeof next === "function" ? next(slots[i]) : next;
        if (!Object.is(value, slots[i])) dirty = true;
        slots[i] = value;
      }];
    },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useCallback: callback => callback,
    useImperativeHandle() {},
    useEffect(fn, deps) {
      const i = cursor++;
      if (!same(slots[i]?.deps, deps)) {
        const cleanup = slots[i]?.cleanup; slots[i] = { deps };
        effects.push(() => { cleanup?.(); slots[i].cleanup = fn(); });
      }
    },
  };
  const Component = loadWithStubs(source(path), { react: hooks, "react/jsx-runtime": jsx, ...modules }).default;
  function render() {
    if (closed) return tree;
    let turns = 0;
    do {
      assert.ok(turns++ < 12, "component effects must converge");
      cursor = 0; dirty = false; tree = Component(currentProps);
      while (effects.length) effects.shift()();
    } while (dirty);
    return tree;
  }
  render();
  return {
    render,
    tree: () => tree,
    update(next) { currentProps = next; return render(); },
    close() { if (closed) return; closed = true; for (const slot of slots) slot?.cleanup?.(); },
  };
}

// Real card hooks, promises and cache mutations; fetch/document/React commits
// are explicit ports. No seller service, browser account, GPU or media URL loads.
function fixture(t) {
  const previous = Object.fromEntries(["fetch", "document", "HTMLElement"].map(key => [key, { exists: key in globalThis, value: globalThis[key] }]));
  const requests = [], cards = [];
  class Element {}
  globalThis.HTMLElement = Element;
  globalThis.document = Object.assign(new EventTarget(), { activeElement: null, body: {} });
  globalThis.fetch = (url, options) => {
    const pending = deferred(); requests.push({ url, options, ...pending }); return pending.promise;
  };
  t.after(() => {
    try { for (const card of cards) card.close(); } finally {
      for (const [key, prior] of Object.entries(previous)) {
        if (prior.exists) globalThis[key] = prior.value; else delete globalThis[key];
      }
    }
  });
  return {
    requests,
    card(cache = new Map(), sellerId = "oak", onClose = () => {}) {
      const card = componentFixture("src/components/MakerMapCard.tsx", {
        sellerId, fallbackName: "Oak fallback", cache, onClose,
      }, {
        "@/lib/makerMapCards": mapCards,
        "@/components/MediaImage": { default: "media-image" },
        "@/lib/publicPaths": { publicSellerPath: id => `/seller/${id}` },
        "@/lib/locationDisplay": { formatCityState: () => "Austin, TX" },
      });
      cards.push(card); return card;
    },
  };
}

test("Escape in the header leaves the maker card open", t => {
  const f = fixture(t);
  let closes = 0;
  const card = f.card(new Map(), "oak", () => closes++);
  const search = new HTMLElement();
  document.activeElement = search;
  document.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" }));
  assert.equal(closes, 0);
  assert.equal(document.activeElement, search);
  assert.equal(f.requests[0].options.signal.aborted, false);
  card.close();
});

test("a badge can consume Escape before the card, and the next Escape closes the card once", t => {
  const f = fixture(t);
  let closes = 0;
  const card = f.card(new Map(), "oak", () => closes++);
  const escape = handled => {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
    if (handled) event.preventDefault();
    card.tree().props.onKeyDown?.(event);
    document.dispatchEvent(event);
  };
  escape(true);
  assert.equal(closes, 0);
  escape(false);
  assert.equal(closes, 1);
});

test("closing a maker card aborts its in-flight detail read", t => {
  const f = fixture(t), card = f.card(); card.close();
  assert.equal(f.requests[0].options?.signal?.aborted, true);
});

for (const outcome of ["HTTP failure", "stale success", "network rejection"]) {
  test(`a retired maker-card ${outcome} cannot erase or replace a newer same-pin cache`, async t => {
    const f = fixture(t), cache = new Map(), old = f.card(cache); old.close();
    const current = f.card(cache), latest = answer();
    f.requests[1].resolve(response(latest)); await flush(); current.render();
    assert.deepEqual(cache.get("oak"), latest);
    if (outcome === "HTTP failure") f.requests[0].resolve({ ok: false });
    else if (outcome === "network rejection") f.requests[0].reject(new Error("old request aborted"));
    else f.requests[0].resolve(response(answer("Retired Oak")));
    await flush(); current.render();
    assert.deepEqual(cache.get("oak"), latest);
    assert.ok(nodes(current.tree()).some(node => node.props?.children === "Current Oak"));
  });
}

test("closing during a pending JSON body also retires its eventual cache write", async t => {
  const f = fixture(t), cache = new Map(), body = deferred(), old = f.card(cache);
  f.requests[0].resolve({ ok: true, json: () => body.promise }); await flush(); old.close();
  f.card(cache); const latest = answer(); f.requests[1].resolve(response(latest)); await flush();
  body.resolve(answer("Retired body")); await flush(); assert.deepEqual(cache.get("oak"), latest);
});

test("only an answer for the requested maker is accepted into that maker's card cache", async t => {
  const f = fixture(t), cache = new Map(), card = f.card(cache);
  f.requests[0].resolve(response({ ...answer("Wrong maker"), id: "walnut", path: "/seller/walnut" }));
  await flush(); card.render(); assert.equal(cache.has("oak"), false);
  assert.ok(nodes(card.tree()).some(node => node.props?.href === "/seller/oak"));
  assert.equal(nodes(card.tree()).some(node => node.props?.children === "Wrong maker"), false);
});

test("successful mounted answers are cached and reopening avoids another request", async t => {
  const f = fixture(t), cache = new Map(), card = f.card(cache), latest = answer();
  f.requests[0].resolve(response(latest)); await flush(); card.render(); card.close();
  const reopened = f.card(cache); assert.equal(f.requests.length, 1); assert.deepEqual(cache.get("oak"), latest);
  assert.ok(nodes(reopened.tree()).some(node => node.props?.children === "Current Oak"));
});

test("failures are already retryable on reopening and preserve the ordinary Workshop alternative", async t => {
  const f = fixture(t), cache = new Map(), card = f.card(cache);
  f.requests[0].resolve({ ok: false }); await flush(); card.render();
  assert.equal(cache.has("oak"), false);
  assert.ok(nodes(card.tree()).some(node => node.props?.href === "/seller/oak"));
  card.close(); const reopened = f.card(cache); assert.equal(f.requests.length, 2);
  f.requests[1].resolve(response(answer())); await flush(); reopened.render();
  assert.equal(cache.get("oak").name, "Current Oak");
});

test("malformed JSON remains a recoverable read failure, not a cached success", async t => {
  const f = fixture(t), cache = new Map(), card = f.card(cache);
  f.requests[0].resolve({ ok: true, json: async () => { throw new Error("invalid JSON"); } });
  await flush(); card.render(); assert.equal(cache.has("oak"), false);
  assert.ok(nodes(card.tree()).some(node => node.props?.href === "/seller/oak"));
});

for (const image of ["photoUrl", "avatarUrl"]) {
  test(`maker ${image} uses the existing failure-aware image and recovers to a neutral surface`, async t => {
    const f = fixture(t), card = f.card(); f.requests[0].resolve(response(answer())); await flush(); card.render();
    const child = nodes(card.tree()).find(node => node.props?.src === answer()[image]);
    assert.equal(child?.type, "media-image", "do not raw-render a broken map-card image");
    const media = componentFixture("src/components/MediaImage.tsx", child.props);
    assert.equal(media.tree().type, "img"); media.tree().props.onError({}); media.render();
    assert.equal(media.tree().type, "div"); assert.equal(media.tree().props["aria-hidden"], "true");
    assert.match(media.tree().props.className, /bg-\[#EFEAE0\]/u); media.close();
  });
}

const maker = {
  id: "oak", displayName: "Oak Studio", avatarImageUrl: "https://images.example/maker-avatar.jpg",
  ownerImageUrl: null, bannerImageUrl: "https://images.example/maker-cover.jpg", coverImageUrl: null,
  city: "Austin", state: "TX", guildLevel: null, featuredListingIds: [], createdAt: "2026-01-01",
};
const pageModules = {
  "react/jsx-runtime": jsx,
  "next/link": { default: "a" },
  "@clerk/nextjs/server": { auth: async () => ({ userId: null }) },
  "@/components/MediaImage": { default: "media-image" },
  "@/lib/publicPaths": { publicSellerPath: id => `/seller/${id}` },
  "@/lib/avatarInitials": { avatarInitial: name => name?.slice(0, 1) ?? "M" },
  "@/lib/sellerRatingSummary": { getSellerRatingMap: async () => new Map() },
  "@/lib/locationDisplay": { formatCityState: () => "Austin, TX", displayUsState: () => "Texas" },
};

function checkFailedMedia(tree, url, initial) {
  const child = nodes(tree).find(node => node.props?.src === url);
  assert.equal(child?.type, "media-image", `failure recovery must own ${url}`);
  const media = componentFixture("src/components/MediaImage.tsx", child.props);
  assert.equal(media.tree().type, "img"); media.tree().props.onError({}); media.render();
  assert.equal(media.tree().type, "div"); assert.ok(media.tree().props.className);
  if (initial) assert.equal(media.tree().props.children, initial);
  media.close();
}

test("Similar Makers preserves its avatar initial after a failed image", async () => {
  const Component = loadWithStubs(source("src/components/SimilarMakers.tsx"), {
    ...pageModules, "@/lib/sellerProfilePublicAccess": { sellerPublicSimilarMakers: async () => [maker] },
  }).default;
  const tree = await Component({ listingId: "piece", metroName: "Austin", city: "Austin", state: "TX", viewerUserId: null });
  checkFailedMedia(tree, maker.avatarImageUrl, "O");
  checkFailedMedia(tree, maker.bannerImageUrl);
});

test("metro maker covers and avatars use failure-aware media without changing public links", async () => {
  const Component = loadWithStubs(source("src/app/makers/[metroSlug]/page.tsx"), {
    ...pageModules,
    "@/lib/db": { prisma: { metro: { findUnique: async () => ({ id: "austin", name: "Austin", state: "TX", parentMetroId: null }) } } },
    "@/lib/sellerProfilePublicAccess": { sellerPublicMetroMakers: async () => [maker], sellerPublicMetroCount: async () => 1, sellerPublicNearbyMetros: async () => [] },
  }).default;
  const tree = await Component({ params: Promise.resolve({ metroSlug: "austin-tx" }) });
  checkFailedMedia(tree, maker.avatarImageUrl); checkFailedMedia(tree, maker.bannerImageUrl);
  assert.ok(nodes(tree).some(node => node.props?.href === "/seller/oak"));
});

test("homepage featured-maker avatars retain their initials and author media retains a fallback", async () => {
  const also = { ...maker, id: "walnut", displayName: "Walnut Studio", avatarImageUrl: "https://images.example/also-avatar.jpg" };
  const authorAvatar = "https://images.example/author.jpg";
  const Component = loadWithStubs(source("src/app/page.tsx"), {
    ...pageModules,
    "next/cache": { unstable_cache: callback => callback },
    "@/lib/db": { prisma: { listing: { findMany: async () => [] }, blogPost: { findMany: async () => [{ id: "post", slug: "post", title: "Workshop notes", type: "STORY" }] } } },
    "@/lib/blocks": { getBlockedIdsFor: async () => ({ blockedUserIds: new Set(), blockedSellerIds: [] }) },
    "@/lib/sellerProfilePublicAccess": { sellerPublicFeaturedMakers: async () => [maker, also], sellerPublicMapPoints: async () => [], sellerPublicListingCards: async () => [] },
    "@/lib/sellerFollowAccess": { sellerPublicFollowStateBatch: async () => [] },
    "@/lib/homepageStats": { getCachedHomepageStats: async () => ({ makers: 0, pieces: 0, fulfilledOrders: 0 }) },
    "@/lib/publicSellerStats": { getCachedPublicSellerStats: async () => null },
    "@/lib/blogVisibility": { publicBlogPostWhere: value => value, publicBlogAuthorPresentation: () => ({ name: "Writer", imageUrl: authorAvatar }) },
    "@/lib/blog": { BLOG_TYPE_COLORS: {}, BLOG_TYPE_LABELS: {} },
  }).default;
  const tree = await Component();
  checkFailedMedia(tree, maker.avatarImageUrl, "O"); checkFailedMedia(tree, also.avatarImageUrl, "W");
  checkFailedMedia(tree, authorAvatar);
});

test("MediaImage keeps optional initials for missing/broken media and clears failure when the URL changes", () => {
  const props = { src: "https://images.example/first.jpg", fallbackContent: "O", fallbackClassName: "rounded-full bg-neutral-200", alt: "" };
  const media = componentFixture("src/components/MediaImage.tsx", props);
  media.tree().props.onError({}); media.render(); assert.equal(media.tree().props.children, "O");
  media.update({ ...props, src: "https://images.example/second.jpg" });
  assert.equal(media.tree().type, "img"); assert.equal(media.tree().props.src, "https://images.example/second.jpg");
  media.update({ ...props, src: null }); assert.equal(media.tree().type, "div"); assert.equal(media.tree().props.children, "O");
  media.close();
});

test("city maker directory discloses the card limit and handles a changing count", async () => {
  const cards = Array.from({ length: 24 }, (_, i) => ({ ...maker, id: "oak" + i }));
  let total = 27;
  const Component = loadWithStubs(source("src/app/makers/[metroSlug]/page.tsx"), {
    ...pageModules,
    "@/lib/db": { prisma: { metro: { findUnique: async () =>
      ({ id: "austin", name: "Austin", state: "TX", parentMetroId: null }) } } },
    "@/lib/sellerProfilePublicAccess": {
      sellerPublicMetroMakers: async (...args) => {
        assert.deepEqual(args, [null, "austin", true, 24]);
        return cards;
      },
      sellerPublicMetroCount: async () => total,
      sellerPublicNearbyMetros: async () => [],
    },
  }).default;
  const render = async () => nodes(await Component({ params: Promise.resolve({ metroSlug: "austin-tx" }) }));
  const words = tree => tree.filter(n => n.type === "p").flatMap(n => n.props.children).join("");
  const links = tree => tree.filter(n => n.props.href?.startsWith("/seller/"));
  const capped = await render();
  assert.match(words(capped), /Showing 24 of 27 makers/);
  assert.equal(links(capped).length, 24);
  assert.ok(capped.some(n => n.props.href === "/browse/austin-tx"));
  total = 0;
  const changed = await render();
  assert.equal(links(changed).length, 24);
  assert.doesNotMatch(words(changed), /No makers|of 0/);
  cards.length = 0;
  assert.match(words(await render()), /No makers/);
  total = 1;
  assert.doesNotMatch(words(await render()), /No makers/);
});

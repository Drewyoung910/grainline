import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFileSync(new URL(path, root), "utf8");

describe("header, favorite, cart, and review regressions", () => {
  it("does not expose the private messages control while signed out", () => {
    const header = source("src/components/Header.tsx");
    assert.match(
      header,
      /<Show when="signed-in">\s*<MessageIconLink key=\{activeUserId \?\? "signed-out"\} \/>\s*<\/Show>/,
    );
    assert.doesNotMatch(header, /sign-in\?redirect_url=\/messages/);
  });

  it("keeps a 44px favorite target around a centered, strongly frosted circle", () => {
    const favorite = source("src/components/FavoriteButton.tsx");
    assert.match(favorite, /h-11 w-11/);
    // The frosted circle's look lives in the .favorite-glass class.
    assert.match(favorite, /favorite-glass absolute h-8 w-8 rounded-full/);
    assert.match(source("src/app/globals.css"), /\.favorite-glass \{[^}]*backdrop-filter/);
    assert.match(favorite, /group-hover\/fav:scale-\[1\.08\]/);
    // Pending saves ignore clicks without the disabled attribute, which
    // restyled the button mid-tap.
    assert.match(favorite, /if \(isPending \|\| pendingRef\.current\) return;/);
    assert.doesNotMatch(favorite, /disabled=\{isPending\}/);
    assert.match(favorite, /saved \? "fill-red-500 stroke-red-500" : "fill-transparent stroke-neutral-900"/);
    assert.match(favorite, /toast\(next \? "Saved to favorites\." : "Removed from favorites\.", "success"\)/);
    // The heart path is drawn symmetric in its box, so it sits centered
    // without a pixel nudge.
    assert.doesNotMatch(favorite, /translate-y-px/);
  });

  it("confirms saved blog changes with the same durable toast system", () => {
    const savedPost = source("src/components/SaveBlogButton.tsx");
    assert.match(savedPost, /const next = !saved;\s*setSaved\(next\);/);
    assert.match(savedPost, /setSaved\(!next\);\s*router\.push/);
    assert.match(savedPost, /toast\(data\.saved \? "Post saved\." : "Removed from saved posts\.", "success"\)/);
    assert.match(savedPost, /aria-pressed=\{saved\}/);
    assert.match(savedPost, /onPointerUp=\{\(event\) => event\.currentTarget\.blur\(\)\}/);
    assert.match(savedPost, /absolute h-8 w-8 rounded-full bg-\[#F7F5F0\]\/62/);
    assert.match(savedPost, /stroke="#171717"/);
  });

  it("provides a leaf review loader that mirrors review cards", () => {
    const path = "src/app/account/reviews/loading.tsx";
    assert.equal(existsSync(new URL(path, root)), true);
    const loader = source(path);
    assert.match(loader, /aria-label="Loading reviews"/);
    assert.match(loader, /card-section flex gap-4 p-4/);
    assert.match(loader, /h-16 w-16 shrink-0 rounded-lg/);
  });

  it("gives the listing review region one stable anchor", () => {
    const listing = source("src/app/listing/[id]/page.tsx");
    const reviews = source("src/components/ReviewsSection.tsx");
    assert.doesNotMatch(listing, /<section id="reviews">/);
    assert.match(reviews, /<section id="reviews"/);
  });

  it("makes the cart fallback match its progress, items, gift, total, and action layout", () => {
    const cart = source("src/app/cart/page.tsx");
    assert.match(cart, /aria-label="Loading cart"/);
    assert.match(cart, /h-10 w-full max-w-md animate-pulse rounded-xl/);
    assert.match(cart, /border-b border-neutral-200\/70 pb-3/);
    assert.match(cart, /size-20 shrink-0 animate-pulse/);
    assert.match(cart, /space-y-2 border-t border-neutral-200\/60 py-4/);
    assert.match(cart, /h-11 w-full animate-pulse rounded-full/);
  });
});

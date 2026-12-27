import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const root = new URL("../", import.meta.url);
const rootPath = fileURLToPath(root);
const require = createRequire(import.meta.url);

function source(path) {
  return readFileSync(new URL(path, root), "utf8");
}

function between(text, start, end) {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `missing ${start}`);
  const to = text.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing ${end} after ${start}`);
  return text.slice(from, to);
}

describe("header signed-out requests and anonymous cart badge (UI-01 / #287)", () => {
  const header = source("src/components/Header.tsx");
  const loadAll = between(header, "const loadAll = React.useCallback", "}, [activeUserId, isLoaded, isSignedIn,");

  it("decides signed-in state from Clerk, not from /api/me answering 200", () => {
    assert.match(header, /const \{ isLoaded, isSignedIn, user \} = useUser\(\)/);
    const notLoaded = loadAll.indexOf("if (!isLoaded) return;");
    const signedOut = loadAll.indexOf("if (!isSignedIn) {");
    const meFetch = loadAll.indexOf('fetch("/api/me"');
    assert.ok(notLoaded > -1 && signedOut > -1 && meFetch > -1);
    assert.ok(notLoaded < meFetch && signedOut < meFetch, "guests must return before any API request");
  });

  it("only requests the signed-in cart and notification counts for a real session", () => {
    const roleGuard = loadAll.indexOf("if (!data?.role) {");
    assert.ok(roleGuard > -1);
    assert.ok(roleGuard < loadAll.indexOf("loadCartCount();"));
    assert.ok(roleGuard < loadAll.indexOf("loadNotifCount();"));
  });

  it("shows the anonymous cart count for guests", () => {
    const signedOutState = between(loadAll, "const showSignedOutState = () => {", "};");
    assert.match(signedOutState, /loadAnonymousCartCount\(\);/);
    assert.match(signedOutState, /setUnreadNotifCount\(0\);/);
    // After a cart change Clerk decides which cart to count, so a signed-in
    // user can't get stuck on the guest count.
    assert.match(header, /if \(isSignedIn\) loadCartCount\(\);\s*else loadAnonymousCartCount\(\);/);
  });
});

describe("mobile menu landmarks and focus return (UI-26)", () => {
  const header = source("src/components/Header.tsx");

  it("names the menu and its inner navigation distinctly", () => {
    assert.equal((header.match(/aria-label="Main navigation"/g) ?? []).length, 1);
    assert.match(header, /role="dialog"\s*aria-label="Menu"/);
    assert.match(header, /<nav\s+ref=\{drawerNavRef\}\s+aria-label="Site"/);
  });

  it("returns keyboard focus without leaving a pointer focus halo", () => {
    assert.match(header, /ref=\{menuButtonRef\}\s*onClick=\{\(\) => \(drawerOpen && !drawerClosing \? closeDrawer\(\) : openDrawer\(\)\)\}/);
    // Escape restores focus for keyboard users. Pointer-close paths retain
    // the default false value so mobile Safari does not leave a halo behind.
    assert.match(header, /if \(e\.key === "Escape"\) \{\s*closeDrawer\(true\)/);
    assert.match(header, /const closeDrawer = React\.useCallback\(\(restoreFocus = false\)/);
    assert.match(header, /onPointerUp=\{\(event\) => event\.currentTarget\.blur\(\)\}/);
    assert.match(header, /if \(drawerOpen \|\| !restoreMenuFocusRef\.current\) return;[\s\S]*?menuButtonRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
    const hamburger = between(header, "{/* Hamburger */}", "</button>");
    assert.match(hamburger, /className=\{mobileIconButtonClass\}/);
    assert.doesNotMatch(hamburger, /drawerOpen[\s\S]*bg-current\/10/);
  });
});

describe("mobile filter and sort sheets (UI-17 / #1234)", () => {
  const sheets = source("src/components/MobileFilterBar.tsx");
  const desktopSort = source("src/components/SortMenu.tsx");
  const sortOptions = source("src/lib/browseSortOptions.ts");
  const header = source("src/components/Header.tsx");

  it("stack the backdrop and sheet above the site header", () => {
    const headerZ = Number(header.match(/<header[\s\S]{0,1000}? isolate inset-x-0 top-0 z-\[(\d+)\]/)?.[1]);
    assert.equal(headerZ, 50);
    const sheetZ = [...sheets.matchAll(/fixed inset-(?:0|x-0 bottom-0) z-\[(\d+)\]/g)].map((m) => Number(m[1]));
    assert.equal(sheetZ.length, 4, "two backdrops and two sheets");
    for (const z of sheetZ) assert.ok(z > headerZ, `z-[${z}] must cover the header`);
    assert.doesNotMatch(sheets, /fixed inset-0 z-40|z-50 flex flex-col bg-white/);
  });

  it("drop the decorative drag handle and fit the visible viewport and safe area", () => {
    assert.doesNotMatch(sheets, /Drag handle|h-1 w-10 rounded-full bg-neutral-300/);
    assert.match(sheets, /max-h-\[85dvh\]/);
    assert.match(sheets, /max-h-\[50dvh\]/);
    assert.doesNotMatch(sheets, /max-h-\[(?:85|50)vh\]/);
    assert.equal((sheets.match(/env\(safe-area-inset-bottom\)/g) ?? []).length, 2);
    assert.equal((sheets.match(/after:top-full after:h-24 after:bg-white/g) ?? []).length, 2);
  });

  it("pin Apply and Reset outside the scrolling filter list", () => {
    const form = between(sheets, "const form = (", "const filterActions = (");
    assert.doesNotMatch(form, /type="submit"/);
    assert.match(form, /id=\{filterFormId\}/);
    assert.match(sheets, /type="submit"\s*form=\{filterFormId\}/);
    const filterSheet = between(sheets, 'aria-label="Filters"', "const sortSheet");
    assert.ok(
      filterSheet.indexOf("{filterActions}") > filterSheet.indexOf("{tagsSection}"),
      "actions render after the scroll area",
    );
  });

  it("gives phone filters the same finished controls as desktop", () => {
    assert.doesNotMatch(sheets, /<select/);
    assert.match(sheets, /aria-controls=\{categoryOpen \? `\$\{baseId\}-mobile-category-options` : undefined\}/);
    assert.match(sheets, /const SHIPS_WITHIN_OPTIONS = \["3", "7", "14", "30"\]/);
    assert.match(sheets, /const RATING_OPTIONS = \["4", "3", "2"\]/);
    assert.match(source("src/lib/searchAreas.ts"), /export const RADIUS_OPTIONS = \["10", "25", "50", "100"\]/);
    assert.match(sheets, /RADIUS_OPTIONS\.map\(/);
    assert.match(sheets, /<input type="hidden" name="sort" value=\{currentSort\} \/>/);
    assert.match(sheets, /useDialogFocus\(mobileOpen,[\s\S]*?initialFocus: "container"/);
    assert.match(sheets, /aria-label="Close filters"/);
    assert.match(sheets, /aria-label="Close sort"/);
    assert.match(sheets, /-mx-4 -mt-4[\s\S]*?px-4 py-3/);
  });

  it("uses one sort model for desktop and mobile presentations", () => {
    assert.match(sheets, /from "@\/lib\/browseSortOptions"/);
    assert.match(desktopSort, /from "@\/lib\/browseSortOptions"/);
    for (const value of ["relevant", "newest", "price_asc", "price_desc", "popular"]) {
      assert.match(sortOptions, new RegExp(`value: "${value}"`));
    }
  });
});

describe("maker map cluster labels (UI-13)", () => {
  it("uses a font the OpenFreeMap liberty style serves", () => {
    const map = source("src/components/AllSellersMap.tsx");
    assert.match(map, /style: "https:\/\/tiles\.openfreemap\.org\/styles\/liberty"/);
    assert.match(map, /"text-font": \["Noto Sans Regular"\]/);
  });
});

describe("global CSS layering (UI-08, UI-11, #1270, #1275)", () => {
  const postcss = require("postcss");
  const css = source("src/app/globals.css");
  const ast = postcss.parse(css);

  function layerOf(selector) {
    const found = [];
    ast.walkRules((rule) => {
      if (rule.selectors.includes(selector)) {
        let parent = rule.parent;
        while (parent && !(parent.type === "atrule" && parent.name === "layer")) {
          parent = parent.parent;
        }
        found.push(parent ? `@${parent.name} ${parent.params}`.trim() : "unlayered");
      }
    });
    return found;
  }

  it("defaults bare borders to the light neutral in @layer base (UI-08)", () => {
    let rule = null;
    ast.walkDecls("border-color", (decl) => {
      if (decl.value === "var(--color-neutral-200, currentColor)") rule = decl.parent;
    });
    assert.ok(rule, "missing default border-color rule");
    assert.deepEqual(rule.selectors, ["*", "::after", "::before", "::backdrop", "::file-selector-button"]);
    assert.equal(rule.parent.type, "atrule");
    assert.equal(`${rule.parent.name} ${rule.parent.params}`, "layer base");
  });

  it("puts the card classes in @layer components so utilities override them (UI-11)", () => {
    for (const selector of [".card-listing", ".card-listing:hover", ".card-section", ".card-warm", ".card-warm:hover"]) {
      assert.deepEqual(layerOf(selector), ["@layer components"], selector);
    }
  });

  it("registers font-display as a utility so variants work (#1270)", () => {
    assert.deepEqual(layerOf(".font-display"), []);
    let utility = null;
    ast.walkAtRules("utility", (rule) => {
      if (rule.params === "font-display") utility = rule;
    });
    assert.ok(utility, "missing @utility font-display");
    // Newsreader from next/font (2026-10-30 font switch), Georgia as fallback.
    assert.match(utility.toString(), /font-family: var\(--font-newsreader\), "Iowan Old Style", Georgia, serif;/);
  });

  it("hides the prose backticks around Seller Handbook code words (#1275)", () => {
    const handbook = source("src/app/seller-handbook/page.tsx");
    assert.match(handbook, /prose-code:before:content-none prose-code:after:content-none/);
    assert.match(handbook, /prose-h2:font-display/);
    assert.match(source("src/app/help/shipping-and-returns/page.tsx"), /prose-headings:font-display/);
    assert.match(source("src/app/help/trust-and-safety/page.tsx"), /prose-headings:font-display/);
  });

  it("compiles the variants and layers with the real Tailwind build", async () => {
    const tailwind = require("@tailwindcss/postcss");
    const input = fileURLToPath(new URL("src/app/globals.css", root));
    const result = await postcss([tailwind({ base: rootPath, optimize: false })]).process(css, { from: input });
    const out = postcss.parse(result.css);
    const owners = new Map();
    out.walkRules((rule) => {
      for (const selector of rule.selectors) {
        let node = rule.parent;
        while (node && !(node.type === "atrule" && node.name === "layer")) node = node.parent;
        if (!owners.has(selector)) owners.set(selector, node ? node.params : "unlayered");
      }
    });
    assert.equal(owners.get(".card-section"), "components");
    assert.equal(owners.get(".card-listing"), "components");
    assert.equal(owners.get(".card-warm"), "components");
    assert.equal(owners.get(".prose-headings\\:font-display"), "utilities");
    assert.equal(owners.get(".prose-h2\\:font-display"), "utilities");
    assert.equal(owners.get(".prose-code\\:before\\:content-none"), "utilities");
    assert.equal(owners.get(".prose-code\\:after\\:content-none"), "utilities");
  });
});

describe("branded root error page (UI-09)", () => {
  const page = source("src/app/global-error.tsx");

  it("renders its own branded document with a retry and a way home", () => {
    assert.doesNotMatch(page, /next\/error/);
    assert.match(page, /<html lang="en">/);
    assert.match(page, /<meta name="robots" content="noindex, nofollow" \/>/);
    assert.match(page, /background: "#F7F5F0"/);
    assert.match(page, /fontFamily: "Georgia, 'Times New Roman', serif"/);
    assert.match(page, /reset,\s*retry,\s*\}: \{/);
    assert.match(page, /onClick=\{\(\) => \(retry \? retry\(\) : reset\(\)\)\}[\s\S]*?Try again/);
    assert.match(page, /<a\s+href="\/"[\s\S]*?background: "#2C1F1A"[\s\S]*?Go home/);
    assert.match(page, /Sentry\.captureException\(error\)/);
  });
});

describe("variant selection reminder", () => {
  it("waits until the buyer has started choosing or tried to buy early", () => {
    const selector = source("src/components/VariantSelector.tsx");
    assert.match(selector, /const anySelected = groups\.some\(\(g\) => selected\[g\.id\]\);/);
    assert.match(
      selector,
      /groups\.length > 0 && \(anySelected \|\| blockedAttemptCount > 0\) && !allSelected && \(/,
    );
    // An early Buy or Add click restarts the shake through the key and
    // announces the missing choice.
    assert.match(selector, /key=\{blockedAttemptCount\}/);
    assert.match(selector, /role=\{blockedAttemptCount > 0 \? "alert" : undefined\}/);
    // Only clicks on the purchase buttons count, not clicks inside the Buy
    // now dialog, which renders inside the same wrapper.
    const panel = source("src/components/ListingPurchasePanel.tsx");
    assert.match(
      panel,
      /onClickCapture=\{\(event\) => \{\s*if \(variantSelectionComplete\) return;\s*if \(!\(event\.target as Element\)\.closest\?\.\("\[data-purchase-action\]"\)\) return;\s*setBlockedVariantAttempts/,
    );
    assert.match(source("src/components/BuyNowButton.tsx"), /data-purchase-action="buy"/);
    assert.match(source("src/components/AddToCartButton.tsx"), /data-purchase-action="cart"/);
    assert.match(panel, /data-purchase-action="buy"/);
  });
});

describe("homepage stat labels (#1271)", () => {
  it("are readable on phones without changing the four-stat structure", () => {
    const home = source("src/app/page.tsx");
    const band = between(home, "<dl", "</dl>");
    assert.equal((band.match(/<dt\b/g) ?? []).length, 4);
    assert.equal((band.match(/<dd\b/g) ?? []).length, 4);
    assert.equal((band.match(/text-\[10px\] leading-tight text-\[#2C1F1A\]\/80 sm:text-xs/g) ?? []).length, 4);
    assert.doesNotMatch(band, /text-\[9px\]|\/65/);
  });
});

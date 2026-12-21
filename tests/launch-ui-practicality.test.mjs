import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("mobile browser chrome and optimistic buttons use the warm page canvas", async () => {
  const [layout, css] = await Promise.all([
    source("src/app/layout.tsx"),
    source("src/app/globals.css"),
  ]);
  // Phones: the header and footer cream. Desktop: the page.
  assert.match(layout, /media: "\(max-width: 1023\.98px\)", color: "#EFEAE0"/);
  assert.match(layout, /media: "\(min-width: 1024px\)", color: "#F7F5F0"/);
  assert.match(layout, /statusBarStyle:\s*"black-translucent"/);
  assert.doesNotMatch(css, /\[aria-busy="true"\][\s\S]{0,200}cursor:\s*wait/);
});

test("homepage and first-open search keep discovery surfaces populated", async () => {
  const [home, search] = await Promise.all([
    source("src/app/page.tsx"),
    source("src/components/SearchBar.tsx"),
  ]);
  assert.match(home, /HOME_LISTING_ROW_SIZE\s*=\s*12/);
  assert.match(home, /otherFresh\.length\s*>=\s*HOME_LISTING_ROW_SIZE/);
  assert.match(search, /showRecommendationSkeleton/);
  assert.match(search, /Loading search suggestions/);
});

test("custom-order descriptions have matching client and server quality floors", async () => {
  const [form, route, input] = await Promise.all([
    source("src/components/CustomOrderRequestForm.tsx"),
    source("src/app/api/messages/custom-order-request/route.ts"),
    source("src/lib/customOrderRequestInput.ts"),
  ]);
  assert.match(input, /CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH\s*=\s*20/);
  assert.match(form, /hasUsefulCustomOrderDescription\(description\)/);
  assert.match(form, /appearance-none/);
  assert.match(route, /\.trim\(\)\.min\(CUSTOM_ORDER_REQUEST_DESCRIPTION_MIN_LENGTH\)/);
});

test("message threads reserve a viewport-height composer and omit timestamp seconds", async () => {
  const [page, loading, messages, rail] = await Promise.all([
    source("src/app/messages/[id]/page.tsx"),
    source("src/app/messages/[id]/loading.tsx"),
    source("src/components/ThreadMessages.tsx"),
    source("src/components/ConversationRail.tsx"),
  ]);
  assert.match(page, /100svh-var\(--site-header-offset\)/);
  assert.match(loading, /100svh-var\(--site-header-offset\)/);
  assert.match(messages, /hour: "numeric", minute: "2-digit"/);
  assert.doesNotMatch(messages, /toLocaleString\("en-US"\)/);
  assert.doesNotMatch(rail, />Open inbox</);
});

test("account and shop settings are split into stable URL-backed sections", async () => {
  const [account, seller, nav] = await Promise.all([
    source("src/app/account/settings/page.tsx"),
    source("src/app/dashboard/seller/page.tsx"),
    source("src/lib/workspaceNav.ts"),
  ]);
  for (const section of ["notifications", "security", "data"]) {
    assert.match(account, new RegExp(`section=${section}`));
  }
  for (const section of ["operations", "shipping", "notifications"]) {
    assert.match(seller, new RegExp(`section=${section}`));
  }
  assert.match(nav, /dashboard\/updates/);
  assert.match(seller, /rawSection === "updates"\) redirect\("\/dashboard\/updates"\)/);
  assert.doesNotMatch(nav, /listings\/\(new\|custom\)/);
});

test("high-friction visual controls use intentional icons and interactions", async () => {
  const [header, favorite, map, menu, analytics] = await Promise.all([
    source("src/components/Header.tsx"),
    source("src/components/FavoriteButton.tsx"),
    source("src/components/AllSellersMap.tsx"),
    source("src/components/BlockReportButton.tsx"),
    source("src/app/dashboard/analytics/page.tsx"),
  ]);
  assert.match(header, /<Commission size/);
  assert.doesNotMatch(header, /<Wrench|<Hammer/);
  assert.match(favorite, /favorite-glass/);
  assert.match(map, /cooperativeGestures:\s*embedded && window\.matchMedia\("\(pointer: coarse\)"\)\.matches/);
  assert.match(menu, /<MoreHorizontal/);
  assert.match(analytics, /event\.pointerType === "mouse"/);
});

test("location browse pages keep useful controls and a path beyond the first page", async () => {
  const [city, category, sortSelect] = await Promise.all([
    source("src/app/browse/[metroSlug]/page.tsx"),
    source("src/app/browse/[metroSlug]/[category]/page.tsx"),
    source("src/components/LocationBrowseSortSelect.tsx"),
  ]);
  for (const page of [city, category]) {
    assert.match(page, /normalizeLocationBrowseSort/);
    assert.match(page, /<LocationBrowseSortSelect/);
    assert.match(page, /listingCount > CATALOG_PAGE_SIZE/);
    assert.match(page, /<CatalogPager/);
    assert.match(page, /pointer-coarse:min-h-11/);
  }
  assert.match(city, /href=\{withSort\(`\/browse\/\$\{m\.slug\}`\)\}/);
  assert.match(category, /includeCategoryCounts:\s*true/);
  // The sort is the shared pill menu, so its chevron sits inside the pill.
  assert.match(sortSelect, /<PillSelect/);
  assert.match(sortSelect, /hrefFor=/);
});

test("account security, mobile fades, and embedded maps share the intended interaction paths", async () => {
  const [avatar, header, sidebar, tabs, fadeRow, css, map, legacyMap] = await Promise.all([
    source("src/components/UserAvatarMenu.tsx"),
    source("src/components/Header.tsx"),
    source("src/components/WorkspaceSidebar.tsx"),
    source("src/components/SectionTabs.tsx"),
    source("src/components/ScrollFadeRow.tsx"),
    source("src/app/globals.css"),
    source("src/components/MapCard.tsx"),
    source("src/app/sellers/map/page.tsx"),
  ]);
  assert.match(avatar, /\/account\/settings\?section=security/);
  assert.doesNotMatch(header, />\s*Sign-in &amp; security\s*</);
  assert.match(sidebar, /<ScrollFadeRow/);
  assert.match(tabs, /<ScrollFadeRow/);
  assert.match(sidebar, /directChildren/);
  assert.match(tabs, /directChildren/);
  assert.match(fadeRow, /scroll-fade-spacer/);
  assert.match(css, /:not\(\.scroll-fade-direct\) > \*::after/);
  assert.match(map, /cooperativeGestures:\s*window\.matchMedia\("\(pointer: coarse\)"\)\.matches/);
  assert.doesNotMatch(map, /scrollZoom\.disable\(\)/);
  assert.match(legacyMap, /permanentRedirect\("\/map"\)/);
});

test("workspace and account utilities remain practical on narrow screens", async () => {
  const [shell, sidebar, security, profile, reviews] = await Promise.all([
    source("src/components/WorkspaceShell.tsx"),
    source("src/components/WorkspaceSidebar.tsx"),
    source("src/components/SignInSecurityButton.tsx"),
    source("src/app/dashboard/profile/page.tsx"),
    source("src/app/account/reviews/page.tsx"),
  ]);
  assert.match(shell, /contents lg:block lg:min-w-0/);
  assert.match(sidebar, /sticky top-\[var\(--site-header-offset\)\]/);
  assert.match(security, /toast\("Couldn’t open sign-in & security\. Please try again\."/);
  assert.match(profile, /fixed inset-x-\[6vw\] bottom-\[calc\(0\.75rem\+env\(safe-area-inset-bottom\)\)\]/);
  assert.match(profile, /5rem\+env\(safe-area-inset-bottom\)/);
  assert.match(reviews, /flex flex-wrap items-center gap-x-2 gap-y-1/);
  assert.match(reviews, /<ImageLightbox[^\n]*itemLabel="review photo"/);
});

test("public editorial pages keep buyer-facing copy and a shared expressive header", async () => {
  const [layout, about, support, why] = await Promise.all([
    source("src/app/layout.tsx"),
    source("src/app/about/page.tsx"),
    source("src/app/support/page.tsx"),
    source("src/app/why-grainline/page.tsx"),
  ]);
  assert.doesNotMatch(layout, /fair fees/i);
  assert.doesNotMatch(why, /Built in Texas/i);
  assert.match(about, /<PublicPageHeader/);
  assert.match(support, /<PublicPageHeader/);
});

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
  assert.match(layout, /themeColor:\s*"#F7F5F0"/);
  assert.match(layout, /statusBarStyle:\s*"black-translucent"/);
  assert.doesNotMatch(css, /\[aria-busy="true"\][\s\S]{0,200}cursor:\s*wait/);
});

test("homepage and first-open search keep discovery surfaces populated", async () => {
  const [home, search] = await Promise.all([
    source("src/app/page.tsx"),
    source("src/components/SearchBar.tsx"),
  ]);
  assert.match(home, /HOME_LISTING_ROW_SIZE\s*=\s*8/);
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
  assert.match(page, /100dvh-var\(--site-header-offset\)/);
  assert.match(loading, /100dvh-var\(--site-header-offset\)/);
  assert.match(messages, /timeStyle:\s*"short"/);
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
  for (const section of ["operations", "shipping", "notifications", "updates"]) {
    assert.match(seller, new RegExp(`section=${section}`));
  }
  assert.match(nav, /dashboard\/seller\?section=updates/);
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
  assert.match(header, /<Hammer/);
  assert.doesNotMatch(header, /<Wrench/);
  assert.match(favorite, /backdrop-blur-xl/);
  assert.match(map, /matchMedia\("\(pointer: coarse\)"\)/);
  assert.match(menu, /<MoreHorizontal/);
  assert.match(analytics, /event\.pointerType === "mouse"/);
});

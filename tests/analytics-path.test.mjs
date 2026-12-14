import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as paths from "../src/lib/analyticsPath.ts";

const { analyticsPath, analyticsRoute, analyticsUrl, speedUrl } = paths;

test("payment and staff pages are never reported", () => {
  for (const path of ["/cart", "/checkout/success", "/checkout", "/admin", "/admin/cases/abc"]) {
    assert.equal(analyticsPath(path), null, path);
  }
  assert.equal(analyticsPath("/cartography"), "/cartography");
});

test("public pages keep their path; private pages lose their ids", () => {
  assert.equal(analyticsPath("/"), "/");
  assert.equal(analyticsPath("/listing/abc--walnut-box"), "/listing/abc--walnut-box");
  assert.equal(analyticsPath("/messages/conversation_1"), "/messages");
  assert.equal(analyticsPath("/dashboard/orders/order_1"), "/dashboard/orders");
  assert.equal(analyticsPath("/account/orders"), "/account/orders");
});

test("routes group listings, shops and posts without using the query string", () => {
  assert.equal(analyticsRoute("/listing/abc--walnut-box"), "/listing/[id]");
  assert.equal(analyticsRoute("/seller/abc--oak/shop"), "/seller/[id]/shop");
  assert.equal(analyticsRoute("/blog/first-post"), "/blog/[id]");
  for (const path of ["/", "/browse", "/account/orders", "/messages", "/help/trust-and-safety"]) {
    assert.equal(analyticsRoute(path), path);
  }
});

test("query strings and hashes are removed", () => {
  assert.equal(
    analyticsUrl("https://thegrainline.com/browse?q=my+name#top"),
    "https://thegrainline.com/browse",
  );
  assert.equal(analyticsUrl("https://thegrainline.com/checkout/success?session_id=cs_1"), null);
  assert.equal(analyticsUrl("not a url"), null);
});

test("speed is measured on public and list pages, never on one person's record", () => {
  const site = "https://thegrainline.com";
  assert.equal(speedUrl(`${site}/listing/abc--walnut-box?ref=mail#reviews`), `${site}/listing/abc--walnut-box`);
  assert.equal(speedUrl(`${site}/`), `${site}/`);
  assert.equal(speedUrl(`${site}/messages`), `${site}/messages`);
  assert.equal(speedUrl(`${site}/dashboard/sales?tab=done`), `${site}/dashboard/sales`);
  for (const path of [
    "/messages/conversation_1", "/dashboard/orders/order_1", "/dashboard/listings/listing_1/edit",
    "/cart", "/checkout/success?session_id=cs_1", "/admin/cases/case_1",
  ]) {
    assert.equal(speedUrl(site + path), null, path);
  }
  assert.equal(speedUrl("not a url"), null);
});

test("the wrapper names the page, and loads neither script on payment or staff pages", () => {
  let pathname = "/";
  const { default: SiteAnalytics } = loadWithStubs(new URL("../src/components/SiteAnalytics.tsx", import.meta.url), {
    "@vercel/analytics/next": { Analytics: "views" },
    "@vercel/speed-insights/next": { SpeedInsights: "speed" },
    "next/navigation": { usePathname: () => pathname },
    "@/lib/analyticsPath": paths,
  });
  const at = (path) => {
    pathname = path;
    const parts = SiteAnalytics().props.children.filter(Boolean);
    return Object.fromEntries(parts.map((part) => [part.type, part.props]));
  };
  const listing = at("/listing/abc--walnut-box");
  assert.equal(listing.views.path, "/listing/abc--walnut-box");
  assert.equal(listing.speed.route, "/listing/[id]");
  assert.deepEqual(
    listing.speed.beforeSend({ type: "vital", url: "https://thegrainline.com/browse?q=my+name", route: "/browse" }),
    { type: "vital", url: "https://thegrainline.com/browse", route: "/browse" },
  );
  assert.equal(listing.speed.beforeSend({ type: "vital", url: "https://thegrainline.com/cart" }), null);
  for (const path of ["/cart", "/checkout/success", "/admin/users"]) {
    const { views, speed } = at(path);
    assert.equal(views, undefined, path);
    // Still mounted, so its route keeps following the visitor afterwards; a
    // null route is how the package is told not to load its script.
    assert.equal(speed.route, null, path);
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { analyticsPath, analyticsRoute, analyticsUrl } from "../src/lib/analyticsPath.ts";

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

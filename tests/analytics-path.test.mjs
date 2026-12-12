import assert from "node:assert/strict";
import test from "node:test";
import { analyticsPath, analyticsUrl } from "../src/lib/analyticsPath.ts";

const origin = "https://thegrainline.com";
test("only explicitly reviewed public pages are countable", () => {
  for (const path of ["/", "/browse", "/blog", "/about", "/why-grainline", "/why-sell-on-grainline", "/seller-handbook", "/become-a-maker"]) {
    assert.equal(analyticsPath(path), path);
    assert.equal(analyticsUrl(origin + path), origin + path);
  }
});

for (const [area, paths] of Object.entries({
  payment: ["/cart", "/checkout/success", "/checkout", "/listing/abc--walnut-box"],
  staff: ["/admin", "/admin/cases/abc"],
  authentication: ["/sign-in/verify", "/sign-up", "/unsubscribe", "/accept-terms"],
  personal: ["/messages/conversation_1", "/dashboard/orders/order_1", "/account/orders", "/support", "/legal/data-request"],
  unknown: ["/cartography", "/browse/unknown", "/blog/story", "/%62rowse", "/not-a-route", "/privacy", "/browse/", "browse"],
})) {
  test("exclude the whole page for " + area, () => {
    for (const path of paths) {
      assert.equal(analyticsPath(path), null, path);
      assert.equal(analyticsUrl(origin + path), null, path);
    }
  });
}

test("reject query, fragment, foreign origin and noncanonical inputs rather than cleaning them after capture", () => {
  for (const url of [
    origin + "/browse?q=my+name#top", origin + "/browse?email=browse", origin + "/#token",
    origin + "/?", origin + "/#", origin + "/checkout/success?session_id=cs_1",
    "https://preview.example/browse", "https://user@thegrainline.com/", "http://thegrainline.com/",
    origin + "/private/../browse", "not a url", "//thegrainline.com/",
  ]) assert.equal(analyticsUrl(url), null, url);
});

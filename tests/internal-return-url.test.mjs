import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { publicTagPath } from "../src/lib/publicPaths.ts";
import { normalizeTag } from "../src/lib/tags.ts";

const {
  acceptTermsPathForRedirect,
  safeInternalPath,
  safeInternalReturnUrl,
  signInPathForRedirect,
  signUpPathForRedirect,
} = await import("../src/lib/internalReturnUrl.ts");

describe("safe internal return URLs", () => {
  const appUrl = "https://thegrainline.com";

  it("accepts same-origin relative paths and normalizes them to absolute URLs", () => {
    assert.equal(
      safeInternalReturnUrl("/dashboard/onboarding?step=3#stripe", appUrl),
      "https://thegrainline.com/dashboard/onboarding?step=3#stripe",
    );
  });

  it("rejects protocol-relative and backslash-prefixed redirects", () => {
    assert.equal(safeInternalReturnUrl("//evil.example/path", appUrl), null);
    assert.equal(safeInternalReturnUrl("/\\evil.example/path", appUrl), null);
    assert.equal(safeInternalReturnUrl("/%2Fevil.example/path", appUrl), null);
    assert.equal(safeInternalReturnUrl("/%2f%2fevil.example/path", appUrl), null);
    assert.equal(safeInternalReturnUrl("/%5Cevil.example/path", appUrl), null);
    assert.equal(safeInternalReturnUrl("/%255Cevil.example/path", appUrl), null);
    assert.equal(safeInternalReturnUrl("/%0d%0a/dashboard", appUrl), null);
    assert.equal(safeInternalReturnUrl("/.//evil.example/path", appUrl), null);
    assert.equal(safeInternalReturnUrl("/a/..//evil.example/path", appUrl), null);
    assert.equal(safeInternalReturnUrl("/%2e//evil.example/path", appUrl), null);
    assert.equal(safeInternalReturnUrl("/./\\evil.example/path", appUrl), null);
  });

  it("rejects absolute URLs and non-path values", () => {
    assert.equal(safeInternalReturnUrl("https://evil.example/path", appUrl), null);
    assert.equal(safeInternalReturnUrl("dashboard/onboarding", appUrl), null);
    assert.equal(safeInternalReturnUrl("", appUrl), null);
  });

  it("rejects malformed app origins instead of failing open", () => {
    assert.equal(safeInternalReturnUrl("/dashboard", "not a url"), null);
  });
});

describe("safe internal auth redirect paths", () => {
  it("keeps international tag pages across sign-in and terms without splitting encoded characters", () => {
    for (const label of ["oak", "手作り家具屋", "手作り木製家具", "طاولة خشبية", "木".repeat(24)]) {
      const path = publicTagPath(normalizeTag(label)) + "?page=2";
      assert.equal(safeInternalPath(path), path);
      const origin = "https://thegrainline.com";
      assert.equal(safeInternalReturnUrl(path, origin), origin + path);
      for (const build of [signInPathForRedirect, signUpPathForRedirect, acceptTermsPathForRedirect]) {
        assert.equal(new URL(build(path), origin).searchParams.get("redirect_url"), path);
      }
    }
  });

  it("keeps internal paths as relative Clerk redirect targets", () => {
    assert.equal(
      safeInternalPath("/listing/abc?buy_now=1&variant_options=opt_1,opt_2#purchase"),
      "/listing/abc?buy_now=1&variant_options=opt_1,opt_2#purchase",
    );
  });

  it("uses the first query value and rejects external redirects", () => {
    assert.equal(safeInternalPath(["/cart", "/dashboard"]), "/cart");
    assert.equal(safeInternalPath("https://evil.example/cart", "/fallback"), "/fallback");
    assert.equal(safeInternalPath("//evil.example/cart", "/fallback"), "/fallback");
    assert.equal(safeInternalPath("/%2Fevil.example/cart", "/fallback"), "/fallback");
    assert.equal(safeInternalPath("/%5Cevil.example/cart", "/fallback"), "/fallback");
    assert.equal(safeInternalPath("/%0a/cart", "/fallback"), "/fallback");
    assert.equal(safeInternalPath("/.//evil.example/cart", "/fallback"), "/fallback");
    assert.equal(safeInternalPath("/a/..//evil.example/cart", "/fallback"), "/fallback");
    assert.equal(safeInternalPath("/%2e//evil.example/cart", "/fallback"), "/fallback");
    assert.equal(safeInternalPath("/./\\evil.example/cart", "/fallback"), "/fallback");
    assert.equal(safeInternalPath("cart", "/fallback"), "/fallback");
  });

  it("allows encoded slashes in query values without treating them as path prefixes", () => {
    assert.equal(
      safeInternalPath("/browse?q=walnut%2Fmaple#results", "/fallback"),
      "/browse?q=walnut%2Fmaple#results",
    );
  });

  it("builds sign-in and sign-up paths with sanitized redirect_url values", () => {
    assert.equal(
      signInPathForRedirect("/cart?step=payment"),
      "/sign-in?redirect_url=%2Fcart%3Fstep%3Dpayment",
    );
    assert.equal(
      signUpPathForRedirect("https://evil.example/cart", "/cart"),
      "/sign-up?redirect_url=%2Fcart",
    );
  });

  it("builds accept-terms paths without double-wrapping existing accept routes", () => {
    assert.equal(
      acceptTermsPathForRedirect("/dashboard?setup=required"),
      "/accept-terms?redirect_url=%2Fdashboard%3Fsetup%3Drequired",
    );
    assert.equal(
      acceptTermsPathForRedirect("/accept-terms?redirect_url=%2Fdashboard"),
      "/accept-terms?redirect_url=%2Fdashboard",
    );
    assert.equal(
      acceptTermsPathForRedirect("https://evil.example/dashboard", "/account"),
      "/accept-terms?redirect_url=%2Faccount",
    );
  });
});

it("auth and terms links retain search intent without carrying device location", () => {
  for (const build of [signInPathForRedirect, signUpPathForRedirect, acceptTermsPathForRedirect]) {
    for (const [from, expected] of [
      ["/browse?q=oak&lat=30&lng=-96&radius=10&tag=chair&lat=31&tag=bench", "/browse?q=oak&tag=chair&tag=bench"],
      ["/map?near=29.344,-96.777&zoom=8", "/map?zoom=8"],
      ["/accept-terms?redirect_url=%2Fmap%3Fnear%3D30%2C-90", "/map"],
    ]) {
      const landing = new URL(build(from), "https://thegrainline.com");
      const path = landing.searchParams.get("redirect_url");
      const parsed = new URL(path, landing);
      assert.equal(parsed.pathname === "/accept-terms" ? parsed.searchParams.get("redirect_url") : path, expected);
    }
  }
});

describe("checkout authentication returns", () => {
  const target = path => new URL(path, "https://thegrainline.com").searchParams.get("redirect_url");
  const receipt = "/checkout/success?session_id=cs_primary&session_ids=cs_a%2Ccs_b&partial=1";

  it("carries only the receipt handles across every auth hop, including repeated fields", () => {
    const raw = "/checkout/success/?session_id=cs_primary&session_id=cs_other" +
      "&session_ids=cs_a,cs_primary&session_ids=cs_b,cs_a,cs_x_secret_value" +
      "&payment_intent_client_secret=private&redirect_url=/cart&near=home#private";
    for (const build of [signInPathForRedirect, signUpPathForRedirect, acceptTermsPathForRedirect]) {
      assert.equal(target(build(raw)), receipt);
      assert.equal(target(build(receipt)), receipt);
    }
    const terms = "/accept-terms?redirect_url=" + encodeURIComponent(raw);
    assert.equal(target(target(signInPathForRedirect(terms))), receipt);
  });

  it("never promotes a secondary session when the primary is absent or unreadable", () => {
    for (const query of ["", "session_id=", "session_id=cs_bad_secret_value", "session_id=bad&session_id=cs_valid"]) {
      assert.equal(target(signInPathForRedirect("/checkout/success?" + query + "&session_ids=cs_other")), "/account/orders");
    }
  });

  it("bounds large receipts before the first redirect, retaining the primary and partial hint", () => {
    const group = Array.from({ length: 25 }, (_, i) => "cs_" + i);
    const raw = "/checkout/success?session_id=cs_last&session_ids=" + group.join(",");
    const params = new URL(target(signInPathForRedirect(raw)), "https://thegrainline.com").searchParams;
    assert.equal(params.get("session_id"), "cs_last");
    assert.deepEqual(params.get("session_ids").split(","), group.slice(0, 19));
    assert.equal(params.get("partial"), "1");
  });

  it("keeps purchase intent and filters without forwarding stale payment fields on unrelated paths", () => {
    const path = "/listing/oak?buy_now=1&variant=42";
    const query = "&session_id=cs_one&session_ids=cs_2&client_secret=a&payment_intent_client_secret=b&setup_intent_client_secret=c";
    assert.equal(target(signInPathForRedirect(path + query + "#purchase")), path + "#purchase");
    assert.equal(target(signInPathForRedirect("/cart?step=payment")), "/cart?step=payment");
  });
});

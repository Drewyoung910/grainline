import assert from "node:assert/strict";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as returns from "../src/lib/internalReturnUrl.ts";
import * as terms from "../src/lib/termsAcceptance.ts";
import * as requestId from "../src/lib/requestId.ts";
import * as searchQuery from "../src/lib/searchQueryState.ts";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { createRouteMatcher } = require("@clerk/nextjs/server");

function source(path) {
  return readFileSync(path, "utf8");
}

function publicBlock() {
  const middleware = source("src/middleware.ts");
  const match = middleware.match(/const isPublic = createRouteMatcher\(\[([\s\S]*?)\]\);/);
  assert.ok(match, "middleware should define isPublic matcher");
  return match[1];
}

function publicRoutePatterns() {
  return [...publicBlock().matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
}

function termsAllowedBlock() {
  const middleware = source("src/middleware.ts");
  const match = middleware.match(/const isTermsAcceptanceAllowed = createRouteMatcher\(\[([\s\S]*?)\]\);/);
  assert.ok(match, "middleware should define isTermsAcceptanceAllowed matcher");
  return match[1];
}

describe("terms acceptance enforcement", () => {
  it("keeps missing-terms users out of public and private app routes", () => {
    const middleware = source("src/middleware.ts");
    const allowed = termsAllowedBlock();

    assert.match(middleware, /if \(userId && !isTermsAcceptanceAllowed\(req\) && shouldRequireTermsAcceptance\(account\)\) \{/);
    assert.match(middleware, /return termsRequiredFor\(req, requestId\);/);

    for (const route of ['"/"', '"/browse(.*)"', '"/dashboard(.*)"', '"/account(.*)"', '"/messages(.*)"']) {
      assert.equal(allowed.includes(route), false, `${route} must not bypass durable terms acceptance`);
    }
  });

  it("routes auth completion through the durable full-page accept-terms gate", () => {
    const signIn = source("src/app/sign-in/[[...sign-in]]/page.tsx");
    const signUp = source("src/app/sign-up/[[...sign-up]]/page.tsx");

    assert.match(signIn, /const postAuthUrl = acceptTermsPathForRedirect\(redirectUrl\)/);
    assert.match(signIn, /forceRedirectUrl=\{postAuthUrl\}/);
    assert.match(signIn, /fallbackRedirectUrl=\{postAuthUrl\}/);

    assert.match(signUp, /const postAuthUrl = acceptTermsPathForRedirect\(redirectUrl\)/);
    assert.match(signUp, /forceRedirectUrl=\{postAuthUrl\}/);
    assert.match(signUp, /fallbackRedirectUrl=\{postAuthUrl\}/);
    assert.doesNotMatch(signUp, /unsafeMetadata/);
    assert.doesNotMatch(signUp, /termsAcceptedAt/);
  });

  it("keeps signed-out launch routes explicit instead of Clerk 404 rewrites", () => {
    const middleware = source("src/middleware.ts");
    const publicRoutes = publicBlock();
    const allowed = termsAllowedBlock();

    assert.match(middleware, /signInPathForRedirect/);
    assert.match(middleware, /function signInRequiredFor/);
    assert.match(middleware, /privateApiJson\(\{ error: "Unauthorized" \}, \{ status: HTTP_STATUS\.UNAUTHORIZED \}, requestId\)/);
    assert.match(middleware, /import \{ privateResponse \} from "@\/lib\/privateResponse"/);
    assert.match(middleware, /if \(!userId && !isPublic\(req\)\) \{/);
    assert.doesNotMatch(middleware, /auth\.protect\(/);

    assert.match(publicRoutes, /"\/cart\(\.\*\)"/);
    assert.match(publicRoutes, /"\/accept-terms\(\.\*\)"/);
    assert.equal(allowed.includes('"/cart(.*)"'), false, "signed-in users missing terms must not use cart");

    const isPublicPath = createRouteMatcher(publicRoutePatterns());
    assert.equal(
      isPublicPath({ nextUrl: { pathname: "/api/seller/seller_123/map-card" } }),
      true,
      "signed-out map visitors must be able to load the bounded public maker card",
    );
    assert.equal(
      isPublicPath({ nextUrl: { pathname: "/api/seller/seller_123/private" } }),
      false,
      "the narrow map-card exception must not expose other seller API routes",
    );
    assert.equal(
      isPublicPath({ nextUrl: { pathname: "/opengraph-image" } }),
      true,
      "social crawlers must be able to fetch the generated root preview image",
    );
  });

  it("keeps accept-terms as a non-dismissible full page, not an overlay modal", () => {
    const page = source("src/app/accept-terms/page.tsx");
    const form = source("src/app/accept-terms/AcceptTermsForm.tsx");

    assert.match(page, /<main className="min-h-\[100svh\]/);
    assert.match(form, /window\.location\.assign\(safeInternalPath\(redirectUrl, "\/account"\)\)/);
    assert.doesNotMatch(page + form, /onClose|setOpen|Dialog|Modal|dismiss/i);
  });

  it("leaves a retained user audit trail when durable terms are accepted", () => {
    const route = source("src/app/api/account/accept-terms/route.ts");

    assert.match(route, /import \{ logUserAuditActionOrThrow \} from "@\/lib\/audit"/);
    assert.match(route, /const user = await withDbUserContext\(me\.id, async \(tx\) => \{/);
    assert.match(route, /await acceptUserOwnerLegalTerms\(tx, \{/);
    assert.match(route, /await logUserAuditActionOrThrow\(\{/);
    assert.match(route, /client: tx/);
    assert.match(route, /action: "TERMS_ACCEPTED"/);
    assert.match(route, /targetType: "USER"/);
    assert.match(route, /termsVersion: updated\.termsVersion/);
    assert.match(route, /termsAcceptedAt: updated\.termsAcceptedAt\.toISOString\(\)/);
    assert.match(route, /ageAttestedAt: updated\.ageAttestedAt\.toISOString\(\)/);
    assert.match(route, /route: "\/api\/account\/accept-terms"/);
  });

  it("keeps client-writable Clerk metadata out of durable legal acceptance state", () => {
    const webhook = source("src/app/api/clerk/webhook/route.ts");
    const ensureUser = source("src/lib/ensureUser.ts");
    const acceptance = source("src/app/api/account/accept-terms/route.ts");

    assert.doesNotMatch(webhook, /unsafe_metadata|legal_accepted_at/);
    assert.doesNotMatch(webhook, /clerk_webhook_terms_account_state_cache_invalidate/);
    assert.doesNotMatch(ensureUser, /unsafeMetadata|dateFromMetadata/);
    assert.doesNotMatch(
      ensureUser,
      /termsAcceptedAt\?:|termsVersion\?:|ageAttestedAt\?:/,
      "generic identity synchronization must not accept legal-state write authority",
    );
    assert.match(acceptance, /termsVersion: CURRENT_TERMS_VERSION/);
    assert.match(acceptance, /action: "TERMS_ACCEPTED"/);
    assert.ok(
      acceptance.indexOf("acceptUserOwnerLegalTerms(tx") < acceptance.indexOf("await logUserAuditActionOrThrow"),
      "the trusted audit row must be written after the legal state in the same transaction",
    );
  });
});

describe("payment returns through the account gates", () => {
  const origin = "https://thegrainline.com";
  const receipt = "/checkout/success?session_id=cs_first&session_ids=cs_second&partial=1";
  const original = "/checkout/success?session_id=cs_first&session_ids=cs_second,cs_x_secret_token&payment_intent_client_secret=remove";
  const target = path => new URL(path, origin).searchParams.get("redirect_url");
  const redirect = path => { throw new Error(path); };
  const modules = {
    "@/lib/internalReturnUrl": returns,
    "@/lib/termsAcceptance": terms,
    "next/navigation": { redirect },
  };

  it("preserves a partial receipt through middleware, Clerk sign-in and sign-up", async () => {
    const middleware = loadWithStubs("src/middleware.ts", {
      ...modules,
      "@clerk/nextjs/server": { clerkMiddleware: handler => handler, createRouteMatcher },
      "next/server": require("next/server"),
      "@/lib/accountStateCache": { getCachedAccountStateForMiddleware: async () => ({}) },
      "@/lib/requestId": requestId,
      "@/lib/searchQueryState": searchQuery,
    }).default;
    const { NextRequest } = require("next/server");
    const enter = async userId => {
      const result = await middleware(async () => ({ userId }), new NextRequest(origin + original));
      return new URL(result.headers.get("location"));
    };
    const signedOut = await enter(null);
    assert.equal(signedOut.pathname, "/sign-in");
    assert.equal(target(signedOut), receipt);
    const needsTerms = await enter("buyer");
    assert.equal(needsTerms.pathname, "/accept-terms");
    assert.equal(target(needsTerms), receipt);
    for (const name of ["sign-in", "sign-up"]) {
      const page = loadWithStubs("src/app/" + name + "/[[..." + name + "]]/page.tsx", modules).default;
      const tree = await page({ searchParams: Promise.resolve({ redirect_url: original }) });
      const widget = tree.props.children.props;
      assert.equal(target(widget.forceRedirectUrl), receipt);
      assert.equal(widget.fallbackRedirectUrl, widget.forceRedirectUrl);
      if (name === "sign-in") assert.equal(target(widget.signUpUrl), receipt);
      else assert.equal(target(target(widget.signInUrl)), receipt);
    }
  });

  it("filters direct terms links before the form, accepted redirect or session renewal", async () => {
    let userId = "buyer", account = {};
    const page = loadWithStubs("src/app/accept-terms/page.tsx", {
      ...modules,
      "@clerk/nextjs/server": { auth: async () => ({ userId }) },
      "@/lib/userIdentityAccess": { userClerkGate: async () => account },
      "./AcceptTermsForm": { default: "terms-form" },
    }).default;
    const open = () => page({ searchParams: Promise.resolve({ redirect_url: original }) });
    const tree = await open();
    const form = tree.props.children.props.children.find(child => child.type === "terms-form");
    assert.equal(form.props.redirectUrl, receipt);
    assert.equal(form.props.expectedUserId, userId);
    assert.equal(form.key, userId);
    account = { termsAcceptedAt: new Date(), ageAttestedAt: new Date(), termsVersion: terms.CURRENT_TERMS_VERSION };
    await assert.rejects(open(), { message: receipt });
    userId = null;
    await assert.rejects(open(), error => target(target(error.message)) === receipt);
  });

  function acceptanceRoute(actor, events, resolved = actor) {
    const tx = {};
    return loadWithStubs("src/app/api/account/accept-terms/route.ts", {
      ...modules,
      zod: require("zod"),
      "@clerk/nextjs/server": { auth: async () => ({ userId: actor }) },
      "@/lib/httpStatus": require("../src/lib/httpStatus.ts"),
      "@/lib/privateResponse": { privateJson: Response.json.bind(Response) },
      "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
      "@/lib/requestBody": { readOptionalBoundedJson: req => req.json() },
      "@/lib/ensureUser": { ensureUser: async () => {
        events.push("resolve");
        return { id: "internal", clerkId: resolved };
      } },
      "@/lib/dbUserContext": { withDbUserContext: (id, run) => {
        events.push(["context", id]);
        return run(tx);
      } },
      "@/lib/userOwnerPrivateAccess": { acceptUserOwnerLegalTerms: async (client, input) => {
        assert.equal(client, tx);
        events.push(["accept", input.userId, input.termsVersion]);
        return { ...input, termsAcceptedAt: new Date(), ageAttestedAt: new Date() };
      } },
      "@/lib/audit": { logUserAuditActionOrThrow: async audit => {
        assert.equal(audit.client, tx);
        events.push([audit.action, audit.actorId, audit.targetId]);
      } },
      "@/lib/accountStateCache": { invalidateAccountStateCache: async id => events.push(["invalidate", id]) },
    }).POST;
  }

  it("rejects stale forms before writing acceptance for another account", async () => {
    const events = [];
    const submit = (expectedUserId, resolved) => acceptanceRoute("buyer", events, resolved)(new Request(origin, {
      method: "POST",
      body: JSON.stringify({ termsAccepted: true, ageAttested: true, termsVersion: terms.CURRENT_TERMS_VERSION, expectedUserId }),
    }));
    assert.equal((await submit("other")).status, 409);
    assert.equal((await submit(undefined)).status, 409);
    assert.deepEqual(events, []);
    assert.equal((await submit("buyer", "other")).status, 409);
    assert.deepEqual(events, ["resolve"]);
  });

  function checkedForm(t, respond) {
    const assigned = [], slots = [], calls = [];
    const previous = globalThis.window;
    const currentTarget = { isConnected: true };
    globalThis.window = { location: {
      pathname: "/accept-terms", search: "?redirect_url=" + encodeURIComponent(receipt),
      assign: url => assigned.push(url),
    } };
    t.after(() => {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    });
    t.mock.method(globalThis, "fetch", async (path, options) => {
      calls.push(path);
      return respond(new Request(new URL(path, origin), options));
    });
    let cursor;
    const Form = loadWithStubs("src/app/accept-terms/AcceptTermsForm.tsx", {
      ...modules, "next/link": { default: "a" },
      "@/lib/httpStatus": require("../src/lib/httpStatus.ts"),
      react: {
        useState(initial) {
          const i = cursor++;
          if (!(i in slots)) slots[i] = initial;
          return [slots[i], value => { slots[i] = value; }];
        },
        useRef(initial) { return slots[cursor++] ??= { current: initial }; },
      },
    }).default;
    function flatten(node) {
      if (Array.isArray(node)) return node.flatMap(flatten);
      return node?.props ? [node, ...flatten(node.props.children)] : [];
    }
    const render = (redirectUrl = receipt) => {
      cursor = 0;
      return flatten(Form({ redirectUrl, expectedUserId: "buyer" }));
    };
    for (const field of render().filter(n => n.type === "input")) field.props.onChange({ target: { checked: true } });
    const form = render()[0];
    return { submit: () => form.props.onSubmit({ preventDefault() {}, currentTarget }), render, assigned, calls, currentTarget };
  }

  for (const next of ["support", "remount", "another destination"]) {
    it("a late confirmation cannot reopen the old receipt after " + next, async t => {
      const events = [];
      const accept = acceptanceRoute("buyer", events);
      const committed = Promise.withResolvers();
      const receiptReady = Promise.withResolvers();
      const { submit, assigned, calls, render, currentTarget } = checkedForm(t, async request => {
        const response = await accept(request);
        committed.resolve();
        await receiptReady.promise;
        return response;
      });
      const pending = submit();
      await committed.promise;
      if (next === "support") Object.assign(window.location, { pathname: "/support", search: "" });
      if (next === "remount") currentTarget.isConnected = false;
      if (next === "another destination") {
        window.location.search = "?redirect_url=%2Fmessages";
        render("/messages");
      }
      receiptReady.resolve();
      await pending;
      await submit();
      assert.deepEqual(assigned, []);
      assert.deepEqual(calls, ["/api/account/accept-terms"]);
      assert.equal(events.filter(e => e[0] === "accept").length, 1);
      if (next === "another destination") {
        const nodes = render("/messages");
        assert.equal(nodes.some(node => node.type === "form"), false);
        assert.equal(nodes.find(node => node.props.href).props.href, returns.acceptTermsPathForRedirect("/messages"));
      }
    });
  }

  it("runs one real form POST and returns to the partial receipt only after confirmation", async t => {
    const events = [];
    const { submit, assigned, calls } = checkedForm(t, acceptanceRoute("buyer", events));
    await Promise.all([submit(), submit()]);
    await submit();
    assert.deepEqual(calls, ["/api/account/accept-terms"]);
    assert.deepEqual(events, ["resolve", ["context", "internal"], ["accept", "internal", terms.CURRENT_TERMS_VERSION],
      ["TERMS_ACCEPTED", "internal", "internal"], ["invalidate", "buyer"]]);
    assert.deepEqual(assigned, [receipt]);
  });

  it("allows a deliberate retry after a refused request", async t => {
    let attempts = 0;
    const post = acceptanceRoute("buyer", []);
    const { submit, assigned, render } = checkedForm(t, request => ++attempts === 1
      ? Response.json({ error: "Try later" }, { status: 429 }) : post(request));
    await submit();
    assert.deepEqual(assigned, []);
    assert.equal(render().find(n => n.props.role === "alert").props.children, "Try later");
    await submit();
    assert.deepEqual(assigned, [receipt]);
  });

  for (const [name, respond] of [
    ["expired", acceptanceRoute(null, [])],
    ["changed", acceptanceRoute("other", [])],
    ["outdated tab", () => Response.json({ code: "TERMS_ACCEPTANCE_REQUIRED" }, { status: 400 })],
    ["server failure", () => Response.json({}, { status: 503 })],
    ["invalid dates", () => Response.json({ ok: true, termsVersion: terms.CURRENT_TERMS_VERSION, termsAcceptedAt: "wrong", ageAttestedAt: "wrong" })],
    ["HTML", () => new Response("<html>Sign in</html>")],
    ["missing dates", () => Response.json({ ok: true, termsVersion: terms.CURRENT_TERMS_VERSION })],
    ["old version", () => Response.json({ ok: true, termsVersion: "old", termsAcceptedAt: new Date(), ageAttestedAt: new Date() })],
    ["lost response", () => { throw new TypeError("network"); }],
  ]) {
    it("offers a fresh review without resubmission for " + name, async t => {
      const { submit, assigned, render, calls } = checkedForm(t, respond);
      await submit();
      const nodes = render();
      assert.deepEqual(assigned, []);
      assert.equal(nodes.some(n => n.type === "input"), false);
      const href = nodes.find(n => n.props.href).props.href;
      const review = returns.acceptTermsPathForRedirect(receipt);
      assert.equal(href, name === "expired" ? returns.signInPathForRedirect(review) : review);
      assert.equal(calls.length, 1);
    });
  }

  it("uses the same return if the session expires between middleware and a server page", async () => {
    const { ensureUserForPage } = loadWithStubs("src/lib/pageAuth.ts", {
      ...modules,
      "@/lib/ensureUser": { ensureUser: async () => null, accountAccessPageRedirectPath: () => null },
    });
    await assert.rejects(ensureUserForPage(original), { message: returns.signInPathForRedirect(receipt) });
  });
});

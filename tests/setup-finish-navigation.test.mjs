import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const navigation = createRequire(import.meta.url)("next/navigation");
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return node?.props ? [node, ...nodes(node.props.children)] : [];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join("");
  return node?.props ? text(node.props.children) : typeof node === "string" ? node : "";
}

// The installed router marks the redirect handled before rejecting the action
// promise. Hold the wizard mounted to inspect its state while navigation waits.
function setup({ completed = true, transport = false } = {}) {
  let writes = 0, signal, attempts = 0;
  const { completeOnboarding } = loadWithStubs("src/app/dashboard/onboarding/actions.ts", {
    "next/navigation": navigation,
    "@clerk/nextjs/server": { auth: () => ({ userId: "session" }) },
    "@/lib/userIdentityAccess": { userAccountByClerkId: () => ({ id: "owner" }) },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/sellerDeliveryReadiness": { sellerDeliveryReady: () => true },
    "@/lib/dbUserContext": { withDbUserContext: (id, run) => run({ id }) },
    "@/lib/sellerOwnerPrivateAccess": {
      sellerOwnerOnboardingMutationState: () => ({
        userId: "owner", id: "shop", onboardingStep: 5, chargesEnabled: true, _count: { listings: 1 },
      }),
      sellerOwnerShopSettingsState: () => ({ allowLocalPickup: true }),
      completeSellerOwnerOnboarding: async () => { if (completed) writes++; return completed; },
    },
  });
  let run, state, pending = false;
  const controls = loadWithStubs("src/components/ActionForm.tsx", {
    "next/navigation": navigation,
    react: { ...React, useActionState(action, initial) {
      run = action;
      return [state ?? initial, () => {}, pending];
    } },
    "react-dom": { useFormStatus: () => ({ pending: false }) },
    "@/hooks/useUnsavedChangesGuard": { useUnsavedChangesGuard: () => ({ armHistoryGuard() {} }) },
  });
  const slots = [];
  let cursor;
  const Wizard = loadWithStubs("src/app/dashboard/onboarding/OnboardingWizard.tsx", {
    react: {
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useEffect() {},
      useRef: current => ({ current }),
      useState(initial) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
      },
    },
    "next/navigation": { ...navigation, useRouter: () => ({}) },
    "@/components/ActionForm": controls,
    "next/link": { default: "a" },
    "./actions": {
      async completeOnboarding(shop) {
        attempts++;
        if (transport) throw new TypeError("No response");
        try { return await completeOnboarding(shop); }
        catch (error) {
          assert.match(error.digest, /^NEXT_REDIRECT;\w+;\/dashboard;307;$/);
          signal = Object.assign(error, { handled: true });
          throw signal;
        }
      },
    },
  }).default;
  function view({ ready = true, step = 5 } = {}) {
    cursor = 0;
    const tree = Wizard({
      sellerId: "shop", initialStep: step, hasStripeAccount: true, chargesEnabled: true,
      deliveryReady: ready, listingCount: 1, latestListing: { id: "work", title: "Work", status: "DRAFT" },
    });
    const html = renderToStaticMarkup(tree);
    return { html, button: nodes(tree).find(node => node.type === "button" && /Finish setup/.test(text(node))) };
  }
  return {
    view, writes: () => writes, attempts: () => attempts, signal: () => signal,
    async finish() {
      const { button } = view();
      if (button) return button.props.onClick();
      pending = true;
      try { state = await run(state, new FormData()); } finally { pending = false; }
    },
  };
}

test("a committed finish passes the actual redirect to React without a false save error", async () => {
  const f = setup();
  await assert.rejects(f.finish(), error => error === f.signal() && error.handled === true);
  assert.doesNotMatch(f.view().html, /role="alert"|confirm setup/);
  assert.equal(f.writes(), 1);
  assert.equal(f.attempts(), 1);
});

for (const [options, message] of [
  [{ completed: false }, /Refresh and check your payment connection/],
  [{ transport: true }, /confirm setup/],
]) {
  test("an unconfirmed finish remains recoverable " + message, async () => {
    const f = setup(options);
    await f.finish();
    const { html } = f.view();
    assert.match(html, /role="alert"/);
    assert.match(html, message);
    assert.doesNotMatch(html, /<button[^>]*disabled[^>]*>Finish setup/);
    assert.equal(f.writes(), 0);
    assert.equal(f.attempts(), 1);
  });
}

test("the summary renders one form, blocks missing requirements and locks a pending finish", async () => {
  const f = setup({ completed: false });
  const { html } = f.view({ ready: false });
  assert.equal((html.match(/<form\b/g) ?? []).length, 1);
  assert.match(html, /<button[^>]*disabled[^>]*>Finish setup/);
  const submitted = f.finish();
  assert.match(f.view().html, /<button[^>]*disabled[^>]*>Loading…/);
  await submitted;
  assert.equal(f.attempts(), 1);
});

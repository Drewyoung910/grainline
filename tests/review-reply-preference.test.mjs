import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as keys from "../src/lib/notificationPreferenceKeys.ts";
import { isInAppNotificationEnabled } from "../src/lib/notificationDeliveryPreferences.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("Account shows one review reply switch matching the in-app delivery preference", async () => {
  const toggle = loadWithStubs("src/components/NotificationToggle.tsx", {
    "@/lib/notificationPreferenceKeys": keys,
    "@/components/Toast": { useToast: () => ({}) },
  });
  for (const [prefs, enabled] of [[{}, true], [{ REVIEW_REPLY: false }, false], [{ REVIEW_REPLY: true }, true]]) {
    const Page = loadWithStubs("src/app/account/settings/page.tsx", {
      "@/lib/pageAuth": { ensureUserForPage: () => ({ id: "buyer", clerkId: "viewer", notificationPreferences: prefs }) },
      "@/lib/sellerProfileOwnerAccess": { sellerOwnerAccountSummary: () => null },
      "@/lib/emailSuppression": { isEmailDeliverySuppressed: async () => false },
      "@/lib/notificationPreferenceKeys": keys,
      "@/components/NotificationToggle": toggle,
    }).default;
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ section: "notifications" }) }));
    const buttons = html.match(/<button[^>]*aria-label="Replies to your reviews"[^>]*>/gu) ?? [];
    assert.equal(buttons.length, 1);
    assert.match(buttons[0], /role="switch"/);
    assert.ok(buttons[0].includes(`aria-checked="${enabled}"`));
    assert.equal(isInAppNotificationEnabled(prefs, "REVIEW_REPLY"), enabled);
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import * as prefs from "../src/lib/notificationPreferenceKeys.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}

for (const blocked of [true, false]) {
  test("account email notice uses only known delivery status, blocked=" + blocked, async () => {
    const me = { id: "member", email: "member@example.invalid", notificationPreferences: {} };
    const page = loadWithStubs("src/app/account/settings/page.tsx", {
      "@/lib/pageAuth": { ensureUserForPage: async () => me },
      "@/lib/sellerProfileOwnerAccess": { sellerOwnerAccountSummary: async () => null },
      "@/lib/notificationPreferenceKeys": prefs,
      "@/lib/emailSuppression": { isEmailDeliverySuppressed: async email => {
        assert.equal(email, me.email);
        return blocked;
      } },
      "next/link": { default: "a" },
    }).default;
    const tree = await page({ searchParams: Promise.resolve({ section: "notifications" }) });
    const notice = nodes(tree).find(node => node.props.role === "status");
    assert.equal(Boolean(notice), blocked);
    if (!blocked) return;
    const text = notice.props.children.filter(value => typeof value === "string").join("");
    assert.match(text, /member@example\.invalid/);
    assert.match(text, /order, case and refund/i);
    assert.doesNotMatch(text, /bounc|spam|complaint|deleted account/i);
    const destinations = nodes(notice).map(node => node.props.href);
    assert.ok(destinations.includes("/account/settings?section=security"));
    assert.ok(destinations.includes("mailto:support@thegrainline.com"));
  });
}

for (const section of ["notifications", "security", "data"]) {
  test("a failed delivery read leaves Settings available on " + section, async () => {
    const me = { id: "member", email: "member@example.invalid", notificationPreferences: {} };
    const lookups = [], warnings = [];
    const page = loadWithStubs("src/app/account/settings/page.tsx", {
      "@/lib/pageAuth": { ensureUserForPage: async () => me },
      "@/lib/sellerProfileOwnerAccess": { sellerOwnerAccountSummary: async () => null },
      "@/lib/notificationPreferenceKeys": prefs,
      "@/lib/emailSuppression": { isEmailDeliverySuppressed: async email => {
        lookups.push(email);
        throw new Error("Unavailable");
      } },
      "@/lib/serverErrorLogger": { logServerError: (_, context) => warnings.push(context) },
    }).default;
    const tree = nodes(await page({ searchParams: Promise.resolve({ section }) }));
    const notice = tree.find(node => node.props.role === "status");
    if (section === "notifications") {
      assert.deepEqual(lookups, [me.email]);
      assert.equal(warnings.length, 1);
      assert.match(notice.props.children, /couldn.t check email delivery/i);
      assert.doesNotMatch(notice.props.children, /paused|spam|bounc|member@/i);
    } else {
      assert.deepEqual(lookups, []);
      assert.deepEqual(warnings, []);
      assert.equal(notice, undefined);
      const title = section === "security" ? "Sign-in & security" : "Download your data";
      assert.ok(tree.some(node => node.type === "h2" && node.props.children === title));
    }
  });
}

import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("a cache-refresh failure cannot turn a committed support transition into failure", async () => {
  const logs = [];
  let transitions = 0;
  const action = loadWithStubs("src/app/admin/support/actions.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk-staff" }) },
    "@/lib/adminPageAccess": {
      requireAdminPageAccess: async () => ({ id: "staff-id", role: "ADMIN" }),
    },
    "@/lib/staffFormText": { staffText: () => null },
    "@/lib/supportRequest": { normalizeSupportRequestClosureEvidence: () => null },
    "@/lib/ratelimit": {
      adminActionRatelimit: {},
      safeRateLimit: async () => ({ success: true }),
    },
    "@/lib/supportRequestState": { isSupportRequestStatus: () => true },
    "@/lib/supportRequestAccess": {
      transitionSupportRequest: async () => {
        transitions++;
        return "updated";
      },
    },
    "@/lib/serverErrorLogger": { logServerError: (...args) => logs.push(args) },
    "@/lib/adminPinApi": { adminPinExpiredActionState: () => null },
    "next/cache": { revalidatePath: () => { throw new Error("cache unavailable"); } },
  });

  const result = await action.setSupportRequestStatus("request-1", "CLOSED");
  assert.equal(transitions, 1);
  assert.deepEqual(result, {
    ok: true,
    refreshRequired: true,
    message: "Saved. Refresh the page to see the latest support status.",
  });
  assert.equal(logs.length, 1);
  assert.equal(logs[0][1].source, "admin_support_cache_refresh");
});

test("inline actions expose committed refresh guidance and prevent a duplicate click", () => {
  const state = {
    ok: true,
    refreshRequired: true,
    message: "Saved. Refresh the page to see the latest support status.",
  };
  const InlineActionButton = loadWithStubs("src/components/InlineActionButton.tsx", {
    react: { ...React, useActionState: () => [state, async () => {}] },
    "react-dom": { useFormStatus: () => ({ pending: false }) },
  }).default;

  const result = renderToStaticMarkup(React.createElement(
    InlineActionButton,
    { action: async () => state },
    "Close",
  ));
  assert.match(result, /<button[^>]*disabled=""/);
  assert.match(result, /Saved\. Refresh the page/);
  assert.doesNotMatch(result, /role="alert"[^>]*>Saved/);
});

import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as labels from "../src/lib/caseLabels.ts";
import * as query from "../src/lib/queryParams.ts";
import * as result from "../src/lib/caseReadResult.ts";
import * as context from "../src/lib/dbUserContextState.ts";
import { staffReviewNavigation } from "../src/lib/staffReviewNavigation.ts";

const reference = "c25091c9-8bcb-4657-8eea-763de8049336";
const legacy = "cm4sw2dao0000abcde1234567";
function findForm(tree) {
  if (Array.isArray(tree)) return tree.map(findForm).find(Boolean);
  return tree?.type === "form" ? tree : tree?.props && findForm(tree.props.children);
}

async function fixture({ ids = ["visible-case"], status = "OPEN", lookup, actor = "staff", row = {}, userId = "clerk-current", limited = false } = {}) {
  const calls = [];
  const exact = loadWithStubs("src/lib/caseReadAuthority.ts", {
    "@/lib/caseReadResult": result,
    "@/lib/dbUserContextState": context,
    "@/lib/db": { prisma: { async $queryRaw(parts, userId, id) {
      assert.match(parts.join("?"), /public\.grainline_case_get\(/);
      calls.push(["exact", userId, id]);
      return row == null ? [] : [{
        id, orderId: "order", buyerId: "buyer", sellerId: "seller", reason: "DAMAGED",
        description: "Private details", status: "OPEN", resolution: null, refundAmountCents: null,
        sellerRespondBy: new Date(), escalateUnlocksAt: null, buyerMarkedResolved: false,
        sellerMarkedResolved: false, resolvedAt: null, createdAt: new Date(), actsAsStaff: true, ...row,
      }];
    } } },
  });
  const limiter = {};
  const Page = loadWithStubs("src/app/admin/cases/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId }) },
    "@/lib/ratelimit": {
      adminActionRatelimit: limiter,
      safeRateLimit: async (bucket, id) => {
        assert.equal(bucket, limiter);
        calls.push(["limit", id]);
        return { success: !limited };
      },
    },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => {
      calls.push(["gate", actor]);
      return actor && { id: actor };
    } },
    "@/components/AdminPinGate": { default: () => "PIN required" },
    "@/lib/caseStaffQueueAuthority": { getStaffCaseQueue: async input => {
      calls.push(["queue", input]);
      return { totalCount: 50 + ids.length, safePage: 3, cases: ids.map((id) => ({
        id, orderId: "visible-order", status: status || "OPEN",
        reason: "OTHER", buyerLabel: "Buyer", sellerLabel: "Maker", messageCount: 1, createdAt: new Date(),
      })) };
    } },
    "@/lib/caseReadAuthority": exact,
    "@/lib/queryParams": query,
    "@/lib/caseLabels": labels,
    "@/components/LocalDate": { default: () => "today" },
    "@/components/icons": { ChevronRight: () => null },
    "next/link": { default: ({ children, href }) => React.createElement("a", { href }, children) },
    "next/navigation": { redirect: path => { throw Object.assign(new Error("redirect"), { path }); } },
  }).default;
  const tree = await Page({ searchParams: Promise.resolve({
    page: "6", status, lookup, caseId: "ignored@invalid.test", returnTo: "https://example.test",
  }) });
  return {
    calls, html: renderToStaticMarkup(tree), switchTo: value => { actor = value; },
    async submit(...values) {
      const form = findForm(tree);
      assert.equal(typeof form?.props.action, "function", "Case lookup must post the value rather than use a GET query");
      const data = new FormData();
      for (const value of values) data.append("caseId", value);
      try { await form.props.action(data); } catch (e) {
        if (!e.path) throw e;
        return e.path;
      }
      assert.fail("lookup must return to the queue or the existing Case page");
    },
  };
}

test("finds a full Case outside the visible page without changing queue or status", async () => {
  const f = await fixture();
  assert.match(f.html, /Full Case ID/);
  assert.match(f.html, /visible-case\?casePage=3&amp;status=OPEN/);
  assert.match(f.html, /href="\?page=2&amp;status=OPEN"/);
  assert.doesNotMatch(f.html, /ignored@|example\.test|Private details/);
  const target = await f.submit(" #" + reference + " ");
  assert.equal(target, "/admin/cases/" + reference + "?casePage=3&status=OPEN");
  const params = new URL(target, "https://example.test").searchParams;
  assert.equal(staffReviewNavigation(Object.fromEntries(params), "cases").queueHref, "/admin/cases?page=3&status=OPEN");
  assert.deepEqual(f.calls, [
    ["gate", "staff"], ["queue", { actorUserId: "staff", statusFilter: "OPEN", requestedPage: 6, pageSize: 25 }],
    ["limit", "clerk-current"], ["gate", "staff"], ["exact", "staff", reference],
  ]);
});

test("staff can distinguish two Case IDs with the same suffix without another read", async () => {
  const ids = [reference, "a".repeat(183) + reference.slice(-8)];
  const f = await fixture({ ids });
  const disclosures = f.html.match(/<details\b[^>]*>[\s\S]*?<\/details>/g) ?? [];
  assert.equal(disclosures.length, 2);
  for (const [i, disclosure] of disclosures.entries()) {
    assert.doesNotMatch(disclosure, /<details[^>]*\bopen\b|<form|<a\b|<button/);
    assert.match(disclosure, /<summary[^>]*>#e8049336<span[^>]*> · Full Case ID<\/span><\/summary>/);
    assert.match(disclosure, /w-32 max-w-full/);
    assert.match(disclosure, /select-all break-all/);
    assert.ok(disclosure.includes(">" + ids[i] + "</span>"));
    assert.ok(!disclosure.includes(ids[1 - i]));
  }
  assert.deepEqual(f.calls.map(([type]) => type), ["gate", "queue"]);
  assert.equal(await f.submit(ids[1]), "/admin/cases/" + ids[1] + "?casePage=3&status=OPEN");
});

test("All supports a legacy full ID and keeps a clamped page on return", async () => {
  const f = await fixture({ status: null, row: { status: "CLOSED" } });
  assert.equal(await f.submit(legacy), "/admin/cases/" + legacy + "?casePage=3");
});

test("no lookup before a valid PIN, after it expires or on a different account", async () => {
  const locked = await fixture({ actor: null });
  assert.equal(locked.html, "PIN required");
  assert.deepEqual(locked.calls, [["gate", null]]);
  for (const actor of [null, "another"]) {
    const f = await fixture();
    f.switchTo(actor);
    assert.equal(await f.submit(reference), "/admin/cases?page=3&status=OPEN");
    assert.equal(f.calls.at(-1)[0], "gate");
  }
});

test("bad references never enter a URL or the case reader", async () => {
  const f = await fixture({ lookup: "invalid" });
  for (const input of [[], [""], [reference.slice(-8)], ["user@invalid.test"], ["../bad/path"], [reference, reference], ["A".repeat(192)]]) {
    assert.equal(await f.submit(...input), "/admin/cases?page=3&status=OPEN&lookup=invalid");
  }
  assert.match(f.html, /role="alert"/);
  assert.equal(f.calls.filter(([type]) => type === "exact").length, 0);
});

test("missing, out-of-filter and non-staff projections share a neutral result", async () => {
  for (const row of [null, { status: "CLOSED" }, { buyerId: "staff", actsAsStaff: false }]) {
    const f = await fixture({ row, lookup: "missing" });
    assert.equal(await f.submit(reference), "/admin/cases?page=3&status=OPEN&lookup=missing");
    assert.match(f.html, /role="status"/);
    assert.doesNotMatch(f.html, /ignored@|Private details/);
  }
});

test("an unmatched ID fragment stays private and reader errors are not false misses", async () => {
  const absent = await fixture({ row: null });
  assert.equal(await absent.submit(reference.slice(0, 14)), "/admin/cases?page=3&status=OPEN&lookup=missing");
  const changed = await fixture({ row: { id: legacy } });
  await assert.rejects(changed.submit(reference), /Case read identity drifted/);
});

test("a limited Case submission returns to the same queue before any new staff or Case read", async () => {
  const f = await fixture({ limited: true, lookup: "limited" });
  assert.equal(await f.submit(reference), "/admin/cases?page=3&status=OPEN&lookup=limited");
  assert.deepEqual(f.calls.slice(2), [["limit", "clerk-current"]]);
  assert.match(f.html, /role="alert"/);
  assert.match(f.html, /try again/i);
  assert.doesNotMatch(f.html, /Private details|ignored@/);
});

test("signing out before Case lookup skips the limiter and all new reads", async () => {
  const f = await fixture({ userId: null });
  assert.equal(await f.submit(reference), "/");
  assert.deepEqual(f.calls.slice(2), []);
});

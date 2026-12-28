import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

async function renderQueue(page, snapshots) {
  const reads = [];
  const Page = loadWithStubs("src/app/admin/support/page.tsx", {
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => ({ id: "staff", role: "EMPLOYEE" }) },
    "@/lib/queryParams": loadWithStubs("src/lib/queryParams.ts"),
    "@/lib/supportRequest": loadWithStubs("src/lib/supportRequest.ts"),
    "@/lib/userStaffAccess": { userStaffAdminLabels: async () => [] },
    "@/lib/supportRequestAccess": {
      async readSupportRequestStaffState(actor, requested, size, recent) {
        assert.deepEqual([actor, size, recent], ["staff", 50, 20]);
        const activeCount = snapshots[reads.length];
        assert.ok(Number.isInteger(activeCount), "no unexpected additional queue read");
        reads.push(requested);
        const offset = (requested - 1) * size;
        const length = Math.max(0, Math.min(size, activeCount - offset));
        const active = Array.from({ length }, (_, i) => ({
          id: "request-" + (offset + i + 1), kind: "SUPPORT", status: "OPEN", topic: "other",
          email: "owner@example.test", message: "Synthetic request", createdAt: new Date(0),
          slaDueAt: new Date(1), emailLastError: null, emailSentAt: null,
        }));
        return { activeCount, active, recent: [] };
      },
    },
  }).default;
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ page }) }));
  return { reads, html };
}

test("an empty fallback page with remaining work links to the earliest deadlines", async () => {
  const { reads, html } = await renderQueue("3", [51, 50]);
  assert.deepEqual(reads, [3, 2]);
  assert.match(html, /Support Requests \(50 open\)/);
  assert.doesNotMatch(html, /No open support requests|Page 2 of/);
  assert.match(html, /queue changed/i);
  assert.match(html, /href="\/admin\/support"/);
});

test("new arrivals on the fallback read update the count and next page together", async () => {
  const { reads, html } = await renderQueue("2", [50, 51]);
  assert.deepEqual(reads, [2, 1]);
  assert.match(html, /Support Requests \(51 open\)/);
  assert.match(html, /Page 1 of 2/);
  assert.match(html, /href="\/admin\/support\?page=2"/);
  assert.equal((html.match(/<article /g) ?? []).length, 50);
});

test("the last closure before the fallback read still gives a genuine empty state", async () => {
  const { reads, html } = await renderQueue("2", [1, 0]);
  assert.deepEqual(reads, [2, 1]);
  assert.match(html, /Support Requests \(0 open\)/);
  assert.match(html, /No open support requests/);
  assert.doesNotMatch(html, /queue changed|Open support request pagination/i);
});

test("ordinary and out-of-range visits use at most one bounded fallback", async () => {
  for (const [requested, snapshots, expected] of [["2", [51], [2]], ["9999", [51, 51], [1000, 2]]]) {
    const { reads, html } = await renderQueue(requested, snapshots);
    assert.deepEqual(reads, expected);
    assert.match(html, /Support Requests \(51 open\)/);
    assert.match(html, /Page 2 of 2/);
    assert.match(html, /request-51/);
    assert.doesNotMatch(html, /queue changed|No open support requests/i);
  }
});

test("the last supported page retains the full count without a looping Next link", async () => {
  for (const [page, count, expected] of [["1001", 50001, 1000], ["1000", 50000, 1000], ["999", 50001, 999]]) {
    const { reads, html } = await renderQueue(page, [count]);
    assert.deepEqual(reads, [expected]);
    assert.ok(html.includes("Support Requests (" + count + " open)"));
    assert.ok(html.includes('href="/admin/support?page=' + (expected - 1) + '"'));
    assert.equal(html.includes('href="/admin/support?page=1000"'), expected === 999);
    assert.doesNotMatch(html, /href="\/admin\/support\?page=1001"/);
    assert.equal(html.includes("Only the first 50,000 open requests"), count > 50000);
  }
});

test("deadline warnings cover the final 24 hours on open work only", async t => {
  const now = Date.UTC(2026, 11, 17);
  const day = 86_400_000;
  t.mock.method(Date, "now", () => now);
  const row = (id, offset, status, provider = false) => ({
    id, status, email: "owner@example.test", message: "Synthetic request",
    kind: provider ? "DATA_REQUEST" : "SUPPORT", topic: provider ? "provider-deletion" : "other",
    createdAt: new Date(now - 44 * day), slaDueAt: new Date(now + offset), emailSentAt: new Date(now),
  });
  const active = [
    row("late", -1, "OPEN"), row("now", 0, "IN_PROGRESS"),
    row("tomorrow", day, "OPEN"), row("later", day + 1, "IN_PROGRESS", true),
  ];
  const recent = [row("done", 1, "CLOSED"), row("past", -1, "CLOSED", true)];
  const Page = loadWithStubs("src/app/admin/support/page.tsx", {
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => ({ id: "staff", role: "EMPLOYEE" }) },
    "@/lib/queryParams": loadWithStubs("src/lib/queryParams.ts"),
    "@/lib/supportRequest": loadWithStubs("src/lib/supportRequest.ts"),
    "@/lib/userStaffAccess": { userStaffAdminLabels: async () => [] },
    "@/lib/supportRequestAccess": { readSupportRequestStaffState: async () => ({
      activeCount: active.length, active, recent,
    }) },
  }).default;
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
  const cards = html.match(/<article [\s\S]*?<\/article>/g) ?? [];
  assert.equal(cards.length, 6);
  assert.deepEqual(cards.map(card => card.match(/overdue|Due within 24 hours/g) ?? []), [
    ["overdue"], ["Due within 24 hours"], ["Due within 24 hours"], [], [], [],
  ]);
  assert.match(cards[2], /2026-12-18T00:00:00.000Z.*UTC/);
  assert.match(cards[3], /Internal follow-up/);
});

async function ticketCards(role) {
  const suffix = "feed1234";
  const ids = ["11111111-1111-4111-8111-1111", "22222222-2222-4222-8222-2222"].map(id => id + suffix);
  const intake = {
    id: ids[0], kind: "SUPPORT", status: "OPEN", topic: "other", email: "staff-fixture@example.test",
    message: "Synthetic request", createdAt: new Date(0), slaDueAt: new Date(1),
  };
  const recent = { ...intake, id: ids[1], status: "CLOSED", kind: "DATA_REQUEST", topic: "provider-deletion" };
  const reads = [];
  const Page = loadWithStubs("src/app/admin/support/page.tsx", {
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => role ? { id: "staff", role } : null },
    "@/components/AdminPinGate": { default: () => "Staff access required" },
    "@/components/admin/AdminEmailForm": loadWithStubs("src/components/admin/AdminEmailForm.tsx"),
    "@/lib/queryParams": loadWithStubs("src/lib/queryParams.ts"),
    "@/lib/supportRequest": loadWithStubs("src/lib/supportRequest.ts"),
    "@/lib/emailAddressNormalization": loadWithStubs("src/lib/emailAddressNormalization.ts"),
    "@/lib/userStaffAccess": {
      userStaffAdminLabels: async () => { reads.push("labels"); return []; },
      userStaffEmailRecipient: async () => { reads.push("recipient"); return null; },
    },
    "@/lib/supportRequestAccess": {
      readSupportRequestStaffState: async (...args) => {
        reads.push(args);
        return { activeCount: 51, active: [intake], recent: [recent] };
      },
    },
  }).default;
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ page: "2" }) }));
  return { html, ids, reads, suffix };
}

for (const role of ["EMPLOYEE", "ADMIN"]) {
  test(role + " can distinguish matching ticket suffixes without opening Reply", async () => {
    const { html, ids, reads, suffix } = await ticketCards(role);
    assert.deepEqual(reads, [["staff", 2, 50, 20], "labels", ...(role === "ADMIN" ? ["recipient"] : [])]);
    assert.match(html, /Page 2 of 2/);
    assert.match(html, /Older ones are kept but not listed here/);
    const cards = html.match(/<article [\s\S]*?<\/article>/g) ?? [];
    assert.equal(cards.length, 2);
    assert.match(cards[0], />Reply<\/button>/);
    assert.doesNotMatch(cards[1], />Reply<\/button>/);
    assert.equal(html.includes("Find user"), role === "ADMIN");
    for (const [i, card] of cards.entries()) {
      assert.ok(card.includes('title="' + ids[i] + '"'));
      assert.ok(card.includes("#" + suffix));
      assert.ok(!card.includes(ids[1 - i]));
      const matches = card.match(/<details\b[^>]*>[\s\S]*?<\/details>/g) ?? [];
      assert.equal(matches.length, 1, "one native ticket disclosure per loaded card");
      const [disclosure] = matches;
      assert.doesNotMatch(disclosure, /<details[^>]*\bopen\b|<a\b|<form|<button/);
      assert.match(disclosure, /<summary[^>]*>#feed1234 · Full ticket ID<\/summary>/);
      assert.match(disclosure, /min-w-0 max-w-full/);
      assert.match(disclosure, /select-all break-all/);
      assert.ok(disclosure.includes(">" + ids[i] + "</span>"));
    }
  });
}

test("the staff PIN gate withholds ticket references before queue reads", async () => {
  const { html, reads } = await ticketCards(null);
  assert.deepEqual(reads, []);
  assert.equal(html, "Staff access required");
});

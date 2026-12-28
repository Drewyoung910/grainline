import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as state from "../src/lib/makerBalanceState.ts";
import * as money from "../src/lib/money.ts";
import * as textLength from "../src/lib/textLength.ts";
import * as queue from "../src/lib/workshopQueue.ts";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";

const at = new Date("2026-12-28T15:00:00Z");
const authority = loadWithStubs("src/lib/makerBalanceAuthority.ts", {
  "@prisma/client": { Prisma: { sql: (strings, ...values) => ({ text: strings.join("?"), values }) } },
  "@/lib/db": { prisma: null }, "@/lib/makerBalanceState": state, "@/lib/textLength": textLength,
});
function client(...replies) {
  const queries = [];
  return { queries, $queryRaw: async query => { queries.push(query); return replies.shift(); } };
}
const total = { owedCents: 431, currency: "usd" };
const entry = (n, change = {}) => ({ id: "e" + n, kind: "REFUND_CARD_FEE", amountCents: 431, orderId: "order" + n, note: null, createdAt: at, ...change });
const maker = (n, change = {}) => ({ sellerProfileId: "s" + n, displayName: "Oak " + n, owedCents: 500, currency: "usd", owedSince: at, lastPaidAt: null, ...change });

test("a maker's page reads only their own balance and pages without gaps", async () => {
  const c = client([total], [entry(1), entry(2), entry(3)]);
  const page = await authority.makerBalance("me", null, 2, c);
  assert.equal(page.owedCents, 431);
  assert.deepEqual(page.entries.map(e => e.id), ["e1", "e2"]);
  assert.deepEqual(page.next, { at, id: "e2" });
  assert.deepEqual(c.queries.map(q => q.values), [["me"], ["me", null, null, 3]]);
  const second = client([total], [entry(3)]);
  assert.equal((await authority.makerBalance("me", page.next, 2, second)).next, null);
  assert.deepEqual(second.queries[1].values, ["me", at, "e2", 3]);
  assert.equal((await authority.makerBalance("me", null, 2, client([total], []))).next, null);
});

test("money owed to the maker never shows as a debt", async () => {
  assert.equal((await authority.makerBalanceOwed("me", client([{ ...total, owedCents: -500 }]))).owedCents, 0);
});

test("a malformed balance is an error, never a number", async () => {
  for (const rows of [[], [total, total], [{ ...total, owedCents: "431" }], [{ ...total, owedCents: 1.5 }], [{ ...total, currency: "USD" }]]) {
    await assert.rejects(authority.makerBalanceOwed("me", client(rows)), /Maker balance/);
  }
  for (const change of [{ amountCents: null }, { id: "" }, { kind: 1 }, { orderId: "a/b" }, { note: "" }, { note: "x".repeat(501) },
    { createdAt: "today" }, { createdAt: new Date(NaN) }]) {
    await assert.rejects(authority.makerBalance("me", null, 5, client([total], [entry(1, change)])), /Maker balance/, JSON.stringify(change));
  }
  await assert.rejects(authority.makerBalance("me", null, 1, client([total], [entry(1), entry(2), entry(3)])), /page size/);
});

test("staff see makers who owe, longest first, and nobody who owes nothing", async () => {
  const c = client([maker(1), maker(2)]);
  const page = await authority.staffMakerBalances(c, { actorUserId: "staff", cursor: null, limit: 1 });
  assert.deepEqual(page.makers.map(m => m.sellerProfileId), ["s1"]);
  assert.deepEqual(page.next, { at, id: "s1" });
  assert.deepEqual(c.queries[0].values, ["staff", null, null, 2]);
  assert.equal((await authority.staffMakerBalances(client([maker(1, { lastPaidAt: at, displayName: "🪵".repeat(100) })]),
    { actorUserId: "staff", cursor: page.next, limit: 1 })).next, null);
  for (const change of [{ owedCents: 0 }, { displayName: null }, { lastPaidAt: "x" }, { owedSince: null }]) {
    await assert.rejects(authority.staffMakerBalances(client([maker(1, change)]), { actorUserId: "staff", cursor: null, limit: 1 }), /Maker balance/);
  }
  await assert.rejects(authority.staffMakerBalances(client([maker(1), maker(2), maker(3)]), { actorUserId: "staff", cursor: null, limit: 1 }), /page size/);
});

test("page links survive a round trip and refuse anything else", () => {
  const cursor = { at, id: "order-refund:1.2_3" };
  assert.deepEqual(state.parseMakerBalanceCursor(state.makerBalanceCursorParam(cursor)), cursor);
  for (const bad of [undefined, "", "~a", "1~", "x~a", "1", "-1~a", "1~a b", ["1~a"], "999999999999999~a", "1~" + "a".repeat(192)]) {
    assert.equal(state.parseMakerBalanceCursor(bad), null, String(bad));
  }
});

function cancelRoute({ user = { id: "admin", role: "ADMIN" }, signedIn = true, pin = null, allowed = true, origin = null, result = "CANCELED" } = {}) {
  const calls = [];
  const json = (body, init) => Response.json(body, init);
  const { POST } = loadWithStubs("src/app/api/admin/balances/[sellerId]/cancel/route.ts", {
    "@clerk/nextjs/server": { auth: async () => signedIn ? { userId: "clerk", sessionId: "session" } : {} },
    zod: { z }, "@/lib/httpStatus": { HTTP_STATUS }, "@/lib/db": { prisma: {} },
    "@/lib/userIdentityAccess": { userClerkGate: async () => user },
    "@/lib/adminPinApi": { requireStaffAdminPinForApi: async () => pin },
    "@/lib/makerBalanceAuthority": { cancelMakerBalance: async (c, input) => { calls.push([c, input]); return result; } },
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => "staff-db" },
    "@/lib/privateResponse": { privateJson: json, privateResponse: r => r },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: allowed }), rateLimitResponse: () => json({}, { status: 429 }) },
    "@/lib/requestBody": { readBoundedJson: r => r.json(), isRequestBodyTooLargeError: () => false, isInvalidJsonBodyError: e => e instanceof SyntaxError },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => origin },
    "@/lib/sanitize": { sanitizeText: v => v.trim(), truncateText: (v, n) => v.slice(0, n) },
  });
  return { calls, post: (body = { expectedCents: 431, reason: " Our mistake " }) => POST(
    new Request("https://example.test", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
    { params: Promise.resolve({ sellerId: "s1" }) }) };
}

test("only an admin with a PIN can cancel a debt, and only the amount they saw", async () => {
  const ok = cancelRoute();
  assert.equal((await ok.post()).status, 200);
  assert.deepEqual(ok.calls, [["staff-db", { actorUserId: "admin", sellerProfileId: "s1", expectedCents: 431, reason: "Our mistake" }]]);
  assert.equal((await cancelRoute({ result: "CHANGED" }).post()).status, 409);
  for (const [options, status] of [
    [{ origin: "https://evil.test" }, 403], [{ signedIn: false }, 401], [{ user: null }, 403],
    [{ user: { id: "e", role: "EMPLOYEE" } }, 403], [{ user: { id: "a", role: "ADMIN", banned: true } }, 403],
    [{ user: { id: "a", role: "ADMIN", deletedAt: at } }, 403], [{ pin: Response.json({}, { status: 403 }) }, 403], [{ allowed: false }, 429],
  ]) {
    const refused = cancelRoute(options);
    assert.equal((await refused.post()).status, status, JSON.stringify(options));
    assert.equal(refused.calls.length, 0);
  }
  for (const body of ["{", {}, { expectedCents: 0, reason: "x" }, { expectedCents: 1.5, reason: "x" }, { expectedCents: "431", reason: "x" },
    { expectedCents: 431, reason: "" }, { expectedCents: 431, reason: "   " }]) {
    const refused = cancelRoute();
    assert.equal((await refused.post(body)).status, 400);
    assert.equal(refused.calls.length, 0);
  }
});

test("a cancel the database does not confirm is an error", async () => {
  const input = { actorUserId: "a", sellerProfileId: "s", expectedCents: 1, reason: "r" };
  for (const rows of [[], [{ result: null }], [{ result: "MAYBE" }]]) {
    await assert.rejects(authority.cancelMakerBalance(client(rows), input), /result is invalid/);
  }
  const c = client([{ result: "CHANGED" }]);
  assert.equal(await authority.cancelMakerBalance(c, input), "CHANGED");
  assert.equal(await authority.cancelMakerBalance(client([{ result: "CANCELED" }]), input), "CANCELED");
  assert.deepEqual(c.queries[0].values, ["a", "s", 1, "r"]);
});

const h = React.createElement;
const ui = {
  "next/link": { default: ({ href, children, className }) => h("a", { href, className }, children) },
  "@/components/PayBalanceButton": { default: ({ amountLabel }) => h("button", null, "Pay " + amountLabel) },
  "@/lib/makerBalancePayment": { MIN_BALANCE_PAYMENT_CENTS: 50 },
  "@/components/LocalDate": { default: ({ date }) => h("time", null, date.toISOString().slice(0, 10)) },
  "@/lib/makerBalanceState": state, "@/lib/money": money,
  "@/lib/publicPaths": { publicSellerPath: id => "/seller/" + id },
  "@/components/admin/CancelBalanceButton": { default: ({ owedLabel }) => h("button", null, "Cancel " + owedLabel) },
};
const words = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("the maker sees what each line is for, which order, and what happens next", () => {
  const { default: View } = loadWithStubs("src/components/MakerBalance.tsx", ui);
  const show = (balance, older = false, returned = false) => renderToStaticMarkup(h(View, { balance: { ...total, entries: [], next: null, ...balance }, older, returned }));
  const html = show({ entries: [entry(1), entry(2, { kind: "COLLECTION", amountCents: -200 }),
    entry(3, { kind: "CANCELED", amountCents: -100, orderId: null, note: "Our mistake" }), entry(4, { kind: "constructor" })],
  next: { at, id: "e4" } });
  assert.match(words(html), /You owe \$4\.31.*next sale pays this first/);
  assert.match(words(html), /Card fee Stripe kept on a refunded order.*\+ ?\$4\.31.*Paid from a sale.*− ?\$2\.00.*Canceled by Grainline.*Our mistake.*Adjustment/);
  assert.match(html, /href="\/dashboard\/sales\/order1"/);
  assert.equal(html.match(/dashboard\/sales/g).length, 3);
  assert.match(html, /before=\d+~e4|before=\d+%7Ee4/);
  assert.doesNotMatch(html, /Newest/);
  assert.match(show({}, true), /Newest/);
  const clear = words(show({ owedCents: 0 }));
  assert.match(clear, /\$0\.00.*Nothing to pay/);
  assert.doesNotMatch(clear, /next sale|History|Pay \$/);
  // Paying is offered only when Stripe can take the amount, and not right after paying.
  assert.match(words(show({})), /Pay \$4\.31/);
  assert.match(words(show({ owedCents: 50 })), /Pay \$0\.50/);
  assert.doesNotMatch(words(show({ owedCents: 49 })), /Pay \$/);
  assert.match(words(show({}, false, true)), /can take a minute.*Check again/);
  assert.doesNotMatch(words(show({}, false, true)), /Pay \$/);
  assert.doesNotMatch(words(show({ owedCents: 0 }, false, true)), /can take a minute/);
});

test("staff see who owes, since when, and only admins get the cancel button", () => {
  const { default: View } = loadWithStubs("src/components/admin/StaffMakerBalances.tsx", ui);
  const show = (makers, canCancel) => words(renderToStaticMarkup(h(View, { makers, canCancel })));
  assert.match(show([maker(1)], true), /Oak 1 \$5\.00 Owed since 2026-12-28 · No payments yet Cancel \$5\.00/);
  assert.match(show([maker(1, { lastPaidAt: at })], false), /Last payment 2026-12-28/);
  assert.doesNotMatch(show([maker(1)], false), /Cancel/);
  assert.match(show([], true), /No maker owes anything/);
});

test("the Workshop points to a debt only when there is one", () => {
  const base = { ordersToShip: 0, ordersToShipCapped: false, orderNames: [], unreadMessages: 1, underReview: 0,
    underReviewTitle: null, rejected: 0, lowStock: [] };
  const rows = queue.workshopAttentionRows({ ...base, owed: "$4.31" });
  assert.deepEqual(rows.map(r => [r.key, r.title, r.href])[0], ["balance", "You owe $4.31", "/dashboard/balance"]);
  assert.deepEqual(queue.workshopAttentionRows({ ...base, owed: null }).map(r => r.key), ["messages"]);
});

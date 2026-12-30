import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as editState from "../src/lib/listingEditState.ts";
import * as queue from "../src/lib/workshopQueue.ts";
import * as query from "../src/lib/queryParams.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as textLength from "../src/lib/textLength.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const item = { title: "Cup", status: "ACTIVE", isPrivate: false, photos: [], updatedAt: new Date(100) };
const listings = [
  { ...item, id: "a-same" },
  { ...item, id: "b-same", isPrivate: true, status: "DRAFT" },
  { ...item, id: "legacy", title: "x".repeat(115) },
  { ...item, id: "archived", archivedAt: new Date() },
  ...["REJECTED", "SOLD", "PENDING_REVIEW"].map(status => ({ ...item, id: status, status })),
];

async function review(params = {}, rows = listings) {
  const Review = () => null;
  const Page = loadWithStubs("src/app/dashboard/listings/(manage)/page.tsx", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "clerk" }) },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ me: { id: "maker" }, seller: { id: "shop" } }) },
    "@/lib/workshopQueue": queue, "@/lib/queryParams": query, "@/lib/listingEditState": editState,
    "@/lib/workshopData": { readWorkshopListingsPage: async (id, _status, page) => {
      assert.equal(id, "maker");
      return { rows, summary: { statusCounts: {}, inStock: 0 }, page, totalPages: 3 };
    } },
    "@/lib/stockNotificationAccess": { sellerStockNotificationCounts: async () => new Map() },
    "@/components/ListingTitleReview": { default: Review },
  }).default;
  const tree = await Page({ searchParams: Promise.resolve(params) });
  return React.Children.toArray(tree.props.children).find(child => child.type === Review);
}

test("title review offers only current editable rows, with editor limits and an account and page scope", async () => {
  const panel = await review();
  assert.deepEqual(panel.props, { viewerId: "clerk", rows: [
    { id: "a-same", title: "Cup", limit: 100, revision: 100 },
    { id: "b-same", title: "Cup", limit: 150, revision: 100 },
    { id: "legacy", title: listings[2].title, limit: 115, revision: 100 },
  ] });
  assert.notEqual((await review({ page: "2" })).key, panel.key);
  assert.notEqual((await review({ status: "active" })).key, panel.key);
  assert.equal(await review({ setup: "packages" }), undefined);
  assert.equal(await review({}, listings.slice(3)), undefined);
});

function proposals(rows, changes, onlyChanges = false) {
  const state = [changes, onlyChanges, null, rows];
  const guard = {};
  const Panel = loadWithStubs("src/components/TitleProposals.tsx", {
    react: { useEffect() {}, useState: () => [state.shift(), assert.fail] },
    "@/hooks/useUnsavedChangesGuard": { useUnsavedChangesGuard: options => Object.assign(guard, options) },
    "@/lib/sanitize": sanitize, "@/lib/textLength": textLength,
  }).default;
  return { html: renderToStaticMarkup(React.createElement(Panel, { rows })), guard };
}

test("only the exact original row offers its reviewed title for manual handoff", async () => {
  const { rows } = (await review()).props;
  const changes = new Map([["b-same", { original: rows[1], text: "杯 & stone" }]]);
  const { html, guard } = proposals(rows.toReversed(), changes, true);
  assert.equal(guard.isDirty(), true);
  assert.match(html, /Cup/);
  assert.match(html, /杯 &amp; stone/);
  assert.match(html, /href="\/dashboard\/listings\/b-same\/edit"/);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /a-same|legacy|<form|type="submit"/);
  for (const patch of [{ title: "Revised" }, { revision: 101 }]) {
    const stale = proposals([{ ...rows[1], ...patch }], changes).html;
    assert.match(stale, /listing changed/);
    assert.doesNotMatch(stale, /href=/);
  }
});

test("title review blocks empty, normalized, unchanged and oversized handoffs", async () => {
  const [row] = (await review()).props.rows;
  assert.equal(proposals([row], new Map()).guard.isDirty(), false);
  for (const text of [" ", " Cup ", "<b>Oak</b>", "x".repeat(101), "½".repeat(60)]) {
    const { html } = proposals([row], new Map([[row.id, { original: row, text }]]));
    assert.match(html, /role="status"/);
    assert.doesNotMatch(html, /href=/);
  }
});

function clipboardTrial() {
  const state = [];
  let slot;
  const Panel = loadWithStubs("src/components/TitleProposals.tsx", {
    react: {
      useEffect() {},
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = initial;
        return [state[index], next => { state[index] = typeof next === "function" ? next(state[index]) : next; }];
      },
    },
    "@/hooks/useUnsavedChangesGuard": { useUnsavedChangesGuard: () => ({}) },
    "@/lib/sanitize": sanitize, "@/lib/textLength": textLength,
  }).default;
  const rows = ["a", "b"].map(id => ({ id, title: "Cup", limit: 100, revision: 100 }));
  function elements(node) {
    if (Array.isArray(node)) return node.flatMap(elements);
    return node?.props ? [node, ...elements(node.props.children)] : [];
  }
  return id => {
    slot = 0;
    const tree = elements(Panel({ rows }));
    const row = elements(tree.find(n => n.type === "fieldset" && n.key === id));
    return {
      edit: value => row.find(n => n.type === "input").props.onChange({ currentTarget: { value } }),
      copy: () => row.find(n => n.props.children === "Copy proposed title").props.onClick(),
      copied: row.some(n => n.props.role === "status" && n.props.children === "Copied"),
    };
  };
}

test("title feedback follows only the current proposal and latest copy attempt across rows", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  });
  const writes = [];
  let rejectFirst;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: {
    writeText: value => {
      writes.push(value);
      if (writes.length === 3) return new Promise((_, reject) => { rejectFirst = reject; });
    },
  } } });
  const field = clipboardTrial();
  field("a").edit("Oak");
  field("b").edit("杯 & stone");
  await field("a").copy();
  assert.equal(field("a").copied, true);
  await field("b").copy();
  assert.equal(field("a").copied, false, "another title was copied");
  assert.equal(field("b").copied, true);
  field("b").edit("Elm");
  field("b").edit("杯 & stone");
  assert.equal(field("b").copied, false, "retyping is a new proposal");
  const delayed = field("b").copy();
  await field("b").copy();
  rejectFirst(new Error("denied"));
  await delayed;
  assert.equal(field("b").copied, true, "newer successful copy must win");
  assert.deepEqual(writes, ["Oak", "杯 & stone", "杯 & stone", "杯 & stone"]);
});

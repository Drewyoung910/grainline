import assert from "node:assert/strict";
import test from "node:test";
import * as reference from "../src/lib/supportReference.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}

async function render({ viewer = null, hidden = false, param = "cm123", resultId, status = "OPEN", expiresAt = null } = {}) {
  const calls = [];
  const route = loadWithStubs("src/app/commission/[param]/page.tsx", {
    "next/navigation": { notFound: () => { throw new Error("404"); } },
    "@/components/CopyReference": { default: "copy-reference" },
    "@/lib/supportReference": reference,
    "@clerk/nextjs/server": { auth: () => ({ userId: viewer && "clerk" }) },
    "@/lib/userIdentityAccess": { userClerkCommissionContext: () => ({ id: viewer, sellerProfile: viewer === "maker" ? { id: "shop" } : null }) },
    "@/lib/db": { prisma: { metro: { findUnique: () => ({ id: "m", name: "Denver", state: "CO", childMetros: [] }) } } },
    "@/lib/geo-metro": loadWithStubs("src/lib/geo-metro.ts"),
    "@/lib/commissionRequestAccess": {
      publicCommissionRequestCount: () => 0,
      publicCommissionRequestPage: () => ({ rows: [] }),
      publicCommissionRequestDetail: (actor, id) => {
        calls.push([actor, id]);
        return hidden ? null : {
          id: resultId ?? id, status, expiresAt, isOwner: viewer === "owner", alreadyInterested: viewer === "maker",
          title: "Desk & shelf", description: "Walnut desk", buyerName: "Jess", referenceImageUrls: [],
          isNational: true, createdAt: new Date(0),
        };
      },
    },
    "@/lib/commissionInterestCount": {
      publicCommissionInterestCounts: () => new Map(),
      publicCommissionInterestCards: () => [],
    },
    "../CommissionInterestButton": { default: "interest" },
    "./MarkStatusButtons": { default: "status" },
  });
  const page = await route.default({ params: Promise.resolve({ param }) });
  const child = page.props.children;
  const all = nodes(await child.type(child.props));
  assert.deepEqual(calls, param === "denver-co" ? [] : [[viewer, param]]);
  return all;
}

test("participants can deliberately copy their commission ID without forwarding it to Support", async () => {
  const param = "cmExact7xQ4";
  for (const input of [
    { viewer: "owner" }, { viewer: "owner", status: "CLOSED" },
    { viewer: "maker" }, { viewer: "maker", status: "FULFILLED" },
    { viewer: "maker", expiresAt: new Date(0) },
  ]) {
    const all = await render({ ...input, param });
    const copies = all.filter(n => n.type === "copy-reference");
    assert.deepEqual(copies.map(n => n.props), [{ value: param, label: "commission request ID" }]);
    const link = all.find(n => n.props.href?.startsWith("/support"));
    assert.equal(link.props.href, "/support#topic=other");
    assert.ok(all.indexOf(copies[0]) < all.indexOf(link));
  }
  for (const input of [{}, { viewer: "reader" }, { viewer: "owner", resultId: "different" },
    { viewer: "maker", resultId: "different" }, { param: "denver-co" }]) {
    assert.equal((await render(input)).some(n => n.type === "copy-reference"), false);
  }
});

test("visible commission requests offer Support with only a public reference", async () => {
  for (const input of [
    {}, { viewer: "reader" }, { viewer: "maker" }, { viewer: "owner" },
    { viewer: "owner", status: "CLOSED" }, { viewer: "owner", expiresAt: new Date(0) }, { viewer: "maker", status: "FULFILLED" },
    { viewer: "maker", expiresAt: new Date(0) },
  ]) {
    const all = await render(input);
    const links = all.filter(n => n.props.href?.startsWith("/support"));
    assert.equal(links.length, 1, "missing support link");
    assert.equal(links[0].type, "a");
    const { className, ...props } = links[0].props;
    assert.ok(className.includes("underline"));
    const publicOnly = !input.viewer || input.viewer === "reader";
    assert.deepEqual(props, {
      href: publicOnly ? "/support#topic=other&commissionId=cm123" : "/support#topic=other",
      rel: "noopener noreferrer",
      children: input.viewer === "owner" ? "Get help with this request" : "Report this request to Support",
    });
    const open = !input.status && !input.expiresAt;
    const controls = all.filter(n => n.type === "status" || n.type === "interest");
    assert.deepEqual(controls.map(n => [n.type, n.props.requestId]),
      open && input.viewer === "owner" ? [["status", "cm123"]] :
      open && input.viewer === "maker" ? [["interest", "cm123"]] : []);
    assert.equal(all.some(n => n.props.href === "/sign-in?redirect_url=/commission/cm123"), !input.viewer);
    assert.equal(all.some(n => n.props.href === "/commission/new"), !input.viewer || input.viewer === "reader");
    assert.equal(all.some(n => n.type === "script"), open);
  }
});

test("unavailable requests still return 404 and the shared metro route has no request help link", async () => {
  for (const viewer of [null, "reader", "maker"]) {
    await assert.rejects(render({ viewer, hidden: true }), /404/);
  }
  const metro = await render({ param: "denver-co" });
  assert.ok(metro.some(n => n.type === "h1"));
  assert.equal(metro.some(n => n.props.href?.startsWith("/support")), false);
});

test("a stale or mismatched request can only open the generic Other topic", async () => {
  for (const input of [{ status: "CLOSED" }, { expiresAt: new Date(0) }, { resultId: "another" }]) {
    const all = await render(input);
    const link = all.find(n => n.props.href?.startsWith("/support"));
    assert.equal(link.props.href, "/support#topic=other");
  }
});

test("the commission title wraps in both the breadcrumb and heading", async () => {
  const titles = (await render()).filter(n => n.props.children === "Desk & shelf");
  assert.deepEqual(titles.map(n => n.type), ["span", "h1"]);
  for (const title of titles) assert.match(title.props.className, /\bwrap-anywhere\b/);
});

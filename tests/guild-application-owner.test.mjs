import assert from "node:assert/strict";
import test from "node:test";
import sanitizeHtml from "sanitize-html";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const sanitize = loadWithStubs("src/lib/sanitize.ts", {
  "sanitize-html": { default: sanitizeHtml }, "./textNormalization.ts": loadWithStubs("src/lib/textNormalization.ts"),
});
const metrics = loadWithStubs("src/lib/metricsState.ts");
const guildState = loadWithStubs("src/lib/guildApplicationState.ts");
const jsx = (type, props, key) => ({ type, props, key });
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

// Two eligible shops. Run the rendered action through the existing auth and
// owner helpers. The transaction records the actor and values without a DB.
async function fixture(master) {
  const session = { id: "oak", allowed: true };
  const calls = [], writes = [];
  const clerk = { auth: async () => { calls.push("auth"); return { userId: session.id }; } };
  const ensure = loadWithStubs("src/lib/ensureSeller.ts", {
    "@clerk/nextjs/server": clerk, "@/lib/sanitize": sanitize, "node:crypto": { randomUUID: () => "proposed-id" },
    "@/lib/userIdentityAccess": { userAccountByClerkId: async (_db, clerkId) => {
      calls.push("lookup:" + clerkId);
      return { id: "user-" + clerkId, clerkId, createdAt: new Date("2020-01-01") };
    } },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerBootstrap: async userId => {
      const id = session.shop ?? "shop-" + userId;
      calls.push("bootstrap:" + id);
      return { id, userId };
    } },
  });
  const owner = loadWithStubs("src/lib/makerVerificationAccess.ts", {
    "@/lib/dbUserContext": { withDbUserContext: (actor, work) => work({
      async $queryRaw(sql, ...args) {
        writes.push([actor, sql[0].match(/owner_(member|master)_apply/u)[1], ...args]);
        return [{ applied: true, id: "application", status: master ? "GUILD_MASTER_PENDING" : "PENDING", appliedAt: new Date() }];
      },
    }) },
  });
  const state = async (shop, userId) => {
    calls.push("state:" + shop);
    const approved = master ? { status: "APPROVED" } : null;
    const pending = { status: master ? "GUILD_MASTER_PENDING" : "PENDING" };
    return { userId, guildLevel: master ? "GUILD_MEMBER" : "NONE", makerVerification: session.pending ? pending : approved };
  };
  const page = loadWithStubs("src/app/dashboard/verification/page.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx }, "@clerk/nextjs/server": clerk,
    "next/navigation": { redirect: path => { throw new Error("redirect:" + path); } },
    "@/lib/ensureSeller": ensure, "@/lib/sanitize": sanitize, "@/components/ActionForm": { default: "action-form" },
    "@/lib/ratelimit": { safeRateLimit: async (_limit, id) => { calls.push("rate:" + id); return { success: session.allowed }; } },
    "@/lib/guildApplicationState": guildState, "@/lib/makerVerificationAccess": owner,
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerGuildDashboardState: state, sellerOwnerGuildApplicationState: state },
    "@/lib/listingOwnerAccess": { listingOwnerCounts: async () => ({ activePublicCount: 5 }) },
    "@/lib/orderEligibilityAuthority": { getSellerVerificationOrderSales: async () => 25000 },
    "@/lib/caseSellerAggregateAuthority": { getCaseSellerVerificationEligibility: async () => ({ agedUnresolvedCount: session.openCase ? 1 : 0 }) },
    "@/lib/metrics": {
      ...metrics, getFreshSellerMetrics: async () => metrics.GUILD_MASTER_REQUIREMENTS,
      calculateSellerMetrics: async id => {
        calls.push("calculate:" + id);
        return { ...metrics.GUILD_MASTER_REQUIREMENTS, activeCaseCount: session.openCase ? 1 : 0 };
      },
    },
  });
  const form = nodes(await page.default()).find(n => n.type === "action-form");
  const data = new FormData();
  const confirm = master ? "confirmStandards" : "confirmHandmade";
  assert.ok(nodes(form).some(n => n.props.name === confirm));
  data.set(master ? "craftBusiness" : "craftDescription", "Oak pieces");
  if (!master) data.set("yearsExperience", "4");
  data.set(confirm, "on");
  calls.length = 0;
  return { session, calls, writes, submit: () => form.props.action(null, data), form };
}

async function expectReload(f) {
  const result = await f.submit().catch(error => {
    assert.match(error.message, /redirect:\/dashboard\/verification/);
    return { ok: true };
  });
  assert.deepEqual(f.writes, []);
  assert.equal(result.ok, false);
  assert.match(result.error, /reload/i);
}

for (const role of ["member", "master"]) {
  const master = role === "master";
  test(`Guild ${role} rejects the previous maker's text and confirmation before looking up another account`, async () => {
    const f = await fixture(master);
    f.session.id = "maple";
    await expectReload(f);
    assert.deepEqual(f.calls, ["auth"]);
  });

  test(`Guild ${role} checks the rendered shop after rate admission and uses a single authenticated account`, async () => {
    const f = await fixture(master);
    f.session.allowed = false;
    assert.match((await f.submit()).error, /Too many applications/);
    assert.deepEqual(f.calls, ["auth", "rate:oak"]);
    f.calls.length = 0;
    f.session.allowed = true;
    f.session.shop = "changed";
    await expectReload(f);
    assert.deepEqual(f.calls, ["auth", "rate:oak", "lookup:oak", "bootstrap:changed"]);
  });

  test(`Guild ${role} retains sign-in, pending application and fresh eligibility checks`, async () => {
    const f = await fixture(master);
    f.session.id = null;
    await assert.rejects(f.submit(), /redirect:\/sign-in/);
    assert.deepEqual(f.calls, ["auth"]);
    f.session.id = "oak";
    f.session.pending = true;
    await assert.rejects(f.submit(), /redirect:\/dashboard\/verification/);
    assert.equal(f.calls.some(call => call.startsWith("calculate:")), false);
    f.session.pending = false;
    f.session.openCase = true;
    await assert.rejects(f.submit(), /redirect:\/dashboard\/verification/);
    assert.deepEqual(f.writes, []);
  });

  test(`Guild ${role} still submits the signed-in maker's own application`, async () => {
    const f = await fixture(master);
    await assert.rejects(f.submit(), /redirect:\/dashboard\/verification/);
    assert.deepEqual(f.writes, [["user-oak", role, "Oak pieces", ...(master ? [] : [4]), null, true]]);
    assert.deepEqual(f.calls, ["auth", "rate:oak", "lookup:oak", "bootstrap:shop-user-oak", "state:shop-user-oak",
      ...(master ? ["calculate:shop-user-oak"] : [])]);
    assert.equal(f.form.key, "shop-user-oak");
  });
}

async function verification(guildLevel, status, { sales = 25000, reviews = metrics.GUILD_MASTER_REQUIREMENTS.reviewCount, expired = false } = {}) {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const seller = { id: "shop", userId: "owner", guildLevel };
  const page = loadWithStubs("src/app/dashboard/verification/page.tsx", {
    "next/link": { default: "a" },
    "@/lib/ensureSeller": { ensureSeller: async () => ({ seller, me: { id: "owner", createdAt: new Date("2020-01-01") } }) },
    "@/lib/guildApplicationState": guildState,
    "@/lib/money": loadWithStubs("src/lib/money.ts"),
    "@/components/ActionForm": { default: ({ children }) => children },
    "@/lib/sellerOwnerPrivateAccess": { sellerOwnerGuildDashboardState: async () => ({
      ...seller, guildMasterReviewNotes: status === "GUILD_MASTER_REJECTED" ? null : "Previous Master review",
      makerVerification: status && { status, reviewedAt: expired ? new Date("2020-01-01") : new Date(), reviewNotes: "Previous Member review" },
    }) },
    "@/lib/listingOwnerAccess": { listingOwnerCounts: async () => ({ activePublicCount: 5 }) },
    "@/lib/orderEligibilityAuthority": { getSellerVerificationOrderSales: async () => sales },
    "@/lib/caseSellerAggregateAuthority": { getCaseSellerVerificationEligibility: async () => ({ agedUnresolvedCount: 0 }) },
    "@/lib/metrics": { ...metrics, getFreshSellerMetrics: async () => ({
      ...metrics.GUILD_MASTER_REQUIREMENTS, completedOrderCount: 12, reviewCount: reviews,
    }) },
  });
  return renderToStaticMarkup(await page.default());
}

test("a Guild Member without a usable verification record gets guidance even with passing metrics", async () => {
  for (const status of [null, "PENDING", "REJECTED", "GUILD_MASTER_APPROVED"]) {
    const html = await verification("GUILD_MEMBER", status);
    assert.match(html, /href="\/support"[^>]*>Contact support/);
    assert.doesNotMatch(html, /Apply for Guild Master Badge|badge is already active|Previous .* review/);
  }
  const low = await verification("GUILD_MEMBER", null, { reviews: 1 });
  assert.match(low, /Contact support/);
  assert.doesNotMatch(low, /to unlock/);
});

test("a maker without an active badge sees how to resolve a blocked Member application", async () => {
  for (const sales of [0, 25000]) {
    const html = await verification("NONE", "APPROVED", { sales });
    assert.match(html, /href="\/support"[^>]*>Contact support/);
    assert.doesNotMatch(html, /Apply for Guild Member Badge|to unlock|Previous .* review/);
  }
});

test("normal Guild applications retain their existing forms, review states and waiting periods", async () => {
  for (const [level, status, expected] of [
    ["NONE", null, /Apply for Guild Member Badge/],
    ["NONE", "PENDING", /Under Review/],
    ["NONE", "REJECTED", /Guild Member applications are paused until/],
    ["GUILD_MEMBER", "APPROVED", /Apply for Guild Master Badge/],
    ["GUILD_MEMBER", "GUILD_MASTER_PENDING", /application is under review/],
    ["GUILD_MEMBER", "GUILD_MASTER_REJECTED", /Guild Master applications are paused until/],
    ["GUILD_MASTER", "GUILD_MASTER_APPROVED", /Active Guild Master/],
  ]) {
    const html = await verification(level, status);
    assert.match(html, expected);
    assert.doesNotMatch(html, /Contact support/);
    if (status?.endsWith("PENDING") || status?.endsWith("REJECTED")) assert.doesNotMatch(html, /Apply for Guild/);
    if (status?.endsWith("REJECTED")) {
      assert.doesNotMatch(html, /re-?apply (when|once)/);
      assert.match(await verification(level, status, { expired: true }), /Apply for Guild/);
    }
  }
});

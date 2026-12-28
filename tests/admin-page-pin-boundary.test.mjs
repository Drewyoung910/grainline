import * as staffNavigation from "../src/lib/staffReviewNavigation.ts";
import * as staffForm from "../src/lib/staffFormText.ts";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as support from "../src/lib/supportRequest.ts";
import {
  ADMIN_PIN_COOKIE_NAME, ADMIN_PIN_MAX_AGE_SECONDS,
  createAdminPinSessionCookieValue, verifyAdminPinCookieValue,
} from "../src/lib/adminPin.ts";

// Execute the actual TypeScript modules with isolated framework/database ports.
// No application server, credentials, external provider or database is used.
function loadSubject(path, dependencies) {
  const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: path,
  });
  const fixtureModule = { exports: {} };
  const require = (name) => {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    // Unused imports may load, but using any unmodeled dependency fails loudly.
    return new Proxy({ __esModule: true }, { get(target, key) {
      if (key === "__esModule") return true;
      return () => { throw new Error(`Unexpected dependency: ${name}.${String(key)}`); };
    } });
  };
  new Function("require", "module", "exports", outputText)(require, fixtureModule, fixtureModule.exports);
  return fixtureModule.exports;
}

const identity = { userId: "staff-page-proof", sessionId: "staff-session-proof" };
const staff = { id: "local-staff-proof", role: "EMPLOYEE", banned: false, deletedAt: null };
function helperFixture({ cookie, login = identity, user = staff } = {}) {
  const calls = [];
  const client = {};
  const guard = loadSubject("src/lib/adminPageAccess.ts", {
    "@clerk/nextjs/server": { auth: async () => { calls.push("auth"); return login; } },
    "next/navigation": { redirect: (path) => { throw new Error(`redirect:${path}`); } },
    "next/headers": { cookies: async () => ({ get: (name) => {
      assert.equal(name, ADMIN_PIN_COOKIE_NAME);
      calls.push("cookie"); return cookie === undefined ? undefined : { value: cookie };
    } }) },
    "@/lib/db": { prisma: client },
    "@/lib/userIdentityAccess": { userClerkGate: async (receivedClient, clerkId) => {
      assert.equal(receivedClient, client);
      assert.equal(clerkId, login.userId);
      calls.push("current-user"); return user;
    } },
    "@/lib/adminPin": { ADMIN_PIN_COOKIE_NAME, verifyAdminPinCookieValue },
  });
  return { guard: guard.requireAdminPageAccess, calls };
}

test("page access requires a current, session-bound PIN independently of layouts", async () => {
  const valid = await createAdminPinSessionCookieValue(identity.userId, identity.sessionId);
  const wrongUser = await createAdminPinSessionCookieValue("another-staff", identity.sessionId);
  const wrongSession = await createAdminPinSessionCookieValue(identity.userId, "another-session");
  const expired = await createAdminPinSessionCookieValue(identity.userId, identity.sessionId,
    Date.now() - ADMIN_PIN_MAX_AGE_SECONDS * 1000 - 10_000);
  for (const cookie of [undefined, "", "malformed", "v1.9999999999999.invalid", wrongUser, wrongSession, expired]) {
    assert.equal(await helperFixture({ cookie }).guard(), null);
  }
  assert.equal(await helperFixture({ cookie: valid, login: { ...identity, sessionId: null } }).guard(), null);
  assert.deepEqual(await helperFixture({ cookie: valid }).guard(), staff);
  const admin = { ...staff, role: "ADMIN" };
  assert.deepEqual(await helperFixture({ cookie: valid, user: admin }).guard("ADMIN"), admin);
});

test("PIN possession never replaces authentication, current account posture or required role", async () => {
  const cookie = await createAdminPinSessionCookieValue(identity.userId, identity.sessionId);
  for (const options of [
    { login: { userId: null, sessionId: null } }, { user: null },
    { user: { ...staff, role: "USER" } },
  ]) await assert.rejects(helperFixture({ ...options, cookie }).guard(), /redirect:\//);
  await assert.rejects(
    helperFixture({ cookie, user: { ...staff, banned: true } }).guard(),
    /redirect:\/banned/,
  );
  await assert.rejects(
    helperFixture({ cookie, user: { ...staff, deletedAt: new Date() } }).guard(),
    /redirect:\/account\/deleted/,
  );
  await assert.rejects(helperFixture({ cookie }).guard("ADMIN"), /redirect:\//);
});

const pages = [
  ["balances/page.tsx", "staffMakerBalances("],
  ["orders/page.tsx", "readStaffOrderPage("],
  ["orders/[id]/page.tsx", "readStaffOrderDetail("],
  ["flagged/page.tsx", "readStaffOrderPage("],
  ["cases/page.tsx", "getStaffCaseQueue("],
  ["cases/[id]/page.tsx", "getVisibleCaseById("],
  ["blog/page.tsx", "prisma.blogPost.findMany("],
  ["broadcasts/page.tsx", "prisma.sellerBroadcast.count("],
  ["verification/page.tsx", "makerVerificationStaffPendingPage("],
  ["audit/page.tsx", "adminAuditLogStaffCount("],
  ["metrics/page.tsx", "getCachedHomepageStats("],
  ["users/page.tsx", "userStaffDirectoryCount("],
  ["users/[id]/page.tsx", "userStaffSellerTimeline("],
  ["reviews/page.tsx", "prisma.review.count("],
  ["review/page.tsx", "sellerProfileStaffListingReviewQueue("],
  ["reports/page.tsx", "userReportStaffOpenPage("],
  ["support/page.tsx", "readSupportRequestStaffState("],
];

test("support status actions repeat the PIN boundary before any mutation", async () => {
  let transitionCalls = 0;
  let revalidations = 0;
  const action = loadSubject("src/app/admin/support/actions.ts", {
    "@clerk/nextjs/server": { auth: async () => identity },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => null },
    "@/lib/ratelimit": {
      adminActionRatelimit: {},
      safeRateLimit: async () => ({ success: true }),
    },
    "@/lib/supportRequestState": { isSupportRequestStatus: () => true },
    "@/lib/supportRequest": {
      normalizeSupportRequestClosureEvidence: () => ({ ok: true, evidence: "x".repeat(40) }),
    },
    "@/lib/supportRequestAccess": {
      transitionSupportRequest: async () => { transitionCalls++; return "updated"; },
    },
    "@/lib/serverErrorLogger": { logServerError: () => {} },
    "@/lib/adminPinApi": {
      adminPinExpiredActionState: (error) => (
        error.message === "Admin PIN required" ? { ok: false, error: "PIN expired" } : null
      ),
    },
    "next/cache": { revalidatePath: () => { revalidations++; } },
  });
  assert.deepEqual(
    await action.setSupportRequestStatus("request-1", "CLOSED"),
    { ok: false, error: "PIN expired" },
  );
  assert.equal(transitionCalls, 0);
  assert.equal(revalidations, 0);
});

test("support status actions use the PIN-verified local actor for one bounded transition", async () => {
  const calls = [];
  const action = loadSubject("src/app/admin/support/actions.ts", {
    "@clerk/nextjs/server": { auth: async () => identity },
    "@/lib/adminPageAccess": { requireAdminPageAccess: async () => staff },
    "@/lib/ratelimit": {
      adminActionRatelimit: {},
      safeRateLimit: async (_limit, actorId) => {
        assert.equal(actorId, identity.userId);
        return { success: true };
      },
    },
    "@/lib/supportRequestState": { isSupportRequestStatus: () => true },
    "@/lib/staffFormText": staffForm,
    "@/lib/supportRequest": support,
    "@/lib/supportRequestAccess": {
      transitionSupportRequest: async (input) => { calls.push(input); return "updated"; },
    },
    "@/lib/serverErrorLogger": { logServerError: () => {} },
    "next/cache": { revalidatePath: (path) => calls.push(path) },
  });
  const formData = new FormData();
  const submit = () => action.setSupportRequestStatus("request-2", "CLOSED", undefined, formData);
  for (const invalid of ["📦".repeat(20), "e".repeat(4001), "e".repeat(40) + "\0", new File(["details"], "ticket")]) {
    formData.set("closureEvidence", invalid);
    assert.equal((await submit()).ok, false);
  }
  formData.set("closureEvidence", "e".repeat(40));
  formData.append("closureEvidence", "other");
  assert.equal((await submit()).ok, false);
  assert.deepEqual(calls, []);
  formData.set("closureEvidence", "e".repeat(40));
  assert.deepEqual(
    await action.setSupportRequestStatus("request-2", "CLOSED", undefined, formData),
    { ok: true },
  );
  assert.deepEqual(calls, [{
    actorUserId: staff.id,
    requestId: "request-2",
    status: "CLOSED",
    closureEvidence: "e".repeat(40),
  }, "/admin/support"]);
});

test("every sensitive admin page returns the existing challenge before its data queries", async () => {
  const PinGate = () => null;
  const inventory = readdirSync("src/app/admin", { recursive: true })
    .filter((path) => path === "page.tsx" || path.endsWith("/page.tsx")).sort();
  assert.deepEqual(inventory, ["page.tsx", ...pages.map(([path]) => path)].sort(),
    "new admin pages must have an explicitly classified data/PIN boundary");
  for (const [relative, query] of pages) {
    const path = `src/app/admin/${relative}`;
    const source = readFileSync(path, "utf8");
    const body = source.slice(source.indexOf("export default async function"));
    assert.match(body, /const staff = await requireAdminPageAccess\((?:"ADMIN")?\);/u, path);
    const challenge = body.indexOf("if (!staff) return <AdminPinGate />;");
    assert.ok(challenge >= 0 && challenge < body.indexOf(query), `${path}: challenge precedes data`);
    let guarded = 0;
    const Page = loadSubject(path, {
      "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
      "@/lib/adminPageAccess": { requireAdminPageAccess: async (role) => {
        assert.equal(role, ["audit/page.tsx", "metrics/page.tsx", "users/page.tsx", "users/[id]/page.tsx"].includes(relative) ? "ADMIN" : undefined);
        guarded++; return null;
      } },
      "@/components/AdminPinGate": { __esModule: true, default: PinGate },
    }).default;
    const result = await Page({ params: Promise.resolve({ id: "order-proof" }), searchParams: Promise.resolve({}) });
    assert.equal(guarded, 1, path);
    assert.equal(result.type, PinGate, path);
  }
});

test("verified staff still reach the same Order authorities with the local actor and staff client", async () => {
  const cookie = await createAdminPinSessionCookieValue(identity.userId, identity.sessionId);
  const client = {};
  for (const relative of ["orders/page.tsx", "flagged/page.tsx", "orders/[id]/page.tsx"]) {
    const calls = [];
    const Page = loadSubject(`src/app/admin/${relative}`, {
      "@/lib/adminPageAccess": { requireAdminPageAccess: helperFixture({ cookie }).guard },
      "@/lib/staffReviewNavigation": staffNavigation,
      "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => client },
      "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
      "@/lib/orderStaffReadAuthority": {
        readStaffOrderPage: async (...args) => { calls.push(args); return null; },
        readStaffOrderDetail: async (...args) => { calls.push(args); return null; },
      },
      "next/navigation": { notFound: () => { throw new Error("controlled-order-not-found"); } },
    }).default;
    await assert.rejects(Page({ params: Promise.resolve({ id: "order-proof" }), searchParams: Promise.resolve({}) }),
      /controlled-order-not-found/u);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], staff.id);
    assert.equal(calls[0].at(-1), client);
    assert.equal(calls[0][1], relative === "orders/[id]/page.tsx" ? "order-proof"
      : relative === "flagged/page.tsx" ? "REVIEW_NEEDED" : "ALL");
  }
});

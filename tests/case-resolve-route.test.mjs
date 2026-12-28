import assert from "node:assert/strict";
import test from "node:test";
import * as zod from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as sql from "../src/lib/prismaRawSqlError.ts";
import * as request from "../src/lib/requestBody.ts";
import * as state from "../src/lib/refundRouteState.ts";
import * as status from "../src/lib/httpStatus.ts";

const refusal = code => ({ name: "PrismaClientKnownRequestError", code: "P2010", clientVersion: "test", meta: { code } });
const fail = error => { throw error; };
const unclear = Object.assign(new Error("two refunds found"), { unclear: true });
const claim = (extra = {}) => ({ caseId: "one", orderId: "order", claimId: "claim", resolution: "REFUND_FULL", action: "prepared", status: "PROVIDER_PENDING", ...extra });
const refund = { primaryRefundId: "re_1", refundIds: ["re_1"], refundStatuses: ["succeeded"],
  accountingEvidence: { transferReversalId: "trr_1", transferReversalAmountCents: 9500 },
  requiresManualTransferReconciliation: false, requiresManualFollowUp: true };
const evidence = { primaryRefundId: "re_1", refundIds: ["re_1"], refundStatuses: ["succeeded"], transferReversalId: "trr_1",
  transferReversalAmountCents: 9500, requiresManualTransferReconciliation: false, requiresManualFollowUp: true };

// The real route. Each step is recorded; a step's own reply can be replaced.
function resolve({ steps = {}, me = { id: "actor", role: "ADMIN" }, signedIn = true, origin = null, pin = null, allowed = true } = {}) {
  const seen = [], alerts = [];
  const step = (name, reply) => async (...args) => {
    seen.push([name, args]);
    return steps[name] ? steps[name](...args) : reply(...args);
  };
  const { POST } = loadWithStubs("src/app/api/cases/[id]/resolve/route.ts", {
    zod, "@clerk/nextjs/server": { auth: async () => signedIn ? { userId: "clerk", sessionId: "s" } : {} },
    "@sentry/nextjs": { captureException: (_, { tags }) => alerts.push(tags.source) },
    "@/lib/serverErrorLogger": { logServerError: (_, { source }) => alerts.push(source) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => me instanceof Error ? fail(me) : me },
    "@/lib/apiAccountAccess": { accountAccessErrorResponse: e => e.banned ? Response.json({}, { status: 403 }) : null },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => origin },
    "@/lib/adminPinApi": { requireStaffAdminPinForApi: async () => pin },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: allowed }), rateLimitResponse: () => Response.json({}, { status: 429 }) },
    "@/lib/privateResponse": { privateJson: (body, init) => Response.json(body, init), privateResponse: r => r },
    "@/lib/requestBody": request, "@/lib/httpStatus": status, "@/lib/prismaRawSqlError": sql, "@/lib/refundRouteState": state,
    "@/lib/orderLegacyRefundLockAuthority": { releaseCaseLegacyRefundLock: step("release", () => {}) },
    "@/lib/caseRefundProviderReconciliation": {
      isCaseRefundProviderReconciliationRequiredError: e => e.unclear === true,
      resolveCaseRefundProviderOutcome: step("stripe", (_, prepared) => ({ prepared: { ...prepared, checked: true }, providerResult: refund })),
    },
    "@/lib/caseStaffResolutionAuthority": {
      prepareCaseStaffResolution: step("prepare", input => claim({ resolution: input.resolution, ...(input.resolution === "DISMISSED" && { status: "LOCAL_READY" }) })),
      loadCaseStaffResolutionProviderRecovery: step("reload", input => claim({ resolution: input.resolution, action: "recovery_required" })),
      recordAmbiguousCaseStaffResolutionProvider: step("mark unclear", () => {}),
      recordCaseStaffResolutionProvider: step("record", () => {}),
    },
    "@/lib/caseStaffResolutionFinalization": { finalizeCaseStaffResolutionWithSideEffects: step("finish", (_, prepared) => ({
      caseId: "one", orderId: "order", resolution: prepared.resolution, stockStatusRestoredCount: 0 })) },
    "@/lib/searchCache": { revalidateListingSearchCaches: () => seen.push(["listings"]), revalidateFeaturedMakerCaches: () => seen.push(["featured"]) },
  });
  return {
    seen, alerts, names: () => seen.map(([name]) => name), at: name => seen.find(([n]) => n === name)[1],
    async post(body = { resolution: "REFUND_FULL" }) {
      const reply = await POST(new Request("https://example.invalid", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
        { params: Promise.resolve({ id: "one" }) });
      return { status: reply.status, retryAfter: reply.headers.get("Retry-After"), body: await reply.json() };
    },
  };
}

test("a full refund runs each step once, in order, and keeps Stripe's evidence", async () => {
  const c = resolve();
  assert.deepEqual(await c.post(), { status: 200, retryAfter: null, body: { ok: true, caseId: "one", orderId: "order", resolution: "REFUND_FULL" } });
  assert.deepEqual(c.names(), ["release", "prepare", "stripe", "record", "finish"]);
  assert.deepEqual(c.at("prepare"), [{ actorUserId: "actor", caseId: "one", resolution: "REFUND_FULL", partialRefundAmountCents: null, stockRestoreDecision: [] }]);
  assert.deepEqual(c.at("record")[2], evidence);
  // Later steps use the claim as it stood after the Stripe check, not before.
  assert.equal(c.at("record")[1].checked, true);
  assert.equal(c.at("finish")[1].checked, true);
});

test("a partial refund passes its amount and stock choice; other outcomes never do", async () => {
  const partial = resolve();
  const restoreStock = [{ listingId: "bench", quantity: 2 }];
  assert.equal((await partial.post({ resolution: "REFUND_PARTIAL", refundAmountCents: 300, restoreStock })).status, 200);
  assert.deepEqual([partial.at("prepare")[0].partialRefundAmountCents, partial.at("prepare")[0].stockRestoreDecision], [300, restoreStock]);
  const full = resolve();
  await full.post({ resolution: "REFUND_FULL", refundAmountCents: 300 });
  assert.equal(full.at("prepare")[0].partialRefundAmountCents, null);
  const dismissed = resolve();
  assert.equal((await dismissed.post({ resolution: "DISMISSED" })).status, 200);
  assert.deepEqual(dismissed.names(), ["release", "prepare", "finish"]);
});

test("the listing pages refresh only when stock came back", async () => {
  const c = resolve({ steps: { finish: () => ({ caseId: "one", orderId: "order", resolution: "REFUND_FULL", stockStatusRestoredCount: 1 }) } });
  await c.post();
  assert.deepEqual(c.names().slice(-2), ["listings", "featured"]);
});

test("bad requests and people without access never reach the refund", async () => {
  for (const [options, expected] of [
    [{ origin: "https://evil.test" }, 403], [{ signedIn: false }, 401], [{ me: { id: "u", role: "USER" } }, 403],
    [{ me: Object.assign(new Error("x"), { banned: true }) }, 403], [{ pin: Response.json({}, { status: 403 }) }, 403], [{ allowed: false }, 429],
  ]) {
    const c = resolve(options);
    assert.equal((await c.post()).status, expected, JSON.stringify(options));
    assert.deepEqual(c.seen, []);
  }
  assert.equal((await resolve({ me: { id: "e", role: "EMPLOYEE" } }).post()).status, 200);
  for (const [body, expected] of [
    ["{", 400], [{}, 400], [{ resolution: "REFUND_PARTIAL" }, 400], [{ resolution: "REFUND_PARTIAL", refundAmountCents: 0 }, 400],
    [{ resolution: "REFUND_FULL", restoreStock: [{ listingId: "a", quantity: 1 }] }, 400], [{ resolution: "DISMISSED", restoreStock: [{ listingId: "a", quantity: 1 }] }, 400],
    [JSON.stringify({ resolution: "DISMISSED", pad: "x".repeat(25_000) }), 413],
  ]) {
    const c = resolve();
    assert.equal((await c.post(body)).status, expected, JSON.stringify(body).slice(0, 60));
    assert.deepEqual(c.seen, []);
  }
});

test("a lost Stripe reply asks for a retry and never finishes the Case", async () => {
  const c = resolve({ steps: { stripe: () => fail(new Error("socket hang up")) } });
  const reply = await c.post();
  assert.deepEqual([reply.status, reply.retryAfter], [503, "30"]);
  assert.match(reply.body.error, /will not be duplicated/);
  assert.deepEqual(c.names(), ["release", "prepare", "stripe"]);
  assert.deepEqual(c.alerts, ["case_refund_provider_retryable"]);
});

test("unclear Stripe evidence is held for an administrator, never finished", async () => {
  const c = resolve({ steps: { stripe: () => fail(unclear) } });
  assert.equal((await c.post()).status, 409);
  assert.deepEqual(c.names(), ["release", "prepare", "stripe", "mark unclear"]);
  assert.deepEqual(c.at("mark unclear"), ["actor", claim()]);

  const unsaved = resolve({ steps: { stripe: () => fail(unclear), "mark unclear": () => fail(new Error("database")) } });
  assert.equal((await unsaved.post()).status, 500);
  assert.deepEqual(unsaved.alerts, ["case_refund_ambiguous_record_failed", "case_resolve_route"]);

  // Already waiting for reconciliation: keep it as it is.
  const waiting = resolve({ steps: { prepare: () => claim({ status: "RECONCILIATION_REQUIRED" }), stripe: () => fail(unclear) } });
  assert.equal((await waiting.post()).status, 409);
  assert.deepEqual(waiting.names(), ["release", "prepare", "stripe"]);
});

test("an administrator taking over another's refund marks it unclear only once it is theirs", async () => {
  const taken = { prepare: () => fail(refusal("23505")), stripe: () => fail(unclear) };
  const theirs = resolve({ steps: { ...taken, reload: () => claim({ action: theirs.names().filter(n => n === "reload").length === 1 ? "recovery_required" : "replay" }) } });
  assert.equal((await theirs.post()).status, 409);
  assert.deepEqual(theirs.names(), ["release", "prepare", "reload", "stripe", "reload", "mark unclear"]);
  assert.equal(theirs.at("mark unclear")[1].action, "replay");
  // Still someone else's: leave it alone.
  const notTheirs = resolve({ steps: taken });
  assert.equal((await notTheirs.post()).status, 409);
  assert.deepEqual(notTheirs.names(), ["release", "prepare", "reload", "stripe", "reload"]);

  // The second look asks about the same outcome and amount as the first.
  const partial = resolve({ steps: taken });
  await partial.post({ resolution: "REFUND_PARTIAL", refundAmountCents: 300 });
  const looks = partial.seen.filter(([n]) => n === "reload").map(([, args]) => args[0]);
  assert.deepEqual(looks.map(l => [l.resolution, l.partialRefundAmountCents]), [["REFUND_PARTIAL", 300], ["REFUND_PARTIAL", 300]]);

  for (const [code, expected, message] of [["40001", 409, /requires staff reconciliation/], ["42501", 403, /authority changed/], ["22P02", 500, /Server error/]]) {
    let loads = 0;
    const c = resolve({ steps: { ...taken, reload: () => ++loads === 1 ? claim({ action: "recovery_required" }) : fail(refusal(code)) } });
    const reply = await c.post();
    assert.equal(reply.status, expected, code);
    assert.match(reply.body.error, message);
    assert.ok(!c.names().includes("mark unclear"));
  }
});

test("taking over passes the partial amount, and a failed takeover stops before Stripe", async () => {
  const c = resolve({ steps: { prepare: () => fail(refusal("23505")) } });
  assert.equal((await c.post({ resolution: "REFUND_PARTIAL", refundAmountCents: 300 })).status, 200);
  assert.deepEqual(c.at("reload"), [{ actorUserId: "actor", caseId: "one", resolution: "REFUND_PARTIAL", partialRefundAmountCents: 300 }]);
  assert.deepEqual(c.names(), ["release", "prepare", "reload", "stripe", "record", "finish"]);
  for (const [error, expected] of [[refusal("23503"), 404], [refusal("22023"), 400], [refusal("23514"), 409], [new Error("x"), 500]]) {
    const stopped = resolve({ steps: { prepare: () => fail(refusal("23505")), reload: () => fail(error) } });
    assert.equal((await stopped.post()).status, expected);
    assert.deepEqual(stopped.names(), ["release", "prepare", "reload"]);
  }
});

test("a refund Stripe already made is finished without asking Stripe again", async () => {
  const recorded = resolve({ steps: { prepare: () => claim({ status: "PROVIDER_RECORDED", action: "replay" }) } });
  assert.equal((await recorded.post()).status, 200);
  assert.deepEqual(recorded.names(), ["release", "prepare", "finish"]);
  // Unless an administrator is recovering it: then Stripe is checked first.
  const recovering = resolve({ steps: { prepare: () => claim({ status: "PROVIDER_RECORDED", action: "recovery_required" }) } });
  assert.equal((await recovering.post()).status, 200);
  assert.deepEqual(recovering.names(), ["release", "prepare", "stripe", "record", "finish"]);
  // A dismissal claim must never reach Stripe through a refund request.
  const mixed = resolve({ steps: { prepare: () => claim({ resolution: "DISMISSED" }) } });
  assert.equal((await mixed.post()).status, 500);
  assert.deepEqual(mixed.names(), ["release", "prepare"]);
});

test("a refund that cannot be recorded or finished says so and stays open", async () => {
  for (const [name, error, expected] of [
    ["record", refusal("23514"), 409], ["record", new Error("x"), 500], ["finish", refusal("40001"), 409],
    ["finish", refusal("42501"), 403], ["finish", refusal("22P02"), 500], ["prepare", refusal("23503"), 404],
    ["prepare", refusal("22023"), 400], ["finish", refusal("22023"), 409], ["finish", refusal("23503"), 409], ["finish", refusal("23505"), 409], ["prepare", new Error("x"), 500], ["release", refusal("42501"), 403],
  ]) {
    const c = resolve({ steps: { [name]: () => fail(error) } });
    const reply = await c.post();
    assert.equal(reply.status, expected, name + " " + error.meta?.code);
    assert.equal(reply.body.ok, undefined);
    assert.equal(c.names().at(-1), name);
    if (name === "record") assert.equal(c.alerts[0], "case_refund_provider_record_failed");
  }
});

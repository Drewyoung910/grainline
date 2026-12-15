// Run once after apply-ci-chain on an empty, marked PostgreSQL 17 lab.
// With --with-refunds use a fresh full chain marked refund_ordering.
// With --held start on a fresh marked lab instead. Rebuild the release baseline there.
// No Shippo or Stripe calls. Two independent app sessions use the real
// wrappers and Prisma SQL parameters on the same contested order.
import * as staffForm from "../../src/lib/staffFormText.ts";
import ts from "typescript";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { z } from "zod";
import * as responses from "../../src/lib/privateResponse.ts";
import * as http from "../../src/lib/httpStatus.ts";
import * as body from "../../src/lib/requestBody.ts";
import * as shipping from "../../src/lib/shippingQuoteState.ts";
import pg from "pg";
import { packageSwitches } from "../../src/lib/packageStage.mjs";
import { verifyRefundReadiness } from "../../scripts/refund-runtime-readiness.mjs";
import { verifyPackageReadiness, verifyShippingReadiness } from "../../scripts/private-table-preparation-runtime-readiness.mjs";
import { correctionClient, correctionInventory } from "../../tests/helpers/postage-corrections.mjs";
import { inspectOrderLabelClaim, runOrderLabelAmbiguousReconciliation } from "../../scripts/order-label-ambiguous-reconciliation-operator.mjs";
import { provePaidCartRemainder } from "./prove-paid-cart-remainder.mjs";
import { CART_MIGRATION, REFUND_MIGRATION as refundMigration, inspectPackageRelease, CASE_MIGRATION, PACKAGE_MIGRATION, PACKAGE_SHA } from "../../scripts/order-package-release.mjs";
import { deployReviewedTarget } from "../../scripts/order-package-deploy.mjs";
import { EXPECTED_SOURCE_COUNT, HELD_MIGRATIONS } from "../../scripts/usability-read-projections-production-inspect.mjs";
import { auditLiveDatabase, deriveGrantInventory } from "../../scripts/audit-runtime-db-grants.mjs";
import { createPostgresAdapter } from "./postgres/adapter.mjs";
import { createCiRoleScriptCallbacks } from "./scenarios/ci-role-scripts.mjs";
import { applyFullMigrationChain, findRepositoryRoot, listMigrationArtifacts, sha256 } from "./scenarios/migration-chain.mjs";
import { assertDisposablePostgresTarget } from "./postgres/adapter.mjs";
import { loadWithStubs } from "../../tests/helpers/load-with-stubs.mjs";
import { workshopPayment, ordersAwaitingFulfillment } from "../../src/lib/workshopQueue.ts";
import * as context from "../../src/lib/dbUserContextState.ts";
import * as money from "../../src/lib/money.ts";
import * as length from "../../src/lib/textLength.ts";

const target = assertDisposablePostgresTarget(process.env.DATABASE_FULL_CHAIN_PROOF_DATABASE_URL,
  undefined, { expectedMajor: "17" });
assert.equal(target.host, "127.0.0.1:55191");
assert.equal(target.search, "?sslmode=disable");
const owner = new pg.Client({ connectionString: target.href });
const app = new URL(target);
app.username = "grainline_app_runtime";
app.password = randomUUID();
const imports = { "@prisma/client": { Prisma }, "@/lib/dbUserContextState": context,
  "@/lib/money": money, "@/lib/textLength": length };
const labels = loadWithStubs("src/lib/orderLabelAuthority.ts", {
  ...imports, "@/lib/shipping-token": { PACKAGE_FULFILLMENT: true },
});
const legacyLabels = loadWithStubs("src/lib/orderLabelAuthority.ts", {
  ...imports, "@/lib/shipping-token": { PACKAGE_FULFILLMENT: false },
});
const participant = loadWithStubs("src/lib/orderParticipantDetailAuthority.ts", {
  ...imports, "@/lib/shipping-token": { PACKAGE_FULFILLMENT: true },
  "@/lib/orderLabelAuthority": labels,
  "@/lib/orderParticipantDetailState": await import("../../src/lib/orderParticipantDetailState.ts"),
});
async function orderPackages(actor, order, client) {
  const { rows: [{ result }] } = await client.db.query(
    "SELECT public.grainline_order_packages($1,$2) AS result", [actor, order]);
  return result === null ? [] : labels.parseOrderShipping(result).packages;
}
const saleHeld = async (client, order) => (await participant.readSellerOrderDetail("maker", order, client)).labelHeld;
const summaries = loadWithStubs("src/lib/orderParticipantReadAuthority.ts", {
  ...imports, "@/lib/orderLabelAuthority": legacyLabels,
  "@/lib/orderParticipantReadState": await import("../../src/lib/orderParticipantReadState.ts"),
});
async function assertPostageQueue(client, orderId, held, underReview = false) {
  for (const page of [summaries.readSellerOrderSummaryPage, summaries.readSellerOrderGroupPage]) {
    const { rows } = await page({ actorUserId: "maker", group: "TO_SHIP", limit: 50 }, client);
    const row = rows.find(entry => entry.id === orderId);
    assert.ok(row, "pending order remains available in sales history");
    assert.equal(row.handoffHold, held ? "POSTAGE" : null, "postage hold in " + page.name);
    assert.equal(row.reviewNeeded, underReview);
    assert.equal(ordersAwaitingFulfillment([row], new Map()).length, held || underReview ? 0 : 1);
    const status = held ? "Checking postage" : underReview ? "Order under review" : "To prepare";
    assert.equal(workshopPayment(row).statusLabel, status);
  }
}
const manual = loadWithStubs("src/lib/orderFulfillmentAuthority.ts", imports);
const connections = [];
async function connect() {
  const db = new pg.Client({ connectionString: app.href, statement_timeout: 10000 });
  await db.connect();
  connections.push(db);
  const [info] = (await db.query(`SELECT session_user,
    has_table_privilege(current_user,'public."Order"','SELECT') AS reads,
    has_table_privilege(current_user,'public."Order"','UPDATE') AS writes`)).rows;
  assert.deepEqual(info, { session_user: app.username, reads: false, writes: false });
  return { db, $queryRaw: async query => (await db.query(query.text, query.values)).rows };
}

async function buildGate(client) {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await verifyShippingReadiness(client, "ci");
  } finally {
    await client.query("ROLLBACK");
  }
}

async function verifyStaffReviewUpgrade(staff) {
  const review = async () => (await owner.query(`SELECT "reviewNeeded","reviewNote",xmin::text
    FROM public."Order" WHERE id='oldreview'`)).rows[0];
  const readVersion = async () => (await staff.query(
    "SELECT public.grainline_order_staff_review_version('agent','oldreview') AS v")).rows[0].v;
  const dismiss = async version => (await staff.query(
    "SELECT public.grainline_order_staff_mark_reviewed_v2('agent','oldreview',$1) AS result", [version])).rows[0].result;
  const initial = await review();
  assert.equal(initial.reviewNeeded, true);
  assert.equal(initial.reviewNote, "original");
  await assert.rejects(staff.query("SELECT public.grainline_order_staff_mark_reviewed('agent','oldreview')"), { code: "42501" });
  assert.deepEqual(await review(), initial);
  const stale = await readVersion();
  assert.match(stale, /^[a-f0-9]{64}$/);
  await owner.query(`UPDATE public."Order" SET "reviewNote"='new evidence' WHERE id='oldreview'`);
  assert.equal(await dismiss(stale), "stale");
  assert.equal((await review()).reviewNeeded, true);
  const current = await readVersion();
  assert.notEqual(stale, current);
  assert.equal(await dismiss(current), "updated");
  assert.equal(await dismiss(current), "unchanged");
  assert.equal((await review()).reviewNeeded, false);
  assert.equal((await review()).reviewNote, "new evidence");
  const entries = await owner.query(`SELECT metadata->>'reviewVersion' AS version FROM public."AdminAuditLog"
    WHERE "targetId"='oldreview' AND action='MARK_ORDER_REVIEWED' AND "adminId"='agent'`);
  assert.deepEqual(entries.rows, [{version: current}]);
  console.log("PG17 legacy staff review held, stale review refused and current evidence acknowledged once");
}

const receiptDigest = id => createHash("sha256").update(id).digest("hex");

async function challengePostage(client, {orderId,packageId,reason,cents,refs,reversedCents,creditedCents}) {
  return (await client.query("SELECT public.grainline_postage_challenge($1,$2,$3,$4,$5,$6,$7) AS result",
    [orderId,packageId,reason,cents,refs,reversedCents ?? null,creditedCents ?? null])).rows[0].result;
}

async function saveCorrections(client, order, transfer, charge, rows) {
  return (await client.query("SELECT public.grainline_postage_record_corrections($1,$2,$3,$4) AS result",
    [order,transfer,charge,rows])).rows[0].result;
}

async function proveLargeCorrectionInventory() {
  const { recordPostageCorrections } = await import("../../src/lib/postageProvider.ts");
  for (const size of [101,200,4950]) {
    const all = size === 200;
    const {input, records} = correctionInventory(size, all ? Array.from({length:size},(_,i)=>i+1) : [1,size]);
    const {orderId,transferId,chargeId} = input;
    await owner.query("BEGIN");
    try {
      // At the cart limit reverse every repayment. At other sizes test a
      // sparse correction across the first and last archived receipt.
      await owner.query(`UPDATE public."Order" SET "reviewNeeded"=true,"stripeTransferId"=$2
        WHERE id=$1 AND "stripeChargeId"=$3`, [orderId,transferId,chargeId]);
      await owner.query(`INSERT INTO public."PostageEvidence"
        (parcel,"orderId","voidedAt",cents,currency,purchase,deduction,transfer,charge,refund,credit,repayment,
         "matchedAt","challengedAt",challenge,"reversedCents")
        SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,$1,now(),100,'usd',
          sha256(('inventoryPurchase'||i)::bytea),sha256(('trr_deduct'||i)::bytea),sha256(convert_to($2,'UTF8')),
          sha256(convert_to($3,'UTF8')),sha256(('inventoryRefund'||i)::bytea),sha256(('inventoryCredit'||i)::bytea),
          sha256(('tr_repay'||i)::bytea),now(),CASE WHEN $5::boolean OR i IN (1,$4) THEN now() END,
          CASE WHEN $5::boolean OR i IN (1,$4) THEN 'repayment_changed' END,CASE WHEN $5::boolean OR i IN (1,$4) THEN 25 ELSE 0 END
        FROM generate_series(1,$4::integer) i`,[orderId,transferId,chargeId,size,all]);
      const save = rows => saveCorrections(owner,orderId,transferId,chargeId,rows);
      const readBack = async () => (await owner.query(`SELECT count(*)::int AS changed FROM public."PostageEvidence"
        WHERE "orderId"=$1 AND correction IS NOT NULL`,[orderId])).rows[0].changed;
      const {source,requests} = correctionClient(records);
      const write = () => recordPostageCorrections(input,source,saveCorrections.bind(null,owner));
      const rows = Object.fromEntries(input.labels.map(({packageId,cents,reversalId,repaymentId}) =>
        [packageId,{cents,reversalId,repaymentId,reversedCents:0}]));
      for (const {packageId,...correction} of input.corrections) Object.assign(rows[packageId],correction);
      const last = input.labels.at(-1).packageId;
      const incomplete = {...rows};
      delete incomplete[last];
      assert.equal(await save(incomplete),"conflict");
      assert.equal(await save({...rows,[last]:{...rows[last],reversedCents:24}}),"conflict");
      assert.equal(await save({...rows,[last]:{...rows[last],correctionId:input.corrections[0].correctionId}}),"conflict");
      assert.equal(await save({...rows,extra:{}}),"conflict");
      if (all) {
        const interrupted = correctionClient(records,(page,_,i) => i===7
          ? Response.json({error:{message:"lost final page"}},{status:503}) : page);
        assert.equal(await recordPostageCorrections(input,interrupted.source,saveCorrections.bind(null,owner)),"unavailable");
        assert.equal(interrupted.requests.length,7);
      }
      assert.equal(await readBack(),0);
      assert.equal(await write(),"recorded");
      if (all) assert.equal(requests.length,7);
      assert.equal(await write(),"replay");
      assert.equal(await readBack(),input.corrections.length);
      assert.equal((await owner.query('SELECT "reviewNeeded" FROM public."Order" WHERE id=$1',[orderId])).rows[0].reviewNeeded,true);
    } finally {
      await owner.query("ROLLBACK");
    }
  }
  console.log("PG17 complete 101, 200 and 4950 receipt comparisons, late conflicts, holds and replay passed");
}

async function provePostageRecords(app, staff, staffUrl, order, snapshot) {
  const { labels, credits, repayments, transferId } = snapshot;
  await owner.query(readFileSync(join(findRepositoryRoot(), "docs/rls-drafts/postage-evidence.sql"), "utf8"));
  await owner.query(`INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
    SELECT id,id,id||'@example.test','Fixture','ADMIN',false,now(),now() FROM (VALUES ('checker'),('otherchecker')) x(id)`);
  const peer = new pg.Client({ connectionString: staffUrl.href });
  await peer.connect();
  connections.push(peer);
  const review = async (index, seen = null, actor = "checker", client = staff, targetOrder = order,
    credit = credits[index].id, repayment = repayments[index].id) =>
    (await client.query("SELECT public.grainline_postage_review($1,$2,$3,$4,$5,$6) AS view",
      [actor,targetOrder,labels[index].packageId,seen,seen && receiptDigest(credit),seen && receiptDigest(repayment)])).rows[0].view;
  const resolve = async (index, sibling = index, client = owner) =>
    (await client.query("SELECT * FROM public.grainline_postage_resolve($1,$2)",
      [labels[index].transactionId, labels[sibling].reversalId])).rows;
  assert.deepEqual(await resolve(0,1), []);
  assert.deepEqual(await resolve(0), [{ orderId:order, packageId:labels[0].packageId,
    transferId, chargeId:"ch_proof", cents:6100, currency:"usd" }]);
  const record = async (index, patch = {}, client = owner) => {
    const item = { ...labels[index], transferId, chargeId:"ch_proof", credit: credits[index].id, repayment: repayments[index].id, refund:"refund"+index, order, ...patch };
    return (await client.query("SELECT public.grainline_postage_record_pair($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result",
      [item.order,item.packageId,item.transactionId,item.reversalId,item.transferId,item.chargeId,item.cents,item.currency,
        item.credit,item.repayment,item.refund])).rows[0].result;
  };
  const challenge = (reason, reference, client = owner, amount = null) =>
    challengePostage(client,{orderId:order,packageId:labels[0].packageId,cents:labels[0].cents,
      reason,reversedCents:amount,creditedCents:reason==="credit_changed"?0:null,refs:reason==="credit_changed"
        ? {creditId:reference,transactionId:labels[0].transactionId,refundId:"refund0"}
        : {repaymentId:reference,transferId,chargeId:"ch_proof",reversalId:labels[0].reversalId}});
  for (const client of [app,staff]) {
    await assert.rejects(challenge("credit_changed", credits[0].id, client), {code:"42501"});
    const rights = await client.query(`SELECT privilege FROM unnest(ARRAY[
      'SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'
    ]) privilege WHERE has_table_privilege(current_user,'public."PostageEvidence"',privilege)`);
    assert.deepEqual(rights.rows, []);
    await assert.rejects(client.query('SELECT * FROM public.grainline_postage_bindings'), {code:"42501"});
    await assert.rejects(client.query('SELECT * FROM public."PostageEvidence"'), {code:"42501"});
    await assert.rejects(client.query('DELETE FROM public."PostageEvidence"'), {code:"42501"});
    await assert.rejects(resolve(0,0,client), {code:"42501"});
    await assert.rejects(record(0,{},client), {code:"42501"});
  }
  await assert.rejects(review(0,null,"checker",app), {code:"42501"});
  await assert.rejects(review(0,null,"agent"), {code:"42501"});
  assert.deepEqual(await review(0,null,"checker",staff,"oldreview"), {state:"unavailable"});
  assert.deepEqual(await review(0), {state:"pending"});
  for (const patch of [{chargeId:null},{chargeId:"ch_other"},{cents:6099},{currency:"eur"},{credit:null},{credit:labels[0].transactionId},{transferId:"other"},
    {transactionId:labels[1].transactionId},{reversalId:labels[1].reversalId},{repayment:transferId}]) {
    assert.equal(await record(0,patch), "conflict");
  }
  assert.equal(await record(0), "recorded");
  assert.equal(await record(0), "replay");
  assert.equal(await challenge("credit_changed",credits[1].id), "conflict");
  assert.equal(await challenge("repayment_changed",credits[0].id), "conflict");
  assert.equal(await record(1,{refund:"refund0"}), "conflict");
  assert.equal(await record(1,{credit:credits[0].id}), "conflict");
  assert.equal(await record(1,{repayment:repayments[0].id}), "conflict");
  assert.deepEqual(await review(1), {state:"pending"});
  assert.equal(await record(1), "recorded");
  const preview = await review(0);
  assert.match(preview.version,/^[a-f0-9]{64}$/);
  assert.deepEqual(preview, {state:"matched", cents:6100, currency:"usd", version:preview.version});
  assert.equal((await review(0,preview.version,"otherchecker")).state,"stale");
  assert.equal((await review(1,preview.version)).state,"stale");
  await owner.query(`UPDATE public."User" SET banned=true WHERE id='checker'`);
  await assert.rejects(review(0,preview.version), {code:"42501"});
  await owner.query(`UPDATE public."User" SET banned=false WHERE id='checker'`);
  await owner.query('UPDATE public."Order" SET "reviewNeeded"=true WHERE id=$1',[order]);
  assert.equal((await review(0,preview.version)).state,"stale");
  const fresh = await review(0);
  for (const [credit,repayment] of [[0,1],[1,0],[1,1]]) {
    assert.deepEqual(await review(0,fresh.version,"checker",staff,order,credits[credit].id,repayments[repayment].id),
      {state:"mismatch"});
  }
  assert.deepEqual((await staff.query("SELECT public.grainline_postage_review($1,$2,$3,$4) AS view",
    ["checker",order,labels[0].packageId,fresh.version])).rows[0].view,{state:"mismatch"});
  assert.deepEqual(await review(0),fresh);
  const results = await Promise.all([staff,peer].map(client => review(0,fresh.version,"checker",client)));
  assert.deepEqual(results.map(r=>r.state).sort(),["acknowledged","recorded"]);
  const audits = async () => (await owner.query(`SELECT metadata FROM public."AdminAuditLog"
    WHERE action='ACKNOWLEDGE_POSTAGE_PAIR' AND "targetId"=$1`,[order])).rows;
  assert.deepEqual(await audits(), [{metadata:{packageId:labels[0].packageId,version:fresh.version,cents:6100}}]);
  const second = await review(1);
  await owner.query(`ALTER TABLE public."AdminAuditLog" ADD CONSTRAINT lab_refuse_audit
    CHECK (action<>'ACKNOWLEDGE_POSTAGE_PAIR') NOT VALID`);
  try {
    await assert.rejects(review(1,second.version),{code:"23514"});
    assert.deepEqual(await review(1),second);
  } finally {
    await owner.query('ALTER TABLE public."AdminAuditLog" DROP CONSTRAINT lab_refuse_audit');
  }
  assert.equal((await review(1,second.version)).state,"recorded");
  assert.equal((await audits()).length,2);
  assert.deepEqual((await staff.query("SELECT public.grainline_postage_close('checker',$1) AS state",
    [order])).rows[0].state,{state:"held"});
  for (const invalid of [null,0,-1,6101]) {
    assert.equal(await challenge("repayment_changed",repayments[0].id,owner,invalid),"conflict");
  }
  assert.equal(await challenge("credit_changed",credits[0].id,owner,1),"conflict");
  assert.equal(await challenge("repayment_changed",repayments[0].id,owner,250),"challenged");
  assert.equal(await record(0,{refund:"changed"}),"challenged");
  assert.equal(await challenge("credit_changed",credits[0].id), "challenged");
  assert.equal(await record(0), "challenged");
  assert.equal(await record(1,{refund:"revised"}), "challenged");
  assert.equal(await record(1,{credit:"different"}), "challenged");
  assert.equal(await record(1), "challenged");
  assert.deepEqual(await resolve(0), []);
  assert.deepEqual(await review(0), {state:"challenged"});
  assert.deepEqual(await review(1,second.version), {state:"challenged"});
  assert.equal((await audits()).length,2);
  assert.deepEqual((await owner.query(`SELECT challenge,"reversedCents","pairChanged","creditChanged" FROM public."PostageEvidence"
    WHERE "orderId"=$1 ORDER BY "reversedCents"`, [order])).rows,
    [{challenge:"different_pair",reversedCents:0,pairChanged:true,creditChanged:false},
      {challenge:"repayment_changed",reversedCents:250,pairChanged:true,creditChanged:true}]);
  console.log("PG17 postage receipts bound to separate boxes, stale and duplicate acknowledgments and audit rollback passed");
}

// Load the actual local anonymization path. Fail on unrecognized dependencies
// instead of silently replacing a database operation with a no-op.
function deletionService(prisma, effects, failures) {
  const locks = new Map();
  const modules = new Map(Object.entries({
    "@/lib/db": { prisma },
    "@/lib/accountDeletionSideEffectDb": { getAccountDeletionSideEffectClient: () => effects },
    "@/lib/ratelimit": { redis: {
      set: async (key, token) => {
        if (locks.has(key)) return null;
        locks.set(key,token);
        return "OK";
      },
      createScript: () => ({ eval: async ([key],[token]) =>
        locks.get(key) === token && locks.delete(key) ? 1 : 0 }),
    } },
    "@/lib/searchCache": { revalidatePublicSellerVisibilityCaches() {} },
    "@/lib/accountStateCache": { invalidateAccountStateCache: async () => {} },
    "@/lib/stripe": {}, "@/lib/r2": {}, "@aws-sdk/client-s3": {}, "server-only": {},
    "@sentry/nextjs": { captureException: e => failures.push(e), captureMessage: m => failures.push(m) },
  }));
  function load(name) {
    if (modules.has(name)) return modules.get(name);
    if (!name.startsWith("@/lib/")) {
      assert.match(name,/^(?:@prisma\/client|(?:node:)?crypto|sanitize-html)$/);
      return createRequire(import.meta.url)(name);
    }
    const file = "src/" + name.slice(2).replace(/\.ts$/, "") + ".ts";
    const { outputText } = ts.transpileModule(readFileSync(file,"utf8"), {
      compilerOptions: { module:ts.ModuleKind.CommonJS, esModuleInterop:true, target:ts.ScriptTarget.ES2022 },
    });
    const exports = {};
    modules.set(name,exports);
    new Function("exports","require",outputText)(exports, dependency =>
      load(dependency.startsWith("./") ? "@/lib/"+dependency.slice(2) : dependency));
    return exports;
  }
  return load("@/lib/accountDeletion");
}

async function rehearsalActions(prisma, staffClient, {
  stage = "prepared", userId = "checker", orderId = "retiredparcel",
} = {}) {
  const pin = await import("../../src/lib/adminPin.ts");
  const identity = { userId, sessionId:randomUUID() };
  const cookie = await pin.createAdminPinSessionCookieValue(identity.userId, identity.sessionId);
  assert.ok(cookie);
  const refreshed = [];
  const deps = {
    ...imports,
    "@/lib/adminPin":pin,
    "@/lib/staffFormText": staffForm,
    "@/lib/shipping-token":packageSwitches(stage),
    "@/lib/db":{prisma},
    "@/lib/userIdentityAccess":await import("../../src/lib/userIdentityAccess.ts"),
    "@/lib/orderStaffReadDb":{getOrderStaffReadClient:()=>staffClient},
    "@/lib/orderStaffMutationAuthority":loadWithStubs("src/lib/orderStaffMutationAuthority.ts",imports),
    "@/lib/postageStaff":await import("../../src/lib/postageStaff.ts"),
    "@/lib/ratelimit":{safeRateLimit:async()=>({success:true})},
    "@/lib/serverErrorLogger":{logServerError:error=>{throw error;}},
    "@clerk/nextjs/server":{auth:async()=>identity},
    "next/navigation":{redirect:()=>{throw new Error("unexpected redirect");}},
    "next/headers":{cookies:async()=>({get:name=>name===pin.ADMIN_PIN_COOKIE_NAME?{value:cookie}:undefined})},
    "next/cache":{revalidatePath:path=>refreshed.push(path)},
  };
  deps["@/lib/adminPageAccess"]=loadWithStubs("src/lib/adminPageAccess.ts",deps);
  deps["@/lib/adminPinApi"]=loadWithStubs("src/lib/adminPinApi.ts",deps);
  const {recordLabelVoided}=loadWithStubs("src/app/admin/actions.ts",deps);
  const {confirmPostage}=loadWithStubs("src/app/admin/orders/[id]/postageActions.ts",deps);
  const submit = async (action, changedSession) => {
    const session = identity.sessionId;
    if (changedSession) identity.sessionId=randomUUID();
    refreshed.length=0;
    try { return await action(); } finally { identity.sessionId=session; }
  };
  return {
    refreshed,
    voidBox(id,changedSession=false,evidence="Carrier confirmed cancellation") {
      const form=new FormData();
      form.set("packageId",id);
      form.set("evidence",evidence);
      return submit(()=>recordLabelVoided(orderId,null,form),changedSession);
    },
    confirm(input,changedSession=false) {
      const form=new FormData();
      form.set("confirmed","yes");
      return submit(()=>confirmPostage(orderId,input,"",form),changedSession);
    },
  };
}

async function assertPostageHold(staff, orderId, staleVersion) {
  for (const actor of ["agent","checker"]) {
    const flags = await staff.query(`SELECT public.grainline_order_staff_review_reason($1,$2) AS reason,
      public.grainline_order_staff_review_version($1,$2) AS version`,[actor,orderId]);
    assert.deepEqual(flags.rows,[{reason:"postage",version:null}]);
    const dismissal = await staff.query(`SELECT public.grainline_order_staff_mark_reviewed_v2($1,$2,$3) AS result`,
      [actor,orderId,staleVersion]);
    assert.equal(dismissal.rows[0].result,"unchanged");
  }
}

// A late billing correction must survive either ordering against a staff
// confirmation, including when the original tracking rows are gone.
async function provePostageRace(staff) {
  const { recheckPostageCredit } = await import("../../src/lib/postageProvider.ts");
  const writer = new pg.Client({connectionString:target.href,statement_timeout:10000});
  await writer.connect();
  try {
    for (const reportFirst of [true,false]) {
      const orderId = reportFirst ? "creditfirst" : "closefirst";
      await seedOrder(orderId);
      const packageId = randomUUID();
      const transactionId = (reportFirst?"a":"b").repeat(32);
      const refundId = (reportFirst?"d":"e").repeat(31)+"3";
      const creditId = "credit"+orderId;
      const repayment = "tr_repay"+orderId;
      await owner.query(`UPDATE public."Order" SET "stripeTransferId"='tr_'||id,"reviewNeeded"=true,
        "labelClawbackStatus"='REVERSED',"labelClawbackGeneration"=1,"shippoRateObjectId"=NULL WHERE id=$1`,[orderId]);
      await owner.query(`INSERT INTO public."PostageEvidence"
        (parcel,"orderId","voidedAt",cents,currency,purchase,deduction,transfer,charge,refund,credit,repayment,"matchedAt","openedVersion")
        SELECT $1,id,now(),725,'usd',sha256(convert_to($3,'UTF8')),sha256(convert_to('trr_'||id,'UTF8')),
          sha256(convert_to("stripeTransferId",'UTF8')),sha256(convert_to("stripeChargeId",'UTF8')),
          sha256(convert_to($4,'UTF8')),sha256(convert_to($5,'UTF8')),sha256(convert_to($6,'UTF8')),now(),gen_random_uuid()
        FROM public."Order" WHERE id=$2`,[packageId,orderId,transactionId,refundId,creditId,repayment]);
      const review = async (seen=null) => (await staff.query(`SELECT public.grainline_postage_review(
        'checker',$1,$2,$3,$4,$5) AS result`,[orderId,packageId,seen,receiptDigest(creditId),receiptDigest(repayment)])).rows[0].result;
      const preview = await review();
      assert.equal(preview.state,"matched");
      assert.deepEqual(await review(preview.version),{state:"recorded"});
      const close = async (seen=null) => (await staff.query(
        "SELECT public.grainline_postage_close('checker',$1,$2) AS result",[orderId,seen])).rows[0].result;
      const ready = await close();
      assert.equal(ready.state,"ready");
      const report = () => recheckPostageCredit({orderId,packageId,creditId,transactionId,refundId,cents:725,live:false},
        async id => ({id,transactionId,refundId,cents:725,currency:"usd",status:"reversed",live:false}),
        challengePostage.bind(null,writer));
      const confirm = async () => (await close(ready.version)).state;
      const [first,second] = reportFirst ? [writer,staff] : [staff,writer];
      await first.query("BEGIN");
      try {
        assert.equal(await (reportFirst ? report : confirm)(),reportFirst ? "challenged" : "closed");
      } catch (error) {
        await first.query("ROLLBACK");
        throw error;
      }
      const waiting = (reportFirst ? confirm : report)().catch(error=>({error}));
      assert.equal(await commitAfterWait(first,second,waiting),reportFirst ? "held" : "challenged");
      assert.equal(await report(),"challenged");
      assert.equal(await confirm(),"held");
      assert.deepEqual(await review(),{state:"challenged"});
      await assertPostageHold(staff,orderId,ready.version);
      assert.equal((await owner.query(`SELECT FROM public."AdminAuditLog"
        WHERE "targetId"=$1 AND action='CLOSE_POSTAGE_REVIEW'`,[orderId])).rowCount,reportFirst?0:1);
    }
  } finally {
    await writer.end();
  }
  console.log("PG17 late credit held both staff closure lock orders and replay");
}

async function provePackageDeletion(prisma, staff, appDb, staffClient) {
  const url = new URL(target);
  url.username = "grainline_account_deletion_runtime";
  url.password = randomUUID();
  await owner.query(`ALTER ROLE grainline_account_deletion_runtime LOGIN PASSWORD '${url.password}'`);
  const effects = new PrismaClient({ adapter: new PrismaPg({ connectionString:url.href }) });
  connections.push({end:()=>effects.$disconnect()});
  const failures = [];
  const deletion = deletionService(prisma,effects,failures);
  const user = "departing";
  await owner.query(`INSERT INTO public."User"(id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
    VALUES ('departing','departing','departing@example.test','Departing Buyer','USER',false,now(),now())`);
  await seedOrder("buyeronly",true,user);
  await owner.query(`UPDATE public."Order" SET "createdAt"=now()-interval '210 days',
    "paidAt"=now()-interval '210 days',"fulfillmentStatus"='DELIVERED',"deliveredAt"=now()-interval '200 days'
    WHERE id='buyeronly'`);
  const maker = "retiringmaker";
  await owner.query(`INSERT INTO public."User"(id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
    VALUES ('retiringmaker','retiringmaker','retiringmaker@example.test','Old Maker','USER',false,now(),now());
    INSERT INTO public."SellerProfile"(id,"userId","displayName","displayNameNormalized","createdAt","updatedAt")
      VALUES ('oldshop','retiringmaker','Old Shop','old shop',now(),now());
    INSERT INTO public."Listing"(id,"sellerId",title,description,"priceCents",currency,status,
      "listingType","stockQuantity","isPrivate","createdAt","updatedAt")
      VALUES ('oldpiece','oldshop','Test','Fixture',5000,'usd','ACTIVE','IN_STOCK',1,false,now(),now())`);
  await seedOrder("retiredparcel",true,user,"oldshop","oldpiece");
  await owner.query(`UPDATE public."Order" SET "labelStatus"='PURCHASED',
    "labelClawbackStatus"='REVERSED',"labelClawbackGeneration"=2,
    "createdAt"=now()-interval '210 days',"paidAt"=now()-interval '210 days',
    "fulfillmentStatus"='DELIVERED',"deliveredAt"=now()-interval '200 days',
    "trackingNumber"='OLDTRACK',"trackingCarrier"='UPS' WHERE id='retiredparcel';
    UPDATE public."OrderPackage" SET "claimId"='pastclaim'||unit,"transactionId"=repeat('c',31)||unit,
    "rateId"='pastrate'||unit, cents=725,carrier='UPS',tracking='OLDTRACK'||unit,
    "reversalId"='trr_past'||unit,"completedAt"=now()-interval '205 days'
    WHERE "orderId"='retiredparcel'`);
  const [first] = (await owner.query(`SELECT id FROM public."OrderPackage"
    WHERE "orderId"='retiredparcel' AND unit=1`)).rows;
  const legacyActions = await rehearsalActions(prisma,staffClient,{stage:"legacy"});
  assert.match((await legacyActions.voidBox(first.id)).error,/Package updates are unavailable/);
  const actions = await rehearsalActions(prisma,staffClient);
  for (const invalid of [new File(["receipt"],"receipt.txt"),"📦".repeat(5)]) {
    assert.match((await actions.voidBox(first.id,false,invalid)).error,/evidence/);
  }
  assert.match((await actions.voidBox(first.id,true)).error,/PIN/);
  assert.deepEqual(actions.refreshed,[]);
  assert.deepEqual(await actions.voidBox(first.id),{ok:true});
  const lookup = async () => (await owner.query(`SELECT * FROM public.grainline_postage_resolve(
    repeat('c',31)||'1','trr_past1')`)).rows;
  const before = await lookup();
  assert.equal(before.length,1);
  const blockers = await deletion.getAccountDeletionBlockers(user);
  assert.deepEqual(blockers.map(b=>[b.code,b.count]),[["buyer_orders",1]]);
  assert.deepEqual((await deletion.getAccountDeletionBlockers(maker)).map(b=>[b.code,b.count]),[["seller_orders",1]]);
  await assert.rejects(deletion.anonymizeUserAccount(user), /obligations changed after lock: buyer_orders:1/);
  assert.equal((await owner.query(`SELECT FROM public."OrderPackage" WHERE "orderId"='retiredparcel'`)).rowCount,2);
  const close = async (seen = null, actor = "checker", client = staff) =>
    (await client.query("SELECT public.grainline_postage_close($1,'retiredparcel',$2) AS result",
      [actor,seen])).rows[0].result;
  await assert.rejects(close(null,"checker",appDb),{code:"42501"});
  await assert.rejects(close(null,"agent"),{code:"42501"});
  assert.deepEqual(await close(),{state:"held"});
  const parcel = before[0].packageId;
  const { readPostagePanel } = await import("../../src/lib/postageStaff.ts");
  const panel = () => readPostagePanel(staffClient, "checker", "retiredparcel");
  for (const [client, actor] of [[appDb,"checker"],[staff,"agent"]]) {
    await assert.rejects(client.query("SELECT public.grainline_postage_panel($1,'retiredparcel')",[actor]),{code:"42501"});
  }
  assert.deepEqual(await panel(), { page:1,total:1,entries:[{parcel, ordinal:1, cents:725, currency:"usd",
    state:"pending", version:null}], closeVersion:null });
  const recordPair = () => owner.query(`SELECT public.grainline_postage_record_pair(
    'retiredparcel',$1,repeat('c',31)||'1','trr_past1','tr_retiredparcel','ch_retiredparcel',725,'usd',
    'billPast','tr_repaidPast',repeat('d',32)) AS result`,[parcel]);
  assert.equal((await recordPair()).rows[0].result,"recorded");
  assert.deepEqual(await close(),{state:"held"});
  const matched = await panel();
  assert.equal(matched.entries[0].state,"matched");
  assert.equal(matched.closeVersion,null);
  const acknowledge = {action:"acknowledge",parcel,version:matched.entries[0].version,
    creditDigest:receiptDigest("billPast"), repaymentDigest:receiptDigest("tr_repaidPast")};
  // Synthetic drift in an existing package must block both the matching
  // worker and the staff action, including an already-open confirmation.
  const setPrice = cents => owner.query('UPDATE public."OrderPackage" SET cents=$1 WHERE id=$2',[cents,parcel]);
  await setPrice(726);
  try {
    assert.deepEqual(await lookup(),[]);
    assert.equal((await recordPair()).rows[0].result,"conflict");
    assert.deepEqual(await panel(),{...matched,entries:[{...matched.entries[0],state:"mismatch",version:null}]});
    assert.match(await actions.confirm(acknowledge),/do not match/);
  } finally {
    await setPrice(725);
  }
  assert.deepEqual(await panel(),matched);
  assert.match(await actions.confirm({...acknowledge,creditDigest:receiptDigest("other")}),/do not match/);
  assert.deepEqual(await panel(),matched);
  assert.match(await actions.confirm(acknowledge,true),/PIN/);
  assert.deepEqual(await panel(),matched);
  assert.equal(await actions.confirm(acknowledge),"Receipt acknowledged.");
  assert.match(await actions.confirm(acknowledge),/changed/);
  const ready = await close();
  assert.equal(ready.state,"ready");
  assert.equal(ready.boxes,1);
  await setPrice(726);
  try {
    assert.deepEqual(await close(ready.version),{state:"held"});
    assert.equal((await panel()).entries[0].state,"mismatch");
  } finally {
    await setPrice(725);
  }
  assert.deepEqual(await close(ready.version,"otherchecker"),{state:"stale"});
  await owner.query(`ALTER TABLE public."AdminAuditLog" ADD CONSTRAINT lab_close_failure
    CHECK (action<>'CLOSE_POSTAGE_REVIEW') NOT VALID`);
  try {
    await assert.rejects(close(ready.version),{code:"23514"});
    assert.deepEqual(await close(),ready);
  } finally {
    await owner.query('ALTER TABLE public."AdminAuditLog" DROP CONSTRAINT lab_close_failure');
  }
  await staff.query("BEGIN");
  try {
    await staff.query("SELECT public.grainline_order_staff_append_note('checker','retiredparcel','Additional review required')");
    assert.deepEqual(await close(ready.version),{state:"held"});
  } finally {
    await staff.query("ROLLBACK");
  }
  await staff.query("BEGIN");
  try {
    const sibling = (await owner.query(`SELECT id FROM public."OrderPackage"
      WHERE "orderId"='retiredparcel' AND unit=2`)).rows[0];
    assert.equal((await staff.query(`SELECT public.grainline_postage_void(
      'checker','retiredparcel',$1,'Second cancellation confirmed') AS outcome`,[sibling.id])).rows[0].outcome,"updated");
    assert.deepEqual(await close(ready.version),{state:"held"});
    assert.deepEqual(await close(),{state:"held"});
    assert.equal((await staff.query(`SELECT public.grainline_postage_review(
      'checker','retiredparcel',$1) AS result`,[sibling.id])).rows[0].result.state,"pending");
  } finally {
    await staff.query("ROLLBACK");
  }
  // One retained package and 100 archived receipts. The final receipt
  // must block closure even when the first page is fully acknowledged.
  // Bulk seed prior decisions using the same receipt identity as the staff action.
  const acknowledgeArchived = () => owner.query(`UPDATE public."PostageEvidence" e
    SET "acknowledgedAt"=now(),"acknowledgedDigest"=b.fingerprint
    FROM public.grainline_postage_bindings b
    WHERE e.parcel=b.parcel AND b.valid AND e."orderId"='retiredparcel' AND e."acknowledgedAt" IS NULL
      AND e.parcel::text LIKE 'aaaabbbb-cccc-4111-8111-%'
      AND e.parcel<>'aaaabbbb-cccc-4111-8111-000000000100'`);
  const addArchived = async (start,end) => {
    await owner.query(`INSERT INTO public."PostageEvidence"
    (parcel,"orderId","voidedAt",cents,currency,purchase,deduction,transfer,charge,refund,credit,repayment,"matchedAt")
    SELECT ('aaaabbbb-cccc-4111-8111-'||lpad(n::text,12,'0'))::uuid,'retiredparcel',now(),725,'usd',
      sha256(('pagination-purchase'||n)::bytea),sha256(('pagination-deduction'||n)::bytea),sha256('tr_retiredparcel'::bytea),
      sha256('ch_retiredparcel'::bytea),sha256(('pagination-refund'||n)::bytea),sha256(('pagination-credit'||n)::bytea),
      sha256(('pagination-repayment'||n)::bytea),now()
    FROM generate_series($1::integer,$2::integer) n`,[start,end]);
    await acknowledgeArchived();
  };
  await addArchived(1,100);
  try {
    for (const client of [appDb,staff]) {
      const actor = client === appDb ? "checker" : "agent";
      await assert.rejects(client.query("SELECT public.grainline_postage_panel($1,'retiredparcel',2)",[actor]),{code:"42501"});
    }
    await assert.rejects(staff.query("SELECT public.grainline_postage_panel('checker','retiredparcel',51)"),{code:"22023"});
    const firstPage = await panel();
    assert.equal(firstPage.entries.length,100);
    assert.equal(firstPage.entries[0].ordinal,1);
    assert.ok(firstPage.entries.every(row=>row.state==="acknowledged"));
    assert.equal(firstPage.total,101);
    assert.equal(firstPage.closeVersion,null);
    assert.deepEqual(await close(ready.version),{state:"held"});
    const secondPage = () => readPostagePanel(staffClient,"checker","retiredparcel",2);
    const last = await secondPage();
    assert.equal(last.page,2);
    assert.deepEqual(await readPostagePanel(staffClient,"checker","retiredparcel",50),last);
    assert.equal(last.entries.length,1);
    assert.equal(last.closeVersion,null);
    const archived = last.entries[0];
    assert.equal(archived.ordinal,null);
    assert.equal(archived.state,"matched");
    assert.equal(new Set([...firstPage.entries,archived].map(row=>row.parcel)).size,101);
    assert.deepEqual((await staff.query(`SELECT public.grainline_postage_review(
      'checker','retiredparcel',$1,$2,$3,$4) AS result`, [archived.parcel,archived.version,
      receiptDigest("pagination-credit100"),receiptDigest("pagination-repayment100")])).rows[0].result,{state:"recorded"});
    const allReady = await close();
    assert.equal(allReady.boxes,101);
    await staff.query("BEGIN");
    try {
      await staff.query("SET LOCAL bytea_output='escape'; SET LOCAL TIME ZONE 'Pacific/Auckland'");
      assert.deepEqual(await close(),allReady);
    } finally {
      await staff.query("ROLLBACK");
    }
    const setArchivedAmount = cents => owner.query(`UPDATE public."PostageEvidence" SET cents=$1
      WHERE parcel='aaaabbbb-cccc-4111-8111-000000000001'`,[cents]);
    await setArchivedAmount(726);
    try {
      const refreshed = await secondPage();
      const decision = await close(allReady.version);
      assert.deepEqual({canClose:!!refreshed.closeVersion,state:decision.state},{canClose:false,state:"held"});
      assert.equal((await panel()).entries[1].state,"mismatch");
    } finally {
      await setArchivedAmount(725);
    }
    // Change only the archived payment binding on page one. A previously
    // ready final page must never authorize a different charge or transfer.
    for (const [column,correct] of [["charge","ch_retiredparcel"],["transfer","tr_retiredparcel"]]) {
      const bind = id => owner.query(`UPDATE public."PostageEvidence" SET ${column}=sha256(convert_to($1,'UTF8'))
        WHERE parcel='aaaabbbb-cccc-4111-8111-000000000001'`,[id]);
      await bind(correct+"Other");
      try {
        const preview = await close();
        await staff.query("BEGIN");
        try {
          const decision = await close(allReady.version);
          assert.deepEqual({preview:preview.state,decision:decision.state},{preview:"held",decision:"held"});
        } finally {
          await staff.query("ROLLBACK");
        }
        assert.equal((await secondPage()).closeVersion,null);
        assert.equal((await panel()).entries[1].state,"mismatch");
      } finally {
        await bind(correct);
      }
    }
    assert.equal((await panel()).closeVersion,null);
    assert.equal((await secondPage()).closeVersion,allReady.version);
    assert.deepEqual(await close(ready.version),{state:"stale"});
    // At the defensive order-reader limit an outstanding receipt can be on any page.
    await addArchived(101,4949);
    const finalPage = () => readPostagePanel(staffClient,"checker","retiredparcel",50);
    const max = await finalPage();
    assert.equal(max.total,4950);
    assert.equal(max.entries.length,50);
    assert.equal(max.entries.at(-1).parcel,"aaaabbbb-cccc-4111-8111-000000004949");
    assert.ok(max.closeVersion);
    assert.equal((await secondPage()).closeVersion,null);
    await owner.query(`UPDATE public."PostageEvidence" SET "acknowledgedAt"=NULL,"acknowledgedDigest"=NULL
      WHERE parcel='aaaabbbb-cccc-4111-8111-000000000001'`);
    const blocked = await finalPage();
    assert.ok(blocked.entries.every(row=>row.state==="acknowledged"));
    assert.equal(blocked.closeVersion,null);
    assert.deepEqual(await close(max.closeVersion),{state:"held"});
    await acknowledgeArchived();
    assert.equal((await close()).state,"ready");
    await addArchived(4950,4950);
    assert.deepEqual(await close(),{state:"held"});
    assert.deepEqual(await close(max.closeVersion),{state:"held"});
    await assert.rejects(staff.query("SELECT public.grainline_postage_panel('checker','retiredparcel',1)"),{code:"22023"});
    console.log("PG17 staff receipt pages, 4950 maximum, cross-page holds and stale closure passed");
  } finally {
    await owner.query(`DELETE FROM public."PostageReference" r USING public."PostageEvidence" e
      WHERE r.parcel=e.parcel AND e."orderId"='retiredparcel' AND e.parcel::text LIKE 'aaaabbbb-cccc-4111-8111-%';
      DELETE FROM public."PostageEvidence" WHERE "orderId"='retiredparcel' AND parcel::text LIKE 'aaaabbbb-cccc-4111-8111-%'`);
  }
  const acknowledged = await panel();
  assert.equal(acknowledged.entries[0].state,"acknowledged");
  assert.equal(acknowledged.closeVersion,ready.version);
  const finish = {action:"close",version:acknowledged.closeVersion};
  assert.match(await actions.confirm(finish,true),/PIN/);
  assert.deepEqual(await panel(),acknowledged);
  assert.equal(await actions.confirm(finish),"Postage review closed.");
  assert.deepEqual(actions.refreshed,["/admin/orders/retiredparcel","/admin/orders","/admin/flagged"]);
  assert.equal(await panel(),null);
  assert.deepEqual(await close(ready.version),{state:"unchanged"});
  assert.deepEqual((await staff.query(`SELECT public.grainline_postage_review(
    'checker','retiredparcel',$1) AS result`,[parcel])).rows[0].result,{state:"unavailable"});
  assert.equal((await owner.query(`SELECT FROM public."AdminAuditLog"
    WHERE "targetId"='retiredparcel' AND action='CLOSE_POSTAGE_REVIEW'`)).rowCount,1);
  assert.equal((await appDb.query(`SELECT public.grainline_seller_refund_preflight(
    'retiringmaker','retiredparcel') AS decision`)).rows[0].decision,"LABEL_BLOCKED");
  const { recheckPostageRepayment, recheckPostageCredit } = await import("../../src/lib/postageProvider.ts");
  const challenge = challengePostage.bind(null,owner);
  const priorCredit = {orderId:"retiredparcel",packageId:parcel,live:false,cents:725,
    creditId:"billPast",transactionId:"c".repeat(31)+"1",refundId:"d".repeat(32)};
  const creditNow = async id => ({id,transactionId:priorCredit.transactionId,refundId:priorCredit.refundId,
    currency:"usd",live:false,cents:724,status:"posted"});
  // A changed posting can independently reopen a closed review.
  await owner.query("BEGIN");
  try {
    assert.equal(await recheckPostageCredit(priorCredit,creditNow,challenge),"challenged");
    assert.equal((await owner.query(`SELECT "reviewNeeded" FROM public."Order"
      WHERE id='retiredparcel'`)).rows[0].reviewNeeded,true);
  } finally {
    await owner.query("ROLLBACK");
  }
  assert.deepEqual(await deletion.getAccountDeletionBlockers(maker),[]);
  assert.deepEqual(await deletion.anonymizeUserAccount(maker),{ok:true,alreadyDeleted:false});
  assert.deepEqual((await owner.query(`SELECT "buyerName","shipToLine1","trackingNumber","shippoRateObjectId",
    (SELECT count(*)::int FROM public."OrderPackage" WHERE "orderId"='retiredparcel') AS boxes
    FROM public."Order" WHERE id='retiredparcel'`)).rows,
    [{buyerName:"Fixture",shipToLine1:"1 Example",trackingNumber:null,shippoRateObjectId:null,boxes:0}]);
  assert.deepEqual(await lookup(),before);
  assert.equal((await owner.query(`SELECT FROM public."OrderPackage" WHERE "orderId"='buyeronly'`)).rowCount,2);
  assert.deepEqual(await deletion.getAccountDeletionBlockers(user),[]);
  // Advance only the retry schedule for the earlier failed, fenced claim.
  const retry = await owner.query(`UPDATE public."AccountDeletionSideEffect" SET "nextAttemptAt"=now()-interval '1 minute'
    WHERE "userId"='departing' AND kind='LOCAL_ANONYMIZE' AND status='FAILED'`);
  assert.equal(retry.rowCount,1);
  assert.deepEqual(await deletion.anonymizeUserAccount(user),{ok:true,alreadyDeleted:false});
  assert.deepEqual(await deletion.anonymizeUserAccount(user),{ok:true,alreadyDeleted:true});
  assert.deepEqual(failures,[]);
  assert.equal((await owner.query(`SELECT FROM public."OrderPackage" WHERE "orderId"='buyeronly'`)).rowCount,0);
  assert.equal((await owner.query(`SELECT FROM public."User" WHERE id IN ('departing','retiringmaker')
    AND "deletedAt" IS NOT NULL AND email LIKE 'deleted+%'`)).rowCount,2);
  assert.equal((await owner.query(`SELECT FROM public."User" WHERE id IN ('buyer','maker')
    AND "deletedAt" IS NULL AND email=id||'@example.test'`)).rowCount,2);
  const result = await owner.query(`SELECT u."deletedAt" IS NOT NULL AS deleted,
    o."buyerDataPurgedAt" IS NOT NULL AS purged,
    num_nonnulls(o."buyerName",o."shipToLine1",o."shipToCity",o."shipToState",o."shipToPostalCode",
      o."trackingNumber",o."trackingCarrier",o."shippoRateObjectId") AS remaining,
    (SELECT count(*)::int FROM public."OrderPackage" p WHERE p."orderId"=o.id) AS boxes,
    (SELECT status FROM public."AccountDeletionSideEffect" WHERE "userId"=u.id AND kind='LOCAL_ANONYMIZE') AS status
    FROM public."Order" o JOIN public."User" u ON o."buyerId"=u.id WHERE o.id='retiredparcel'`);
  assert.deepEqual(result.rows,[{deleted:true,purged:true,remaining:0,boxes:0,status:"DONE"}]);
  assert.deepEqual(await lookup(),before);
  // A verified repayment reversal can arrive after closure and anonymization.
  const box = { ...before[0], live:false, destination:"acct_past", label:{
    packageId:parcel, cents:725, currency:"usd",
    reversalId:"trr_past1", repaymentId:"tr_repaidPast",
  }};
  const { orderId, transferId, chargeId, destination } = box;
  const original = { id:transferId, object:"transfer", amount:10000, amount_reversed:1450,
    reversed:false, balance_transaction:"txn_original", created:1, currency:"usd", livemode:false,
    destination, source_transaction:chargeId };
  const transfers = {
    retrieve:async id => id === transferId ? original : { ...original, id:"tr_repaidPast", amount:725,
      amount_reversed:1, source_transaction:null, created:3, balance_transaction:"txn_repaidPast",
      metadata:{orderId,transferId,reversalId:"trr_past1",reason:"postage_reimbursement"} },
    retrieveReversal:async () => ({ id:"trr_past1", object:"transfer_reversal", transfer:transferId,
      amount:725, currency:"usd", created:2, balance_transaction:"txn_past", source_refund:null,
      metadata:{orderId,reason:"label_cost_deduction"} }),
  };
  const change = {orderId,packageId:parcel,reason:"repayment_changed",cents:725,
    refs:{transferId,chargeId,reversalId:"trr_past1",repaymentId:"tr_repaidPast"},reversedCents:1};
  const creditChange = {orderId,packageId:parcel,reason:"credit_changed",cents:725,creditedCents:724,
    refs:{creditId:"billPast",transactionId:priorCredit.transactionId,refundId:priorCredit.refundId}};
  for (const report of [change,creditChange]) {
    for (const key of Object.keys(report.refs)) {
      for (const replacement of [undefined,null,["id"],report.refs[key]+"Other"]) {
        assert.equal(await challenge({...report,refs:{...report.refs,[key]:replacement}}),"conflict");
      }
    }
    for (const patch of [{cents:726},{cents:null},{refs:null},{refs:{...report.refs,unrelated:"extra"}}]) {
      assert.equal(await challenge({...report,...patch}),"conflict");
    }
  }
  for (const creditedCents of [null,-1,725,500001]) {
    assert.equal(await challenge({...creditChange,creditedCents}),"conflict");
  }
  assert.equal(await challenge({...change,creditedCents:724}),"conflict");
  const otherRefund = "e".repeat(32);
  assert.equal(await recheckPostageCredit({...priorCredit,refundId:otherRefund},
    async id=>({...await creditNow(id),refundId:otherRefund}),challenge),"conflict");
  assert.equal(await recheckPostageRepayment({...box,label:{...box.label,packageId:randomUUID()}},
    transfers,challenge),"conflict");
  assert.equal(await panel(),null);
  // Even an internally consistent response must belong to this archived sale.
  // Change only the independently supplied charge and the provider's copy.
  const otherCharge = {...box,chargeId:"ch_other"};
  const otherSource = {...transfers,retrieve:async id => id === transferId
    ? {...original,source_transaction:otherCharge.chargeId} : transfers.retrieve(id)};
  await owner.query("BEGIN");
  try {
    const outcome = await recheckPostageRepayment(otherCharge,otherSource,challenge);
    const {reviewNeeded} = (await owner.query('SELECT "reviewNeeded" FROM public."Order" WHERE id=$1',[orderId])).rows[0];
    assert.deepEqual({outcome,reviewNeeded},{outcome:"conflict",reviewNeeded:false});
  } finally {
    await owner.query("ROLLBACK");
  }
  assert.equal(await recheckPostageRepayment(box,transfers,challenge),"challenged");
  await assertPostageHold(staff,orderId,ready.version);
  const reopened = await panel();
  assert.deepEqual(reopened,{page:1,total:1,entries:[{parcel,ordinal:null,cents:725,currency:"usd",state:"challenged",version:null,
    issues:{creditChanged:false,pairChanged:false,reversedCents:1,comparedCents:null}}],
    closeVersion:null});
  assert.equal(await recheckPostageRepayment(box,transfers,challenge),"challenged");
  assert.deepEqual(await close(ready.version),{state:"held"});
  assert.deepEqual(await panel(),reopened);
  const compareArchived = (correctionId,repaymentReversalId) => saveCorrections(owner,orderId,transferId,chargeId,{
    [parcel]:{repaymentId:"tr_repaidPast",reversalId:"trr_past1",cents:725,reversedCents:1,correctionId,repaymentReversalId},
  });
  for (const [payment, reversal] of [["tr_correction","trr_archive"],["tr_archive","trr_return"],
    ["tr_maker0","trr_archive"]]) assert.equal(await compareArchived(payment,reversal),"conflict");
  assert.equal(await compareArchived("tr_archive","trr_archive"),"recorded");
  assert.equal(await compareArchived("tr_archive","trr_archive"),"replay");
  const firstSeen = async () => (await owner.query(`SELECT "challengedAt"::text AS stamp
    FROM public."PostageEvidence" WHERE parcel=$1`,[parcel])).rows[0].stamp;
  const stamp = await firstSeen();
  assert.equal(await challenge({...change,reversedCents:725}),"challenged");
  assert.equal(await recheckPostageCredit(priorCredit,creditNow,challenge),"challenged");
  assert.equal(await recheckPostageRepayment(box,transfers,challenge),"challenged");
  assert.deepEqual((await panel()).entries[0].issues,{creditChanged:true,pairChanged:false,reversedCents:725,comparedCents:1});
  assert.equal(await firstSeen(),stamp);
  assert.equal(await compareArchived("tr_archive","trr_archive"),"conflict");
  await assertPostageHold(staff,orderId,ready.version);
  assert.deepEqual(await close(),{state:"held"});
  assert.deepEqual(await lookup(),[]);
  assert.deepEqual((await owner.query(`SELECT o."reviewNeeded",o."buyerDataPurgedAt" IS NOT NULL AS purged,
    (SELECT count(*)::int FROM public."OrderPackage" WHERE "orderId"=o.id) AS boxes,
    (SELECT count(*)::int FROM public."AdminAuditLog" WHERE "targetId"=o.id AND action='CLOSE_POSTAGE_REVIEW') AS closures
    FROM public."Order" o WHERE id='retiredparcel'`)).rows,[{reviewNeeded:true,purged:true,boxes:0,closures:1}]);
  assert.equal((await owner.query(`SELECT "reviewNeeded" FROM public."Order" WHERE id='buyeronly'`)).rows[0].reviewNeeded,false);
  console.log("PG17 deletion blocked open review, scrubbed maker and buyer, retried once and retained late evidence");
}

async function seedOrder(orderId, separate = false, buyer = "buyer", shop = "shop", piece = "piece") {
  await owner.query("BEGIN");
  await owner.query(`INSERT INTO public."Order" (id,"buyerId","sellerProfileId","createdAt","paidAt",
    "stripeSessionId","stripeChargeId",currency,"chargedTotalCents","itemsSubtotalCents",
    "shippingAmountCents","quotedShippingAmountCents","shippoRateObjectId","taxAmountCents",
    "fulfillmentMethod","fulfillmentStatus") VALUES
    ($1,$2,$3,now(),now(),'cs_'||$1,'ch_'||$1,'usd',10900,10000,900,900,'rate-old',0,'SHIPPING','PENDING')`, [orderId,buyer,shop]);
  if (separate) await owner.query(`UPDATE public."Order" SET
    "shippoRateObjectId"='quote-only:unit-v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',"stripeTransferId"='tr_'||$1,
    "buyerName"='Fixture', "shipToLine1"='1 Example',"shipToCity"='Dallas',"shipToState"='TX',
    "shipToPostalCode"='75001',"shipToCountry"='US' WHERE id=$1`, [orderId]);
  await owner.query(`INSERT INTO public."OrderItem"
    (id,"orderId","listingId","sellerProfileId",quantity,"priceCents","createdAt")
    VALUES ($1,$1,$4,$5,$2,$3,now())`, [orderId, separate ? 2 : 1, separate ? 5000 : 10000, piece, shop]);
  if (separate) await owner.query(`UPDATE public."OrderItem" SET "listingSnapshot"=
    '{"shippingPackageComplete":true,"shippingWeightGrams":45360,"shippingLengthCm":70,"shippingWidthCm":50,"shippingHeightCm":30}'
    WHERE "orderId"=$1`, [orderId]);
  await owner.query("COMMIT");
}

async function verifyHandoffMethods(runtime) {
  const id = "methodfixture";
  await seedOrder(id);
  const mark = async (pickup) => (await runtime.query(`SELECT public.grainline_order_seller_fulfillment_transition(
    'maker',$1,$2,$3,$4) AS result`, [id, pickup ? "ready_for_pickup" : "shipped",
    pickup ? null : "UPS", pickup ? null : "TRACK123"])).rows[0].result;
  const receipt = async () => (await runtime.query(
    "SELECT public.grainline_order_buyer_receipt_confirm('buyer',$1) AS result", [id])).rows[0].result;
  const mismatch = { outcome: "conflict", reason: "method_mismatch" };
  assert.deepEqual(await mark(true), mismatch);
  await owner.query(`UPDATE public."Order" SET "fulfillmentMethod"=NULL, "shippoRateObjectId"=NULL,
    "quotedShippingAmountCents"=NULL WHERE id=$1`, [id]);
  assert.deepEqual(await mark(true), mismatch);
  assert.deepEqual(await mark(false), mismatch);
  assert.deepEqual((await owner.query(`SELECT "fulfillmentMethod", "fulfillmentStatus", "pickupReadyAt",
    "shippedAt" FROM public."Order" WHERE id=$1`, [id])).rows, [
    { fulfillmentMethod: null, fulfillmentStatus: "PENDING", pickupReadyAt: null, shippedAt: null },
  ]);
  await owner.query(`UPDATE public."Order" SET "shipToLine1"='1 Example' WHERE id=$1`, [id]);
  assert.deepEqual(await mark(true), mismatch);
  await runtime.query("BEGIN");
  try {
    assert.equal((await mark(false)).newStatus, "SHIPPED");
  } finally {
    await runtime.query("ROLLBACK");
  }
  await owner.query(`UPDATE public."Order" SET "shipToLine1"=NULL, "buyerDataPurgedAt"=now(),
    "fulfillmentMethod"='SHIPPING' WHERE id=$1`, [id]);
  assert.deepEqual(await mark(false), mismatch);
  await owner.query(`UPDATE public."Order" SET "fulfillmentMethod"='PICKUP' WHERE id=$1`, [id]);
  await runtime.query("BEGIN");
  try {
    assert.deepEqual(await mark(false), mismatch);
    assert.equal((await mark(true)).newStatus, "READY_FOR_PICKUP");
    assert.equal((await receipt()).newStatus, "PICKED_UP");
  } finally {
    await runtime.query("ROLLBACK");
  }
  await owner.query(`UPDATE public."Order" SET "fulfillmentMethod"=NULL, "fulfillmentStatus"='SHIPPED',
    "shippedAt"=now() WHERE id=$1`, [id]);
  assert.equal((await receipt()).newStatus, "DELIVERED");
  console.log("PG17 verified legacy shipment receipt, ambiguous handoff refusal and explicit pickup");
}

// The address can disappear after the route has read its preflight and
// before the purchase locks the order. Wait for that exact lock boundary.
async function verifyQuoteRetention(client) {
  const orderId = "quoteexpiry";
  const input = { actorUserId: "maker", orderId };
  await seedOrder(orderId, true);
  const parcel = (await orderPackages("maker", orderId, client))[0];
  const rate = { packageId: parcel.id, objectId: "earlier", amountCents: 725, currency: "usd", label: "UPS Ground" };
  const quote = () => labels.replaceSellerLabelQuote({ ...input, shipmentId: orderId, rates: [rate] }, client);
  assert.equal((await quote()).outcome, "changed");
  assert.equal((await labels.sellerLabelPreflight(input, client)).outcome, "ready");
  await owner.query("BEGIN");
  await owner.query(`UPDATE public."Order" SET "shipToLine1"=NULL, "buyerDataPurgedAt"=now() WHERE id=$1`, [orderId]);
  const pending = labels.claimSellerLabelPurchase({ ...input, rateObjectId: rate.objectId }, client)
    .catch(error => ({ error }));
  const denied = { outcome: "conflict", reason: "state_changed" };
  assert.deepEqual(await commitAfterWait(owner, client.db, pending), denied);
  assert.deepEqual(await quote(), denied);
  assert.deepEqual((await owner.query(`SELECT "labelClaimStatus","labelClaimGeneration","fulfillmentStatus"
    FROM public."Order" WHERE id=$1`, [orderId])).rows, [
    { labelClaimStatus: null, labelClaimGeneration: "0", fulfillmentStatus: "PENDING" },
  ]);
  console.log("PG17 stale quote and purchase refused after concurrent address removal");
}

async function checkPrice(other, orderId) {
  await seedOrder(orderId);
  await owner.query(`UPDATE public."Order" SET "buyerName"='Fixture', "shipToLine1"='1 Example',
    "shipToCity"='Dallas',"shipToState"='TX',"shipToPostalCode"='75001',"shipToCountry"='US' WHERE id=$1`, [orderId]);
  await owner.query(`UPDATE public."OrderItem" SET quantity=2,"priceCents"=5000,
    "listingSnapshot"='{"shippingPackageComplete":true,"shippingWeightGrams":9000,"shippingLengthCm":70,"shippingWidthCm":50,"shippingHeightCm":30}'
    WHERE "orderId"=$1`, [orderId]);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: app.href }) });
  try {
    const db = { prisma };
    let buys = 0;
    const { POST } = loadWithStubs("src/app/api/orders/[id]/label/route.ts", {
      zod: { z }, "@/lib/db": db, "@/lib/httpStatus": http, "@/lib/privateResponse": responses,
      "@/lib/requestBody": body, "@/lib/shippingQuoteState": shipping,
      "@/lib/orderLabelAuthority": loadWithStubs("src/lib/orderLabelAuthority.ts", { ...imports, "@/lib/db": db }),
      "@clerk/nextjs/server": { auth: () => ({ userId: "maker" }) },
      "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: "maker" }), isAccountAccessError: () => false },
      "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
      "@/lib/serverErrorLogger": { logServerError: error => { throw error; } },
      "@/lib/shippo": {
        shippoCredentialTestMode: () => true,
        shippoRequest: () => { buys++; throw new Error("No purchases in this proof"); },
        normalizeShippoRateCurrency: value => value.toLowerCase(),
        shippoRatesMultiPiece: ({ parcels }) => {
          assert.deepEqual(parcels, [{ weight: { value: 18000, unit: "g" }, length: "70", width: "50", height: "30" }]);
          return { shipmentId: "first", rates: [
            { objectId: "same", amount: 6100, currency: "USD", provider: "UPS", servicelevel_name: "Ground" },
          ] };
        },
      },
    });
    const post = data => POST(new Request("https://example.test/label", {
      method: "POST", body: JSON.stringify(data),
    }), { params: Promise.resolve({ id: orderId }) });
    const response = await post({});
    assert.equal(response.status, 202, await response.clone().text());
    const quote = await response.json();
    assert.equal(quote.parcel.weightGrams, 18000);
    assert.equal(quote.parcel.source, "CHECKOUT_SNAPSHOT");
    const input = { actorUserId: "maker", orderId };
    const changed = await labels.replaceSellerLabelQuote({ ...input, shipmentId: "other", rates: [
      { ...quote.rates[0], amountCents: 27000 },
    ] }, other);
    assert.equal(changed.outcome, "changed");
    const stale = await post({ rateObjectId: "same", expectedAmountCents: quote.rates[0].amountCents });
    assert.equal(stale.status, 409, await stale.text());
    assert.equal(buys, 0);
    const row = (await owner.query(`SELECT "labelClaimStatus","labelClaimGeneration","shippoRateObjectId",
      "shippingAmountCents" FROM public."Order" WHERE id=$1`, [orderId])).rows[0];
    assert.deepEqual(row, { labelClaimStatus: null, labelClaimGeneration: "0",
      shippoRateObjectId: "rate-old", shippingAmountCents: 900 });
    assert.equal((await post({})).status, 202);
    console.log("PG17 price rollback and immediate re-quote passed", orderId);
  } finally {
    await prisma.$disconnect();
  }
}

// Require a real conflicting lock, not just two overlapping promises.
async function commitAfterWait(first, second, waiting) {
  try {
    let blocked = false;
    for (let i = 0; i < 100 && !blocked; i++) {
      blocked = (await owner.query("SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked",
        [first.processID, second.processID])).rows[0].blocked;
      if (!blocked) await delay(20);
    }
    assert.ok(blocked, "second operation must actually wait on first");
    await first.query("COMMIT");
  } catch (error) {
    await first.query("ROLLBACK");
    await waiting;
    throw error;
  }
  const result = await waiting;
  if (result.error) throw result.error;
  return result;
}

async function race(first, second, labelFirst) {
  const orderId = labelFirst ? "label-first" : "manual-first";
  const input = { actorUserId: "maker", orderId };
  await seedOrder(orderId);
  await owner.query(`UPDATE public."Order" SET "shipToLine1"='1 Example' WHERE id=$1`, [orderId]);
  const quote = await labels.replaceSellerLabelQuote({ ...input, shipmentId: orderId, rates: [
    { objectId: "rate-1", amountCents: 725, currency: "usd", carrier: "UPS", service: "Ground", label: "UPS Ground" },
  ] }, first);
  assert.equal(quote.outcome, "changed");
  const missing = await first.db.query(`SELECT public.grainline_order_seller_label_claim('maker',$1,NULL) AS result`, [orderId]);
  assert.equal(missing.rows[0].result.reason, "rate_required");
  const buy = client => labels.claimSellerLabelPurchase({ ...input, rateObjectId: "rate-1" }, client);
  const ship = client => manual.transitionSellerOrderFulfillment({ ...input,
    action: "shipped", trackingCarrier: "USPS", trackingNumber: "MANUAL123" }, client);
  await first.db.query("BEGIN");
  const winner = await (labelFirst ? buy : ship)(first);
  assert.equal(winner.outcome, labelFirst ? "claimed" : "changed");
  if (labelFirst) assert.equal(winner.amountCents, 725);
  const waiting = (labelFirst ? ship : buy)(second).catch(error => ({ error }));
  const result = await commitAfterWait(first.db,second.db,waiting);
  assert.deepEqual(result, { outcome: "conflict", reason: labelFirst ? "label_claim_active" : "state_changed" });
  const row = (await owner.query(`SELECT "labelClaimStatus","trackingNumber","fulfillmentStatus","shippingAmountCents"
    FROM public."Order" WHERE id=$1`, [orderId])).rows[0];
  assert.deepEqual(row, { labelClaimStatus: labelFirst ? "PROVIDER_PENDING" : null,
    trackingNumber: labelFirst ? null : "MANUAL123", fulfillmentStatus: labelFirst ? "PENDING" : "SHIPPED",
    shippingAmountCents: 900 });
}

await owner.connect();
const withRefunds = process.argv.includes("--with-refunds");
const refundDir = join(findRepositoryRoot(), "prisma/staged", refundMigration);
const refundSql = withRefunds ? readFileSync(join(refundDir, "migration.sql"), "utf8") : "";
if (withRefunds) assert.deepEqual(refundSql.match(/^(?:BEGIN|COMMIT|ROLLBACK);/gm), ["BEGIN;", "COMMIT;"]);
const lab = mkdtempSync(join(tmpdir(), "grainline-labels-"));
try {
  const [info] = (await owner.query(`SELECT current_user,current_database() AS db,
    current_setting('server_version') AS version, current_setting('grainline.disposable_lab',true) AS marker,
    to_regclass('public."_prisma_migrations"') AS ledger`)).rows;
  assertDisposablePostgresTarget(target.href, info.version, { expectedMajor: "17" });
  assert.equal(info.current_user, "ci");
  assert.equal(info.db, "grainline_ci");
  assert.equal(info.marker, withRefunds && !process.argv.includes("--held") ? "refund_ordering" : "label_claims");
  const root = findRepositoryRoot();
  const name = PACKAGE_MIGRATION;
  const staged = join(root, "prisma/staged", name);
  const migration = readFileSync(join(staged, "migration.sql"), "utf8");
  assert.equal(migration.match(/^BEGIN;|^COMMIT;/gm)?.join(" "), "BEGIN; COMMIT;");
  const directory = join(lab, "prisma/migrations", name);
  const held = process.argv.includes("--held");
  const caseName = CASE_MIGRATION;
  const migrations = join(lab, "prisma/migrations");
  cpSync(join(root, "prisma/migrations"), migrations, {
    recursive: true, filter: path => !held || !HELD_MIGRATIONS.includes(basename(path)),
  });
  for (const file of ["prisma/schema.prisma", "scripts/provision-runtime-db-role.sql"]) {
    cpSync(join(root, file), join(lab, file));
  }
  if (held) {
    assert.equal(info.ledger, null, "--held requires a new empty lab");
    const result = await applyFullMigrationChain({
      adapter: createPostgresAdapter(owner), repositoryRoot: root, migrationRoot: migrations,
      engine: "postgresql", ...createCiRoleScriptCallbacks(),
    });
    assert.equal(result.migrationCount, EXPECTED_SOURCE_COUNT - HELD_MIGRATIONS.length);
  }
  assert.equal((await owner.query('SELECT EXISTS (SELECT FROM public."User") AS populated')).rows[0].populated, false);
  await owner.query(`ALTER ROLE grainline_app_runtime LOGIN PASSWORD '${app.password}';
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      SELECT k,k,k||'@example.test','Fixture','USER',false,now(),now() FROM (VALUES ('buyer'),('maker')) s(k);
    INSERT INTO public."SellerProfile" (id,"userId","displayName","displayNameNormalized","createdAt","updatedAt")
      VALUES ('shop','maker','Maker','maker',now(),now());
    INSERT INTO public."SellerProfilePrivate" ("sellerProfileId","updatedAt")
      VALUES ('shop',now()) ON CONFLICT DO NOTHING;
    INSERT INTO public."Listing" (id,"sellerId",title,description,"priceCents",currency,status,
      "listingType","stockQuantity","isPrivate","createdAt","updatedAt")
      VALUES ('piece','shop','Test','Fixture',10000,'usd','ACTIVE','IN_STOCK',1,false,now(),now())`);
  const a = await connect();
  const b = await connect();
  await assert.rejects(buildGate(a.db), /readiness gate stopped/);
  await owner.query(`UPDATE public."SellerProfilePrivate" SET "shipFromLine1"='1 Origin',
    "shipFromCity"='Austin',"shipFromState"='TX',"shipFromPostal"='78701',
    "shipFromCountry"='US',"shipFromPhone"='+15125550123' WHERE "sellerProfileId"='shop'`);
  const manifest = new URL(import.meta.resolve("prisma/package.json"));
  const cli = fileURLToPath(new URL(JSON.parse(readFileSync(manifest, "utf8")).bin.prisma, manifest));
  let prismaRoot = lab;
  const inspect = async (requested) => {
    const destination = mkdtempSync(join(lab, "inspection-"));
    const report = await inspectPackageRelease(owner, root, destination, requested);
    return { destination, report };
  };
  const prisma = (...args) => execFileSync(process.execPath,
    [cli, "migrate", ...args, "--schema", join(prismaRoot, "prisma/schema.prisma")], {
      cwd: root, timeout: 30000, encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: lab, DATABASE_URL: target.href, DIRECT_URL: target.href,
        CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1" },
    });
  if (held) {
    await assert.rejects(inspect(), /Apply the Case correction separately first/);
    assert.deepEqual(await auditGrants(deriveGrantInventory(lab)), []);
    await assert.rejects(owner.query(migration), /Pending-order Case eligibility required/);
    await owner.query("ROLLBACK");
    const recorded = [];
    await deployReviewedTarget(owner, target.href, root, lab, caseName, (step, report) => recorded.push([step, report.target]));
    assert.deepEqual(recorded, [["before", caseName], ["after", null]]);
    cpSync(join(root, "prisma/migrations", caseName), join(migrations, caseName), { recursive: true });
    prismaRoot = lab;
    console.log("PG17 held release rejected premature package install and applied only Case prerequisite");
  }
  const predecessorInventory = deriveGrantInventory(lab);
  assert.deepEqual(await auditGrants(predecessorInventory), []);
  await checkPrice(b, "price-current");
  // Start the provider request on the unmodified predecessor.
  const legacy = { actorUserId: "maker", orderId: "preupgrade" };
  await seedOrder(legacy.orderId);
  const rate = { objectId: "rate-original", amountCents: 725, currency: "usd", label: "UPS Ground" };
  assert.equal((await labels.replaceSellerLabelQuote({
    ...legacy, shipmentId: "before", rates: [rate],
  }, a)).outcome, "changed");
  const previous = loadWithStubs("src/lib/orderParticipantDetailAuthority.ts", {
    ...imports, "@/lib/shipping-token": { PACKAGE_FULFILLMENT: false },
    "@/lib/orderLabelAuthority": legacyLabels,
    "@/lib/orderParticipantDetailState": await import("../../src/lib/orderParticipantDetailState.ts"),
  });
  assert.deepEqual((await previous.readSellerOrderDetail("maker", legacy.orderId, a)).packages, []);
  assert.deepEqual((await previous.readBuyerOrderDetail("buyer", legacy.orderId, a)).packages, []);
  const priorSale = () => previous.readSellerOrderDetail("maker", legacy.orderId, a);
  assert.equal((await priorSale()).labelHeld, false);
  const pending = await labels.claimSellerLabelPurchase({ ...legacy, rateObjectId: rate.objectId }, a);
  assert.equal(pending.outcome, "claimed");

  assert.equal((await legacyLabels.sellerLabelPreflight(legacy, b)).reason, "label_claim_active");
  assert.equal((await priorSale()).labelHeld, true, "legacy reload while a provider request is pending");
  await assertPostageQueue(a, legacy.orderId, true);
  const legacyKey = { ...legacy, claimId: pending.claimId, claimGeneration: pending.claimGeneration };
  await a.db.query("BEGIN");
  try {
    assert.equal((await legacyLabels.recordSellerLabelProviderResult({ ...legacyKey, outcome: "AMBIGUOUS" }, a)).outcome, "ambiguous");
    assert.equal((await priorSale()).labelHeld, true, "legacy reload after an uncertain purchase");
    await assertPostageQueue(a, legacy.orderId, true, true);
    assert.equal(await previous.readSellerOrderDetail("buyer", legacy.orderId, a), null);
    assert.equal("labelHeld" in await previous.readBuyerOrderDetail("buyer", legacy.orderId, a), false);
  } finally {
    await a.db.query("ROLLBACK");
  }
  await a.db.query("BEGIN");
  try {
    assert.equal((await legacyLabels.recordSellerLabelProviderResult({ ...legacyKey, outcome: "REJECTED" }, a)).outcome, "released");
    assert.equal((await priorSale()).labelHeld, false, "confirmed rejection releases the order");
    await assertPostageQueue(a, legacy.orderId, false);
  } finally {
    await a.db.query("ROLLBACK");
  }
  console.log("PG17 seller reload distinguished open, pending, uncertain and rejected label purchases before upgrade");

  // Try a complete predecessor purchase inside a rollback. Leave the real
  // fixture in flight across installation and repeat the read afterwards.
  const receipt = {
    ...legacy, claimId: pending.claimId, claimGeneration: pending.claimGeneration,
    outcome: "SUCCESS", transactionId: "legacytx", labelUrl: "https://example.test/legacy",
    rateObjectId: rate.objectId, amountCents: 725, currency: "usd", carrier: "UPS", trackingNumber: "PRIOR1",
  };
  await a.db.query("BEGIN");
  try {
    assert.equal((await legacyLabels.recordSellerLabelProviderResult(receipt, a)).outcome, "recorded");
    assert.equal((await legacyLabels.sellerLabelDownload(legacy, a)).transactionId, receipt.transactionId);
    assert.equal((await legacyLabels.sellerLabelDownload({ ...legacy, actorUserId: "buyer" }, a)).outcome, "unauthorized");
    assert.equal((await legacyLabels.sellerLabelDownload({ ...legacy, packageId: randomUUID() }, a)).outcome, "conflict");
  } finally {
    await a.db.query("ROLLBACK");
  }

  cpSync(staged, directory, { recursive: true });
  const artifacts = listMigrationArtifacts(lab);
  const candidate = artifacts.at(-1);
  assert.equal(candidate.name, name);
  assert.equal(candidate.checksum, PACKAGE_SHA);
  assert.equal(candidate.sql, migration);
  assert.ok(migration.startsWith("BEGIN;\n") && migration.endsWith("\nCOMMIT;\n"));
  const sql = migration.slice("BEGIN;\n".length, -"\nCOMMIT;\n".length);
  const inventory = deriveGrantInventory(lab);
  const ledger = async recorded => {
    const rows = (await owner.query(`SELECT migration_name,checksum,applied_steps_count,
      finished_at IS NOT NULL AND rolled_back_at IS NULL AS finished
      FROM public."_prisma_migrations" ORDER BY migration_name`)).rows;
    const expected = recorded ? artifacts : artifacts.slice(0,-1);
    rows.sort((a,b) => a.migration_name.localeCompare(b.migration_name, "en"));
    assert.deepEqual(rows, expected.map(m => ({ migration_name: m.name, checksum: m.checksum,
      applied_steps_count: m === candidate && !held ? 0 : 1, finished: true })));
  };
  await ledger(false);
  const predecessors = async () => (await owner.query(`
    SELECT oid, prosrc, proacl, proparallel FROM pg_proc WHERE proname IN
      ('grainline_order_seller_fulfillment_transition','grainline_order_seller_label_claim',
       'grainline_order_label_clawback_claim_batch','grainline_order_seller_label_provider_record',
       'grainline_order_buyer_detail_v4','grainline_case_open','grainline_order_refund_blocks_fulfillment','grainline_order_seller_label_download',
       'grainline_order_label_ambiguous_claim_read','grainline_order_label_ambiguous_release','grainline_order_ops_health_summary','grainline_order_staff_page') ORDER BY oid`)).rows;
  const baseline = await predecessors();
  assert.equal(baseline.length, 12);
  if (withRefunds) {
    // The guard is shared with receipt confirmation. A legacy direct grant
    // must fail the whole upgrade and leave the original predicate intact.
    await owner.query("BEGIN");
    try {
      await owner.query(`GRANT EXECUTE ON FUNCTION public.grainline_order_refund_blocks_fulfillment(
        text,text,timestamp without time zone,boolean,integer,integer) TO grainline_app_runtime`);
      await assert.rejects(owner.query(refundSql.replace(/^(?:BEGIN|COMMIT);/gm, "")), /Unexpected refund handoff predicate or grants/);
    } finally {
      await owner.query("ROLLBACK");
    }
    assert.deepEqual(await predecessors(), baseline);
    await owner.query("BEGIN");
    try {
      await owner.query("ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO grainline_direct_upload_cleanup_v2");
      await assert.rejects(owner.query(refundSql.replace(/^(?:BEGIN|COMMIT);/gm, "")), /Unexpected refund execution grant/);
    } finally {
      await owner.query("ROLLBACK");
    }
    // Simulate a failed final check after installing in the opposite order.
    // DDL stays inside this transaction. Neither draft enters Prisma history.
    await owner.query("BEGIN");
    try {
      await owner.query(refundSql.replace(/^(?:BEGIN|COMMIT);/gm, ""));
      await owner.query(sql);
      await owner.query("SET LOCAL search_path TO DEFAULT");
      const locked = await owner.query(`
        SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace
          AND relname IN ('RefundObservation','RefundInspection','OrderPackage') AND relrowsecurity AND relforcerowsecurity
          ORDER BY relname`);
      assert.deepEqual(locked.rows.map(row => row.relname), ["OrderPackage", "RefundInspection", "RefundObservation"]);
      const issues = await auditGrants(inventory);
      assert.ok(issues.includes("live DB has untracked grainline_* function grainline_refund_create_allowed"));
      console.log("PG17 package-only grant inventory refused the unregistered refund draft");
    } finally {
      await owner.query("ROLLBACK");
    }
    assert.deepEqual(await predecessors(), baseline);
    assert.deepEqual((await owner.query(`SELECT to_regclass('public."RefundObservation"') AS refunds,
      to_regclass('public."RefundInspection"') AS inspections, to_regclass('public."OrderPackage"') AS packages`)).rows,
      [{ refunds: null, inspections: null, packages: null }]);
    await ledger(false);
    assert.deepEqual(await auditGrants(predecessorInventory), []);
    console.log("PG17 refund-first and package installation rolled back together");
  }
  const failPermissionAudit = async () => {
    await owner.query("BEGIN");
    try {
      await owner.query(sql);
      // Match the audit connection's ordinary namespace for policy expressions.
      await owner.query("SET LOCAL search_path TO DEFAULT");
      await owner.query('ALTER TABLE public."OrderPackage" NO FORCE ROW LEVEL SECURITY');
      const issues = await auditGrants(inventory);
      if (issues.length) throw new Error(issues.join("\n"));
    } finally {
      await owner.query("ROLLBACK");
    }
  };
  await owner.query("BEGIN");
  try {
    await owner.query("GRANT EXECUTE ON FUNCTION public.grainline_order_seller_label_download(text,text) TO grainline_staff_read_runtime");
    await assert.rejects(owner.query(sql), /Label download predecessor drift/);
  } finally {
    await owner.query("ROLLBACK");
  }
  // A broad default grant must abort before COMMIT, even with a normal deploy.
  await owner.query("BEGIN");
  await owner.query("ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO grainline_staff_read_runtime");
  await assert.rejects(owner.query(sql), /Unexpected package execution grant/);
  await owner.query("ROLLBACK");
  await assert.rejects(failPermissionAudit(), /OrderPackage must have FORCE ROW LEVEL SECURITY/);
  assert.deepEqual(await predecessors(), baseline);
  assert.equal((await owner.query(`SELECT to_regclass('public."OrderPackage"') AS ledger`)).rows[0].ledger, null);
  assert.deepEqual(await auditGrants(predecessorInventory), []);
  if (held) {
    await assert.rejects(inspect(refundMigration), /Apply the package preparation separately first/);
    const reports = [];
    const release = () => deployReviewedTarget(owner, target.href, root, lab, name, (step, report) => reports.push([step, report.target]));
    prismaRoot = await release();
    await release();
    assert.deepEqual(reports, [["before", name], ["after", null], ["before", null], ["after", null]]);
    await ledger(true);
    await assert.rejects(inspect(caseName), /superseded by package release/);
    const after = await inspect();
    assert.deepEqual(after.report, { state: "installed", target: null, checksum: PACKAGE_SHA });
    await owner.query('ALTER TABLE public."OrderPackage" RENAME TO "OrderPackageMissing"');
    try {
      await assert.rejects(inspect(), /Package table and ledger disagree/);
    } finally {
      await owner.query('ALTER TABLE public."OrderPackageMissing" RENAME TO "OrderPackage"');
    }
    await owner.query('ALTER TABLE public."OrderPackage" NO FORCE ROW LEVEL SECURITY');
    try {
      await assert.rejects(inspect(), /Package grant audit failed/);
    } finally {
      await owner.query('ALTER TABLE public."OrderPackage" FORCE ROW LEVEL SECURITY');
    }
    assert.equal((await inspect()).report.target, null);
    console.log("PG17 Prisma applied the staged package file with unrelated migrations held");
  } else {
    await owner.query(migration);
    await ledger(false);
  }
  const packageOid = async () => (await owner.query(
    `SELECT 'public."OrderPackage"'::regclass::oid AS id`)).rows[0].id;
  const installed = await packageOid();
  if (!held) {
    // Simulate losing the release process between database commit and resolve.
    const recover = async () => {
      await ledger(false);
      assert.equal(sha256(readFileSync(candidate.file)), candidate.checksum);
      const postflight = migration.match(/DO \$postflight\$[\s\S]*?END \$postflight\$;/gu);
      assert.equal(postflight?.length, 1);
      await owner.query(postflight[0]);
      assert.deepEqual(await auditGrants(deriveGrantInventory(lab)), []);
      prisma("resolve", "--applied", name);
      await ledger(true);
    };
    await owner.query('ALTER TABLE public."OrderPackage" NO FORCE ROW LEVEL SECURITY');
    await assert.rejects(recover(), /Package table must remain owner only/);
    await owner.query('ALTER TABLE public."OrderPackage" FORCE ROW LEVEL SECURITY');
    await owner.query("BEGIN");
    try {
      await owner.query("ALTER FUNCTION public.grainline_next_package(text) COST 99");
      await assert.rejects(recover(), /Package routine definitions changed/);
    } finally {
      await owner.query("ROLLBACK");
    }
    await recover();
    assert.equal(await packageOid(), installed);
    console.log("PG17 interrupted migration recorded through Prisma after permission repair");
  }
  await provePackageGrants(inventory);
  await verifyHandoffMethods(a.db);
  console.log("PG17 combined upgrade rolled back on failed permission audit and retried cleanly");
  await checkPrice(b, "price-draft");
  await race(a, b, true);
  await race(b, a, false);
  // A worker may have stopped on an old single-label order before the upgrade.
  await owner.query("BEGIN");
  try {
    await owner.query(`SET LOCAL TIME ZONE 'America/Chicago';
      INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
        VALUES ('legacy-agent','legacy-agent','legacy-agent@example.test','Fixture','EMPLOYEE',false,now(),now())`);
    for (const [minutes, expected] of [[29, "conflict"], [31, "ready"]]) {
      await owner.query(`UPDATE public."Order" SET "labelClaimStartedAt"=(now() AT TIME ZONE 'UTC')-$2*interval '1 minute'
        WHERE id=$1`, [legacy.orderId, minutes]);
      const { rows } = await owner.query(
        "SELECT public.grainline_order_label_ambiguous_claim_read($1,$2,$3,$4) AS r",
        ["legacy-agent", legacy.orderId, pending.claimId, pending.claimGeneration]);
      assert.equal(rows[0].r.outcome, expected);
    }
  } finally {
    await owner.query("ROLLBACK");
  }
  const legacySale = await participant.readSellerOrderDetail("maker", legacy.orderId, a);
  assert.equal(legacySale.labelHeld, true);
  assert.equal(legacySale.labelDownloadAllowed, false);
  assert.deepEqual(legacySale.packages, []);
  const buyerView = await participant.readBuyerOrderDetail("buyer", legacy.orderId, a);
  assert.deepEqual(buyerView.packages, []);
  assert.equal("labelHeld" in buyerView, false);
  assert.deepEqual((await a.db.query("SELECT public.grainline_order_packages('buyer',$1) AS state",
    [legacy.orderId])).rows[0].state, { held: false, packages: [] });
  assert.equal(await participant.readSellerOrderDetail("buyer", legacy.orderId, a), null);
  // Settle the original provider reply after upgrading, without buying again.
  const completed = await labels.recordSellerLabelProviderResult(receipt, b);
  assert.equal((await legacyLabels.sellerLabelDownload(legacy, a)).transactionId, receipt.transactionId);
  assert.equal(completed.outcome, "recorded");
  assert.deepEqual(await orderPackages("maker", legacy.orderId, a), []);
  assert.equal((await labels.sellerLabelDownload(legacy, a)).transactionId, "legacytx");
  assert.equal((await labels.sellerLabelDownload({ ...legacy, packageId: randomUUID() }, a)).outcome, "unauthorized");
  console.log("PG17 pre-upgrade pending purchase settled with the original single label");
  const { staffDb, staff, staffClient } = await packages(a, b, async () => {
    // Pause after one label. A subsequent migration run must preserve both units.
    const snapshot = async () => (await owner.query(
      `SELECT * FROM public."OrderPackage" ORDER BY id`)).rows;
    const before = await snapshot();
    assert.equal(before.length, 2);
    assert.equal(before.filter(row => row.transactionId).length, 1);
    await ledger(true);
    prisma("status");
    prisma("deploy");
    await ledger(true);
    assert.deepEqual(await auditGrants(inventory), []);
    assert.equal(await packageOid(), installed);
    assert.deepEqual(await snapshot(), before);
    console.log("PG17 paused after first box, both package records survived Prisma deploy");
  }, async staff => {
    cpSync(refundDir, join(migrations, refundMigration), { recursive: true });
    const combined = deriveGrantInventory(lab);
    const reports = [];
    const release = () => deployReviewedTarget(owner, target.href, root, lab, refundMigration,
      (phase, report) => reports.push([phase, report.state, report.target]));
    if (held) {
      await assert.rejects(inspect(CART_MIGRATION), /refund lifecycle separately/);
      prismaRoot = await release();
      assert.deepEqual(reports, [["before","installed",refundMigration],["after","refunds-installed",null]]);
      await assert.rejects(inspect(), /superseded by refund/);
      await owner.query("ALTER FUNCTION public.grainline_refund_inspection_begin(text,text) COST 99");
      try {
        await assert.rejects(release(), /readiness gate stopped/);
      } finally {
        await owner.query("ALTER FUNCTION public.grainline_refund_inspection_begin(text,text) COST 100");
      }
      await owner.query('ALTER TABLE public."RefundObservation" NO FORCE ROW LEVEL SECURITY');
      try {
        await assert.rejects(release(), /readiness gate stopped/);
      } finally {
        await owner.query('ALTER TABLE public."RefundObservation" FORCE ROW LEVEL SECURITY');
      }
    } else {
      prismaRoot = lab;
      prisma("deploy");
    }
    prisma("status");
    const refundLedger = async () => (await owner.query(`SELECT checksum, applied_steps_count, finished_at,
      'public."RefundInspection"'::regclass::oid AS inspection, 'public."RefundObservation"'::regclass::oid AS observation
      FROM public._prisma_migrations WHERE migration_name=$1 AND rolled_back_at IS NULL`, [refundMigration])).rows;
    const committed = await refundLedger();
    assert.equal(committed.length, 1);
    assert.equal(committed[0].checksum, listMigrationArtifacts(lab).find(m => m.name === refundMigration).checksum);
    assert.equal(committed[0].applied_steps_count, 1);
    assert.ok(committed[0].finished_at);
    await verifyRefundReadiness(a.db, "ci");
    await verifyRefundReadiness(staff, "ci");
    // PL/pgSQL can retain the expected definition after a column drifts.
    for (const column of ["holdKey", "recheckStartedAt"]) {
      await owner.query(`ALTER TABLE public."RefundInspection" RENAME "${column}" TO obsolete`);
      try {
        for (const client of [a.db, staff]) {
          await assert.rejects(verifyRefundReadiness(client, "ci"), /readiness gate stopped/);
        }
      } finally {
        await owner.query(`ALTER TABLE public."RefundInspection" RENAME obsolete TO "${column}"`);
      }
    }
    const absent = await owner.query(`SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace
      AND proname IN ('grainline_order_staff_match_test_refunds','grainline_order_staff_refund_snapshot',
        'grainline_refund_match_version','grainline_refund_interrupted_match')`);
    assert.deepEqual(absent.rows, []);
    assert.deepEqual(await auditGrants(combined), []);
    await owner.query("GRANT EXECUTE ON FUNCTION public.grainline_order_staff_mark_reviewed(text,text) TO grainline_staff_read_runtime");
    await assert.rejects(verifyRefundReadiness(staff, "ci"), /readiness gate stopped/);
    if (held) await assert.rejects(release(), /readiness gate stopped/);
    assert.match((await auditGrants(combined)).join("\n"), /effective function authority drifted: .*grainline_order_staff_mark_reviewed\(/);
    await owner.query(`REVOKE EXECUTE ON FUNCTION public.grainline_refund_create_allowed(text,text,text) FROM grainline_app_runtime;
      REVOKE EXECUTE ON FUNCTION public.grainline_order_staff_review_version(text,text) FROM grainline_staff_read_runtime`);
    await assert.rejects(verifyRefundReadiness(a.db, "ci"), /readiness gate stopped/);
    const failures = (await auditGrants(combined)).join("\n");
    assert.match(failures, /grainline_refund_create_allowed.*lacks EXECUTE/);
    assert.match(failures, /grainline_staff_read_runtime effective function authority drifted/);
    assert.doesNotMatch(failures, /grainline_order_staff_review_version/);
    // A restart after postflight failure must not recreate either table.
    prisma("deploy");
    assert.deepEqual(await refundLedger(), committed);
    await createCiRoleScriptCallbacks().convergeRoles(createPostgresAdapter(owner), findRepositoryRoot(), { migration: null });
    assert.deepEqual(await auditGrants(combined), []);
    if (held) {
      await release();
      assert.deepEqual(reports.slice(2), [["before","refunds-installed",null],["after","refunds-installed",null]]);
    }
    assert.deepEqual(await refundLedger(), committed);
    console.log("PG17 staged refunds applied, grant drift detected and repaired");
    // Replay must never create stock for an order that consumed none.
    const paidId = await paidPackageOrder(a, "restock");
    assert.deepEqual((await owner.query(`SELECT quantity, "listingSnapshot"->>'listingType' AS type
      FROM public."OrderItem" WHERE "orderId"=$1`, [paidId])).rows, [{ quantity: 2, type: "IN_STOCK" }]);
    for (const [id, type] of [["refundmade", "MADE_TO_ORDER"], [paidId, "IN_STOCK"], ["refundlegacy", null]]) {
      if (id !== paidId) {
        await seedOrder(id);
        await owner.query(`UPDATE public."Order" SET "stripePaymentIntentId"='pi_'||id WHERE id=$1`, [id]);
        if (type) await owner.query(`UPDATE public."OrderItem" SET "listingSnapshot"=jsonb_build_object('listingType',$2::text)
          WHERE "orderId"=$1`, [id, type]);
      }
      const quantity = async () => (await owner.query(`SELECT "stockQuantity" FROM public."Listing" WHERE id='piece'`)).rows[0].stockQuantity;
      const before = await quantity();
      const { claim } = (await a.db.query("SELECT public.grainline_seller_refund_claim('maker',$1) AS claim", [id])).rows[0];
      assert.equal(claim.action, "claimed");
      const begin = async () => (await a.db.query(
        "SELECT public.grainline_refund_inspection_begin($1,$2) AS key",
        [claim.claimId, claim.idempotencyScope])).rows[0].key;
      const finish = async (key, conflict, ref = null, scope = claim.idempotencyScope) => (await a.db.query(
        "SELECT public.grainline_refund_inspection_finish($1,$2,$3,$4,$5) AS ok",
        [claim.claimId, scope, key, conflict, ref])).rows[0].ok;
      const heldForReview = async () => (await owner.query(
        "SELECT public.grainline_refund_needs_review($1) AS held", [id])).rows[0].held;
      const ref = id === paidId ? "re_restock" : "re_" + id;
      const ticket = await begin();
      assert.equal(await begin(), "busy");
      assert.equal(await finish(ticket, false, ref), true);
      const again = await begin();
      assert.match(again, /^recheck:[a-f0-9]{64}:[a-f0-9-]{36}$/);
      assert.equal(await begin(), "busy");
      const first = again.split(":").at(-1);
      assert.notEqual(ticket, first);
      assert.equal(await finish(first, false), false);
      assert.equal(await finish(first, false, "re_wrong"), false);
      assert.equal(await finish(first, false, ref), true);
      const next = await begin();
      assert.match(next, /^recheck:/);
      const hold = next.split(":").at(-1);
      assert.notEqual(first, hold);
      assert.equal(await finish(first, false, ref), false);
      if (id === "refundlegacy") {
        await owner.query(`UPDATE public."RefundInspection" SET "recheckStartedAt"=now()-interval '11 minutes'
          WHERE "orderId"=$1`, [id]);
        assert.match(await begin(), /^locked:/);
        assert.equal(await finish(hold, false, ref), false);
      }
      for (const action of ["recorded", "replay"]) {
        const { result } = (await a.db.query(`SELECT public.grainline_seller_refund_record(
          'maker',$1,$2::bigint,$3,'succeeded',$4,$5) AS result`, [
          claim.claimId, claim.claimGeneration, ref,
          // Two $100 units plus two $61 labels, less 5% on goods.
          id === paidId ? "trr_restock" : null, id === paidId ? 31200 : null,
        ])).rows[0];
        assert.equal(result.action, action);
        assert.equal(await quantity(), before + (type === "IN_STOCK" ? 2 : 0));
      }
      assert.equal(await begin(), null);
      assert.equal(await finish(hold, true, null, "stale"), false);
      assert.equal(await heldForReview(), true);
      if (id === "refundmade") {
        assert.equal(await finish(hold, false, ref), true);
        assert.equal(await heldForReview(), false);
      } else if (id === "refundlegacy") {
        assert.equal(await finish(hold, false, ref), false);
        assert.equal(await heldForReview(), true);
      } else {
        assert.equal(await finish(hold, true), true);
        assert.equal(await finish(hold, true), true);
        assert.equal(await heldForReview(), true);
        assert.equal(await quantity(), before + 2);
        console.log("PG17 recorded one two-unit refund and retained a delayed inspection conflict");
      }
    }
    console.log("Refund replay restored only purchased stock");
    // Inspect the exact staged ledger before the separate postage experiment.
    if (held) {
      const clients = [a.db, staff];
      for (const client of clients) await assert.rejects(buildGate(client), /writer or RLS differs/);
      await provePaidCartRemainder({ owner, direct: target, target: app, root, lab, inspect });
      for (const client of clients) await buildGate(client);
      await owner.query('ALTER TABLE public."OrderPackage" NO FORCE ROW LEVEL SECURITY');
      try {
        for (const client of clients) await assert.rejects(buildGate(client), /readiness gate stopped/);
      } finally {
        await owner.query('ALTER TABLE public."OrderPackage" FORCE ROW LEVEL SECURITY');
      }
      for (const client of clients) await buildGate(client);
      console.log("PG17 complete app build refused missing package FORCE on both logins");
      const writer = "public.grainline_stripe_checkout_order_create(text,bigint,text,text,timestamp without time zone,jsonb)";
      await owner.query(`GRANT EXECUTE ON FUNCTION ${writer} TO grainline_staff_read_runtime`);
      try {
        await assert.rejects(buildGate(staff), /writer or RLS differs/);
      } finally {
        await owner.query(`REVOKE EXECUTE ON FUNCTION ${writer} FROM grainline_staff_read_runtime`);
      }
      console.log("PG17 paid cart build check rejected predecessor and staff grant drift on real logins");
    }
  });
  await verifyQuoteRetention(a);
  await mixedPackages(a, b);
  await interruptPackages(a, b, staffDb);
  await verifyDownloadHolds(a, b, legacy);
  const page = (scope, n = 1, size = 50) => staff.readStaffOrderPage("agent", scope, n, size, staffClient);
  const queue = await page("LABEL_REVIEW");
  assert.equal(queue.totalCount, await labelReviewCount(a.db));
  assert.equal(queue.orders.find(row => row.id === "interrupt-ambiguous")?.labelReview, "purchase");
  assert.equal(queue.orders.find(row => row.id === "interrupt-refund")?.labelReview, "cost");
  assert.equal(queue.orders.some(row => row.id === "interrupt-rejected"), false);
  assert.equal(queue.orders.some(row => row.id === "worker-stop"), false);
  for (const n of [1, 2]) {
    const single = await page("LABEL_REVIEW", n, 1);
    assert.equal(single.totalCount, queue.totalCount);
    assert.deepEqual(single.orders, [queue.orders[n - 1]]);
  }
  for (const scope of ["ALL", "REVIEW_NEEDED"]) {
    const expected = (await owner.query(`SELECT id FROM public."Order"
      WHERE $1::boolean OR "reviewNeeded" ORDER BY "createdAt" DESC,id DESC`, [scope === "ALL"])).rows;
    const unchanged = await page(scope);
    assert.equal(unchanged.totalCount, expected.length);
    assert.deepEqual(unchanged.orders.map(row => row.id), expected.slice(0, 50).map(row => row.id));
    assert.ok(unchanged.orders.every(row => !("labelReview" in row)));
  }
  console.log("PG17 separate purchase and deduction reviews matched the alert, pagination and earlier queues");
  console.log("PG17 label claims passed with both lock orders and separate runtime sessions");
} finally {
  rmSync(lab, { recursive: true, force: true });
  await Promise.all([...connections, owner].map(db => db.end()));
}

async function packages(a, b, afterPause, installRefunds) {
  await assert.rejects(a.db.query('SELECT * FROM public."OrderPackage"'), { code: "42501" });
  await assert.rejects(a.db.query("SELECT public.grainline_next_package('x')"), { code: "42501" });
  const orderId = await paidPackageOrder(a);
  const read = (actor = "maker", order = orderId) => orderPackages(actor, order, b);
  const staffUrl = new URL(target);
  staffUrl.username = "grainline_staff_read_runtime";
  staffUrl.password = randomUUID();
  await owner.query(`ALTER ROLE grainline_staff_read_runtime LOGIN PASSWORD '${staffUrl.password}';
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
      VALUES ('agent','agent','agent@example.test','Fixture','EMPLOYEE',false,now(),now())`);
  const staffDb = new pg.Client({ connectionString: staffUrl.href });
  await staffDb.connect();
  connections.push(staffDb);
  for (const client of [a.db, staffDb]) {
    await assert.rejects(client.query("SELECT public.grainline_label_download_allowed($1)", [orderId]), { code: "42501" });
    await verifyPackageReadiness(client, "ci");
    await assert.rejects(buildGate(client), /Refund readiness gate stopped/);
  }
  for (const [damage, restore, client] of [
    ["GRANT EXECUTE ON FUNCTION public.grainline_label_download_allowed(text) TO grainline_app_runtime",
     "REVOKE EXECUTE ON FUNCTION public.grainline_label_download_allowed(text) FROM grainline_app_runtime", a.db],
    ["GRANT EXECUTE ON FUNCTION public.grainline_order_staff_page(text,text,integer,integer) TO grainline_staff_read_runtime",
     "REVOKE EXECUTE ON FUNCTION public.grainline_order_staff_page(text,text,integer,integer) FROM grainline_staff_read_runtime", staffDb],
    ["GRANT EXECUTE ON FUNCTION public.grainline_order_label_ambiguous_claim_read(text,text,text,bigint) TO grainline_app_runtime",
     "REVOKE EXECUTE ON FUNCTION public.grainline_order_label_ambiguous_claim_read(text,text,text,bigint) FROM grainline_app_runtime", a.db],
    ["GRANT EXECUTE ON FUNCTION public.grainline_order_label_ambiguous_release(text,text,text,bigint,text,text) TO grainline_staff_read_runtime",
     "REVOKE EXECUTE ON FUNCTION public.grainline_order_label_ambiguous_release(text,text,text,bigint,text,text) FROM grainline_staff_read_runtime", staffDb],
    ['ALTER TABLE public."OrderItem" DISABLE TRIGGER grainline_package_seed',
     'ALTER TABLE public."OrderItem" ENABLE TRIGGER grainline_package_seed', a.db],
    ['GRANT SELECT (tracking) ON public."OrderPackage" TO grainline_app_runtime',
     'REVOKE SELECT (tracking) ON public."OrderPackage" FROM grainline_app_runtime', a.db],
    ["REVOKE EXECUTE ON FUNCTION public.grainline_order_staff_packages(text,text) FROM grainline_staff_read_runtime",
     "GRANT EXECUTE ON FUNCTION public.grainline_order_staff_packages(text,text) TO grainline_staff_read_runtime", staffDb],
  ]) {
    await owner.query(damage);
    try {
      await assert.rejects(verifyPackageReadiness(client, "ci"), /readiness gate stopped/);
    } finally {
      await owner.query(restore);
    }
    await verifyPackageReadiness(client, "ci");
  }
  console.log("PG17 package build guard passed both logins and refused missing triggers and grant drift");
  const query = "SELECT public.grainline_order_staff_packages($1,$2) AS packages";
  await assert.rejects(a.db.query(query, ["agent",orderId]), { code: "42501" });
  await assert.rejects(staffDb.query('SELECT * FROM public."OrderPackage"'), { code: "42501" });
  const tracking = async actor => (await staffDb.query(query, [actor, orderId])).rows[0].packages;
  assert.equal(await tracking("buyer"), null);
  assert.equal(await tracking("maker"), null);
  const staff = loadWithStubs("src/lib/orderStaffReadAuthority.ts", {
    ...imports, "@/lib/shipping-token": { PACKAGE_FULFILLMENT: true },
    "@/lib/orderStaffReadState": await import("../../src/lib/orderStaffReadState.ts"),
    "@/lib/prismaRawSqlError": await import("../../src/lib/prismaRawSqlError.ts"),
  });
  const staffClient = new PrismaClient({ adapter: new PrismaPg({ connectionString: staffUrl.href }) });
  connections.push({ end: () => staffClient.$disconnect() });
  await proveBanCheckoutRepair(a.db, staffClient);
  const staffRead = () => staff.readStaffOrderDetail("agent", orderId, staffClient);
  const planned = await read();
  const voidQuery = "SELECT public.grainline_order_staff_package_void($1,$2,$3,$4) AS status";
  const voidArgs = id => ["agent", orderId, id, "Carrier confirmed cancellation"];
  const reconcile = async id => (await staffDb.query(voidQuery, voidArgs(id))).rows[0].status;
  const oldVoid = () => staffDb.query("SELECT public.grainline_order_staff_record_label_voided('agent',$1)", [orderId]);
  assert.deepEqual(planned.map(p => p.unit), [1,2]);
  assert.deepEqual(await read("unknown"), []);
  assert.deepEqual(await read("maker","price-draft"), []);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: app.href }) });
  const receipts = new Map();
  let beforeDownload;
  const keys = new Set();
  const charges = [];
  const reversalReceipts = [];
  const emails = [];
  const deps = {
    ...imports, zod: { z }, "@/lib/db": { prisma }, "@/lib/httpStatus": http, "@/lib/privateResponse": responses,
    "@/lib/requestBody": body, "@/lib/shippingQuoteState": shipping, "@/lib/shipping-token": { PACKAGE_FULFILLMENT: true },
    "@clerk/nextjs/server": { auth: () => ({ userId: "maker" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: () => ({ id: "maker" }), isAccountAccessError: () => false },
    "@/lib/ratelimit": { safeRateLimit: () => ({ success: true }) },
    "@/lib/serverErrorLogger": { logServerError: error => { throw error; } },
    "@/lib/shippoRateEvidence": await import("../../src/lib/shippoRateEvidence.ts"),
    "@/lib/labelClawbackProvider": await import("../../src/lib/labelClawbackProvider.ts"),
    "@/lib/labelClawbackState": await import("../../src/lib/labelClawbackState.ts"),
    "@/lib/email": { renderOrderShippedEmail: options => {
      assert.equal(options.multiplePackages, true);
      assert.equal(options.carrier, null);
      assert.equal(options.trackingNumber, null);
      return {};
    } },
    "@/lib/emailOutbox": { enqueueEmailOutboxOnce: email => { emails.push(email); return {}; } },
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { ORDER_FULFILLMENT: "order_fulfillment" } },
    "@/lib/stripe": { stripe: { transfers: { createReversal: (transfer, params, options) => {
      keys.add(options.idempotencyKey);
      charges.push(params.amount);
      const receipt = { id: "trr_lab" + charges.length, currency: "usd", transfer, ...params, created: Math.floor(Date.now()/1000) };
      reversalReceipts.push({ ...receipt, object:"transfer_reversal", balance_transaction:"txn_d"+charges.length,
        source_refund:null });
      return receipt;
    } } } },
    "@/lib/shippo": {
      normalizeShippoRateCurrency: value => value.toLowerCase(),
      shippoCredentialTestMode: () => true, classifyShippoTransactionStatus: status => status,
      shippoRatesMultiPiece: ({ parcels }) => {
        assert.deepEqual(parcels, [{ weight: { value: 45360, unit: "g" }, length: "70", width: "50", height: "30" }]);
        const n = receipts.size + 1;
        return { shipmentId: "shipment-" + n, rates: [
          { objectId: "rate-" + n, amount: 6100, currency: "USD", provider: "UPS", servicelevel_name: "Ground" },
        ] };
      },
      shippoRequest: (path, options) => {
        if (!options) {
          const receipt = receipts.get(path.split("/").pop());
          return beforeDownload ? beforeDownload().then(() => receipt) : receipt;
        }
        const { rate, metadata } = JSON.parse(options.body);
        const n = receipts.size + 1;
        assert.equal(rate, "rate-" + n);
        const receipt = { status: "SUCCESS", test: true, object_id: "txn-" + n, metadata,
          tracking_number: "TRACK" + n, label_url: "https://example.test/label-" + n,
          rate: { test: true, object_id: rate, amount: "61.00", currency: "USD", provider: "UPS" } };
        receipts.set(receipt.object_id, receipt);
        return receipt;
      },
    },
  };
  deps["@/lib/orderLabelAuthority"] = loadWithStubs("src/lib/orderLabelAuthority.ts", deps);
  deps["@/lib/orderLabelFinalization"] = loadWithStubs("src/lib/orderLabelFinalization.ts", deps);
  const route = "src/app/api/orders/[id]/label/route.ts";
  const load = paused => loadWithStubs(route, { ...deps, "@/lib/shipping-token": {
    PACKAGE_FULFILLMENT: true, PER_UNIT_SHIPPING: !paused, PACKAGE_QUOTES_PAUSED: paused,
  } });
  let { POST, GET } = load(false);
  const params = { params: Promise.resolve({ id: orderId }) };
  const post = data => POST(new Request("https://example.test/label", {
    method: "POST", body: JSON.stringify(data),
  }), params);
  try {
    const details = loadWithStubs("src/lib/orderParticipantDetailAuthority.ts", {
      ...deps, "@/lib/orderParticipantDetailState": await import("../../src/lib/orderParticipantDetailState.ts"),
    });
    const input = { actorUserId: "maker", orderId };
    const track = { action: "shipped", trackingCarrier: "UPS", trackingNumber: "EXTERNAL1" };
    assert.equal((await manual.transitionSellerOrderFulfillment({ ...input, ...track }, a)).outcome, "conflict");
    assert.equal((await post({})).status, 409);
    assert.equal((await post({ packageId: planned[1].id })).status, 409);
    for (const [index, parcel] of planned.entries()) {
      const packageId = parcel.id;
      const quote = await post({ packageId });
      assert.equal(quote.status, 202, await quote.clone().text());
      const [rate] = (await quote.json()).rates;
      const purchase = { packageId, rateObjectId: rate.objectId, expectedAmountCents: rate.amountCents };
      const results = await Promise.all([post(purchase),post(purchase)]);
      assert.deepEqual(results.map(r => r.status).sort(), [200,409], await Promise.all(results.map(r => r.text())));
      if (!index) {
        ({ POST, GET } = load(true));
        await afterPause();
      }
      const download = query => GET(new Request("https://example.test/label" + query), params);
      assert.equal((await download("")).status, 404);
      assert.equal((await download("?package=" + packageId + "&package=" + planned[0].id)).status, 404);
      assert.equal((await download("?package=" + planned[0].id)).headers.get("location"), "https://example.test/label-1");
      if (!index) {
        // A different session commits a hold during the carrier read.
        // No redirect, and a retry must skip the carrier.
        let lookups = 0;
        beforeDownload = async () => {
          lookups++;
          await owner.query(`UPDATE public."Order" SET "sellerRefundId"='pending',"sellerRefundLockedAt"=now()
            WHERE id=$1 AND "sellerRefundId" IS NULL`, [orderId]);
        };
        try {
          for (let attempt = 0; attempt < 2; attempt++) {
            const held = await download("?package=" + packageId);
            assert.equal(held.status, 404);
            assert.equal(held.headers.has("location"), false);
            assert.equal(lookups, 1);
          }
        } finally {
          beforeDownload = undefined;
          await owner.query(`UPDATE public."Order" SET "sellerRefundId"=NULL,"sellerRefundLockedAt"=NULL
            WHERE id=$1 AND "sellerRefundId"='pending'`, [orderId]);
        }
        assert.equal((await download("?package=" + packageId)).headers.get("location"), "https://example.test/label-1");
        console.log("PG17 label redirect rechecked a hold committed during the carrier read and skipped retry lookup");
      }
      assert.equal(receipts.size, index + 1);
      assert.equal(charges.length, index + 1);
      assert.equal(emails.length, index);
      const sale = await details.readSellerOrderDetail("maker", orderId);
      assert.equal(sale.labelStatus, "PURCHASED");
      assert.equal(sale.labelDownloadAllowed, true);
      assert.equal(sale.items[0].id, parcel.itemId);
      assert.deepEqual(sale.packages, await read());
      const purchaseView = await details.readBuyerOrderDetail("buyer", orderId);
      assert.equal(purchaseView.fulfillmentStatus, index ? "SHIPPED" : "PENDING");
      assert.equal(purchaseView.caseOpenLabelBlocked, false);
      assert.equal("labelHeld" in purchaseView, false);
      assert.equal("labelDownloadAllowed" in purchaseView, false);
      const buyerShipping = await b.db.query("SELECT public.grainline_order_packages('buyer',$1) AS state", [orderId]);
      assert.equal("downloadAllowed" in buyerShipping.rows[0].state, false);
      assert.deepEqual(purchaseView.packages, await read("buyer"));
      const staffView = await staffRead();
      assert.deepEqual(staffView.packages, await tracking("agent"));
      assert.deepEqual(staffView.packages.map(p => p.tracking), ["TRACK1",index ? "TRACK2" : null]);
      assert.deepEqual(Object.keys(staffView.packages[0]).sort(), ["carrier","itemId","labelPackageId","replacement","tracking","unit","voided"]);
      await owner.query(`UPDATE public."User" SET banned=true WHERE id='agent'`);
      assert.equal(await staffRead(), null);
      await owner.query(`UPDATE public."User" SET banned=false WHERE id='agent'`);
      if (index === 0) {
        await owner.query(`UPDATE public."Order" SET "estimatedDeliveryDate"=now()-interval '1 day' WHERE id=$1`, [orderId]);
        const releaseSql = `SELECT public.grainline_order_label_ambiguous_release(
          $1,$2,$3,$4,'PROVIDER_ERROR',$5) AS result`;
        for (const outcome of ["AMBIGUOUS", "REJECTED"]) {
          // Releasing the ambiguous purchase keeps its independent staff review.
          await assertPostageQueue(b, orderId, false, outcome === "REJECTED");
          const next = planned[1].id;
          const nextRate = { packageId: next, objectId: "retry-" + outcome, amountCents: 6100, currency: "usd", label: "UPS Ground" };
          assert.equal((await labels.replaceSellerLabelQuote({ ...input, shipmentId: "retry", rates: [nextRate] }, a)).outcome, "changed");
          const checkPending = async () => {
            assert.equal((await download("?package=" + packageId)).headers.get("location"), "https://example.test/label-1");
            assert.equal(await reconcile(packageId), "active_clawback");
            await assert.rejects(oldVoid(), { code: "23514" });
          };
          if (outcome === "REJECTED") {
            const claim = await labels.claimSellerLabelPurchase({ ...input, rateObjectId: nextRate.objectId }, a);
            assert.equal(claim.outcome, "claimed");
            await checkPending();
            assert.equal((await labels.recordSellerLabelProviderResult({ ...input, claimId: claim.claimId,
              claimGeneration: claim.claimGeneration, outcome }, b)).outcome, "released");
          } else {
            // A priced receipt without our claim metadata must hold the second
            // label, even if the maker immediately retries from another tab.
            let attempts = 0;
            const unbound = loadWithStubs(route, { ...deps, "@/lib/shippo": {
              ...deps["@/lib/shippo"],
              shippoRequest: async () => {
                attempts++;
                await checkPending();
                return { status: "SUCCESS", test: true, object_id: "unknown-transaction",
                  tracking_number: "UNCONFIRMED", label_url: "https://example.test/unknown",
                  rate: { object_id: nextRate.objectId, amount: "61.00", currency: "USD", provider: "UPS" } };
              },
            } });
            const buy = () => unbound.POST(new Request("https://example.test/label", { method: "POST",
              body: JSON.stringify({ packageId: next, rateObjectId: nextRate.objectId, expectedAmountCents: 6100 }) }), params);
            const uncertain = await buy();
            assert.equal(uncertain.status, 502, await uncertain.clone().text());
            assert.equal((await uncertain.json()).checkLabelStatus, true);
            assert.equal((await buy()).status, 409);
            assert.deepEqual([attempts, charges.length, emails.length], [1, 1, 0]);
            assert.deepEqual((await read()).map(row => row.tracking), ["TRACK1", null]);
            const claim = (await owner.query(`SELECT "labelClaimId" AS "claimId", "labelClaimGeneration"::int AS "claimGeneration",
              "labelClaimStatus" AS status FROM public."Order" WHERE id=$1`, [orderId])).rows[0];
            assert.equal(claim.status, "PROVIDER_AMBIGUOUS");
            assert.equal((await details.readSellerOrderDetail("maker", orderId)).labelHeld, true);
            await assertPostageQueue(b, orderId, true, true);
            console.log("PG17 unbound receipt blocked retry, deduction and shipment without losing the first label");
            const args = ["agent", orderId, claim.claimId, claim.claimGeneration, "a".repeat(64)];
            assert.equal((await details.readBuyerOrderDetail("buyer", orderId)).caseOpenLabelBlocked, true);
            assert.equal((await download("?package=" + packageId)).headers.get("location"), "https://example.test/label-1");
            for (const db of [a.db, staffDb]) await assert.rejects(db.query(releaseSql, args), { code: "42501" });
            const release = async values => (await owner.query(releaseSql, values)).rows[0].result;
            assert.equal(await release(["buyer", ...args.slice(1)]), null);
            assert.equal((await release([...args.slice(0,3),claim.claimGeneration + 1,args[4]])).outcome, "conflict");
            await owner.query("BEGIN");
            try {
              await owner.query(`UPDATE public."Order" SET "shippoTransactionId"='unmatched' WHERE id=$1`, [orderId]);
              assert.equal((await release(args)).outcome, "conflict");
            } finally {
              await owner.query("ROLLBACK");
            }
            assert.equal((await release(args)).outcome, "released");
            assert.equal((await release(args)).outcome, "conflict");
          }
          assert.equal((await details.readBuyerOrderDetail("buyer", orderId)).caseOpenLabelBlocked, false, outcome);
          assert.equal(await saleHeld(b, orderId), false);
          assert.equal((await download("?package=" + packageId)).headers.get("location"), "https://example.test/label-1");
        }
        console.log("PG17 first label remained available through two later failures, with exact owner recovery");
        await b.db.query("BEGIN");
        try {
          const opened = await b.db.query(`SELECT * FROM public.grainline_case_open(
            'buyer',$1,'NOT_RECEIVED','Only one of two boxes has arrived so far.')`, [orderId]);
          assert.equal(opened.rowCount, 1);
          assert.equal((await labels.sellerLabelPreflight(input,b)).reason, "active_case");
          assert.deepEqual(await labels.sellerLabelDownload({ ...input, packageId }, b),
            { outcome: "conflict", reason: "label_unavailable" });
        } finally {
          await b.db.query("ROLLBACK");
        }
      }
      const state = (await owner.query(`SELECT "fulfillmentStatus","shippingAmountCents","reviewNeeded","reviewNote",
        (SELECT count(*)::int FROM public."Notification" WHERE link='/dashboard/orders/'||$1) n
        FROM public."Order" WHERE id=$1`, [orderId])).rows[0];
      assert.match(state.reviewNote, /AMBIGUOUS LABEL RESOLVED/);
      assert.deepEqual(state, { fulfillmentStatus: index ? "SHIPPED" : "PENDING", shippingAmountCents: 12200, reviewNeeded: true, reviewNote: state.reviewNote, n: index });
      assert.equal((await post(purchase)).status, 409);
      assert.equal((await labels.sellerLabelDownload({ ...input, actorUserId: "buyer", packageId }, b)).outcome, "unauthorized");
    }
    const audit = await owner.query(`SELECT action,metadata->>'newStatus' AS status FROM public."SystemAuditLog"
      WHERE "targetId"=$1 AND id LIKE 'order-label-audit:%' ORDER BY action`, [orderId]);
    assert.deepEqual(audit.rows, [{ action: "ORDER_FULFILLMENT_TRANSITION", status: "SHIPPED" },
      { action: "ORDER_PACKAGE_LABEL_RECORDED", status: "PENDING" }]);
    const exports = loadWithStubs("src/lib/orderParticipantExportAuthority.ts", {
      ...deps, "@/lib/orderParticipantExportState": await import("../../src/lib/orderParticipantExportState.ts"),
    });
    const buyer = (await exports.exportBuyerOrders("buyer")).find(row => row.id === orderId);
    const seller = (await exports.exportSellerOrders("maker")).find(row => row.id === orderId);
    assert.deepEqual(buyer.packages.map(p => p.trackingNumber), ["TRACK1","TRACK2"]);
    assert.ok(buyer.packages.every(p => !("postageCents" in p)));
    for (const exported of [buyer, seller]) {
      assert.equal("labelHeld" in exported, false);
      assert.equal("labelDownloadAllowed" in exported, false);
      assert.equal("downloadAllowed" in exported, false);
      assert.ok(exported.packages.every(p => !("held" in p) && !("id" in p) && !("transactionId" in p)));
    }
    assert.deepEqual(seller.packages.map(p => p.postageCents), [6100,6100]);
    assert.equal(keys.size, 2);
    assert.deepEqual(charges,[6100,6100]);
    assert.deepEqual((await read("buyer")).map(p => [p.tracking, p.cents]), [["TRACK1",null],["TRACK2",null]]);
    assert.deepEqual((await read()).map(p => p.cents), [6100,6100]);
    assert.equal((await owner.query(`SELECT count(DISTINCT "reversalId") FROM public."OrderPackage"`)).rows[0].count,"2");
    for (const [index, parcel] of planned.entries()) {
      const download = await GET(new Request("https://example.test/label?package=" + parcel.id), params);
      assert.equal(download.headers.get("location"), "https://example.test/label-" + (index + 1));
    }
    const first = planned[0].id, second = planned[1].id;
    const refund = async expected => {
      await a.db.query("BEGIN");
      try {
        const check = await a.db.query("SELECT public.grainline_seller_refund_preflight('maker',$1) AS decision", [orderId]);
        assert.equal(check.rows[0].decision, expected);
        const row = await a.db.query("SELECT public.grainline_seller_refund_claim('maker',$1) AS claim", [orderId]);
        if (expected === "LABEL_BLOCKED") assert.equal(row.rows[0].claim, null);
        else assert.equal(row.rows[0].claim.refundAmountCents, 32250);
      } finally {
        await a.db.query("ROLLBACK");
      }
    };
    await refund("LABEL_BLOCKED");
    await assert.rejects(a.db.query(voidQuery, voidArgs(first)), { code: "42501" });
    await assert.rejects(staffDb.query(voidQuery, ["buyer", ...voidArgs(first).slice(1)]), { code: "42501" });
    await assert.rejects(oldVoid(), { code: "23514" });
    assert.equal(await reconcile(randomUUID()), "not_purchased");
    const status = async () => (await owner.query('SELECT "labelStatus" FROM public."Order" WHERE id=$1', [orderId])).rows[0].labelStatus;
    const pdf = id => GET(new Request("https://example.test/label?package=" + id), params);
    // Submit a real staff action with quote issuance paused. Use the staged
    // package authority here, before any draft postage routines are installed.
    const actions = await rehearsalActions(prisma, staffClient, { stage: "paused", userId: "agent", orderId });
    const priorNote = (await staffRead()).reviewNote;
    assert.match((await actions.voidBox(first, false, "📦".repeat(5))).error, /evidence/);
    assert.equal((await staffRead()).reviewNote, priorNote);
    assert.deepEqual(await actions.voidBox(first), { ok: true });
    assert.ok((await staffRead()).reviewNote.includes(first + ": Carrier confirmed cancellation"));
    assert.equal(await reconcile(first), "not_purchased");
    assert.equal(await status(), "PURCHASED");
    await refund("LABEL_BLOCKED");
    assert.equal((await pdf(first)).status, 403);
    assert.equal((await pdf(second)).headers.get("location"), "https://example.test/label-2");
    assert.deepEqual((await staffRead()).packages.map(p => p.labelPackageId), [null, second]);
    assert.deepEqual((await read("buyer")).map(p => p.voided), [true, false]);
    await assert.rejects(oldVoid(), { code: "23514" });
    const shipment = async () => (await owner.query(`SELECT "fulfillmentStatus","shippedAt","estimatedDeliveryDate",
      (SELECT count(*) FROM public."Notification" WHERE link='/dashboard/orders/'||$1) AS alerts
      FROM public."Order" WHERE id=$1`, [orderId])).rows[0];
    const before = await shipment();
    assert.equal(before.fulfillmentStatus, "SHIPPED");
    assert.ok(before.shippedAt);
    const updateTracking = (packageId, overrides = {}) => manual.transitionSellerOrderFulfillment({
      ...input, packageId, replacement: true, action: "shipped", trackingCarrier: "UPS",
      trackingNumber: "UPDATED1", ...overrides,
    }, a);
    assert.equal((await updateTracking(first, { actorUserId: "buyer" })).outcome, "unauthorized");
    assert.equal((await updateTracking(first, { replacement: false })).outcome, "conflict");
    assert.equal((await updateTracking(second)).outcome, "conflict");
    for (const change of [
      `"fulfillmentStatus"='DELIVERED',"deliveredAt"=now()`,
      `"sellerRefundId"='pending',"sellerRefundLockedAt"=now()`,
      `"buyerDataPurgedAt"=now()`,
    ]) {
      await a.db.query("BEGIN");
      try {
        // Exercise these states using the fixture owner for setup only.
        await owner.query(`UPDATE public."Order" SET ${change} WHERE id=$1`, [orderId]);
        assert.equal((await updateTracking(first)).outcome, "conflict");
      } finally {
        await a.db.query("ROLLBACK");
        await owner.query(`UPDATE public."Order" SET "fulfillmentStatus"='SHIPPED',"deliveredAt"=NULL,
          "sellerRefundId"=NULL,"sellerRefundLockedAt"=NULL,"buyerDataPurgedAt"=NULL WHERE id=$1`, [orderId]);
      }
    }
    assert.equal((await updateTracking(first)).outcome, "package_recorded");
    assert.equal((await updateTracking(first)).outcome, "conflict");
    assert.deepEqual(await shipment(), before);
    assert.equal((await read("buyer"))[0].tracking, "UPDATED1");
    assert.equal((await staffRead()).packages[0].tracking, "UPDATED1");
    assert.equal((await pdf(first)).status, 403);
    assert.equal((await pdf(second)).headers.get("location"), "https://example.test/label-2");
    await refund("LABEL_BLOCKED");
    assert.equal(await reconcile(second), "updated");
    assert.equal(await status(), "VOIDED");
    // Package-only predecessor. The separate refund lifecycle draft must hold
    // this case for seller accounting before any real provider request.
    await refund("READY");
    if (withRefunds) {
      const deductions = async () => (await owner.query(`
        SELECT "stripeTransferId", "stripeChargeId", "labelClawbackGeneration",
          (SELECT SUM(cents)::int FROM public."OrderPackage"
           WHERE "orderId"=o.id AND "reversalId" IS NOT NULL) AS deducted
        FROM public."Order" o WHERE id=$1`, [orderId])).rows[0];
      const beforeRefunds = await deductions();
      assert.ok(beforeRefunds.stripeTransferId);
      assert.equal(beforeRefunds.deducted, 12200);
      assert.ok(beforeRefunds.labelClawbackGeneration > 0);
      await seedOrder("oldreview");
      await owner.query(`UPDATE public."Order" SET "reviewNeeded"=true,"reviewNote"='original'
        WHERE id='oldreview'`);
      await installRefunds(staffDb);
      await verifyStaffReviewUpgrade(staffDb);
      const postageReview = async () => (await staffDb.query(`SELECT
        public.grainline_order_staff_review_reason('agent',$1) AS reason,
        public.grainline_order_staff_review_version('agent',$1) IS NOT NULL AS dismissible`, [orderId])).rows[0];
      assert.deepEqual(await postageReview(), { reason: "postage", dismissible: false });
      const { comparePostageEvidence } = await import("../../src/lib/postageReview.ts");
      const labels = (await owner.query(`SELECT p.id AS "packageId",p."transactionId",p."reversalId",p.cents,o.currency
        FROM public."OrderPackage" p JOIN public."Order" o ON o.id=p."orderId"
        WHERE p."orderId"=$1 AND p."voidedAt" IS NOT NULL ORDER BY p.unit`, [orderId])).rows;
      assert.equal(labels.length, 2);
      const original = { transferId: beforeRefunds.stripeTransferId, destination: "acct_proof" };
      const credits = labels.map(({transactionId}, i) => ({ transactionId, currency: "usd", cents: 6100,
        id: "credit" + i, status: "credited" }));
      const { checkPostageTransfers, comparePostageCorrections } = await import("../../src/lib/postageTransfers.ts");
      const transfer = { object:"transfer", id:"tr_proof", source_transaction:"ch_proof", destination:"acct_proof",
        balance_transaction:"txn_sale", amount:30000, amount_reversed:12200, reversed:false, livemode:false,
        created:Math.floor(Date.now()/1000)-60, currency:"usd" };
      const expected = { ...original, live:false, orderId, chargeId:beforeRefunds.stripeChargeId,
        labels:labels.map((label,i) => ({ ...label, repaymentId:"tr_maker"+i })) };
      const reimbursements = labels.map(({reversalId}, i) => ({ ...transfer, id:"tr_maker"+i,
        source_transaction:null, amount:6100, amount_reversed:0, balance_transaction:"txn_pay"+i,
        created:Math.floor(Date.now()/1000), metadata:{reason:"postage_reimbursement",
          orderId, reversalId, transferId:original.transferId} }));
      const verified = checkPostageTransfers(expected, transfer, reversalReceipts, reimbursements);
      assert.equal(verified.state, "verified");
      const { repayments } = verified;
      const snapshot = { ...original, labels, credits, repayments };
      assert.equal(comparePostageEvidence({ ...snapshot, credits: [credits[1]] }).state, "review");
      assert.equal(comparePostageEvidence({ ...snapshot, repayments: [repayments[0], repayments[0]] }).state, "conflict");
      assert.equal(comparePostageEvidence(snapshot).state, "matched");
      assert.deepEqual(await postageReview(), { reason: "postage", dismissible: false });
      await provePostageRecords(a.db, staffDb, staffUrl, orderId, snapshot);
      await proveLargeCorrectionInventory();
      // A $2.50 correction covers the first box's reversal only. It must
      // never replace the original receipt or clear the separate credit issue.
      const correction = { packageId:labels[0].packageId, reversedCents:250,
        repaymentReversalId:"trr_return", correctionId:"tr_correction" };
      const changed = [{...reimbursements[0],amount_reversed:250},reimbursements[1]];
      const returned = { ...reversalReceipts[0], id:correction.repaymentReversalId, transfer:changed[0].id,
        amount:250, created:changed[0].created+1, balance_transaction:"txn_return" };
      const fixed = { ...reimbursements[0], id:correction.correctionId, amount:250, created:returned.created+1,
        balance_transaction:"txn_corrected", metadata:{reason:"postage_correction",orderId,
          packageId:correction.packageId,repaymentId:changed[0].id,repaymentReversalId:returned.id} };
      const compare = link => comparePostageCorrections({...expected,corrections:[link]}, transfer,
        reversalReceipts,changed,[returned],[fixed]);
      assert.deepEqual(compare({...correction,packageId:labels[1].packageId}),{state:"conflict"});
      assert.deepEqual(compare(correction),{state:"compared",packages:[{packageId:labels[0].packageId,correctedCents:250}]});
      const {recordPostageCorrections} = await import("../../src/lib/postageProvider.ts");
      const {source} = correctionClient({original:transfer,deductions:reversalReceipts,repayments:changed,
        reversals:[returned],fixes:[fixed]});
      const write = fn => recordPostageCorrections({...expected,corrections:[correction]},source,fn);
      const peer = new pg.Client({connectionString:target.href});
      await peer.connect();
      try {
        for (const client of [a.db,staffDb]) {
          await assert.rejects(saveCorrections(client,orderId,transfer.id,expected.chargeId,{}),{code:"42501"});
          await assert.rejects(client.query('SELECT * FROM public."PostageReference"'),{code:"42501"});
        }
        // A correction to box one cannot rely on a changed sibling, even
        // when the provider snapshot for the corrected box is still exact.
        await owner.query("BEGIN");
        try {
          const sibling = await owner.query(`UPDATE public."PostageEvidence"
            SET credit=sha256('different-credit'::bytea) WHERE parcel=$1 AND "acknowledgedAt" IS NOT NULL`,
            [labels[1].packageId]);
          assert.equal(sibling.rowCount,1);
          assert.equal(await write(saveCorrections.bind(null,owner)),"conflict");
          assert.equal((await owner.query('SELECT FROM public."PostageEvidence" WHERE correction IS NOT NULL')).rowCount,0);
        } finally {
          await owner.query("ROLLBACK");
        }
        for (const patch of [{reversedCents:249},{repaymentId:changed[1].id},{correctionId:changed[1].id},
          {repaymentReversalId:labels[1].reversalId}]) {
          assert.equal(await write((o,t,c,rows)=>{
            Object.assign(rows[correction.packageId],patch);
            return saveCorrections(owner,o,t,c,rows);
          }),"conflict");
        }
        assert.equal(await write((o,t,c,rows)=>saveCorrections(owner,o,t,c,{...rows,extra:{}})),"conflict");
        assert.equal(await write((o,t,c,rows)=>{
          delete rows[labels[1].packageId];
          return saveCorrections(owner,o,t,c,rows);
        }),"conflict");
        assert.equal((await owner.query('SELECT FROM public."PostageEvidence" WHERE correction IS NOT NULL')).rowCount,0);
        const outcomes = await Promise.all([owner,peer].map(db=>write(saveCorrections.bind(null,db))));
        assert.deepEqual(outcomes.sort(),["recorded","replay"]);
        const recorded = () => owner.query(`SELECT "comparedAt"::text, "correctedCents",
          octet_length(correction) AS bytes FROM public."PostageEvidence" WHERE parcel=$1`,[correction.packageId]);
        const firstWrite = (await recorded()).rows;
        assert.equal(firstWrite[0].bytes,32);
        assert.equal(firstWrite[0].correctedCents,250);
        assert.equal(await write(saveCorrections.bind(null,owner)),"replay");
        assert.equal(await write((o,t,c,rows)=>{
          rows[correction.packageId].correctionId="tr_different";
          return saveCorrections(owner,o,t,c,rows);
        }),"conflict");
        assert.deepEqual((await recorded()).rows,firstWrite);
      } finally {
        await peer.end();
      }
      const afterComparison = (await staffDb.query(
        "SELECT public.grainline_postage_panel('checker',$1) AS panel",[orderId])).rows[0].panel;
      assert.equal(afterComparison.closeVersion,null);
      assert.deepEqual(afterComparison.entries.find(e=>e.parcel===correction.packageId).issues,
        {reversedCents:250,creditChanged:true,pairChanged:true,comparedCents:250});
      assert.deepEqual(await postageReview(), { reason:"postage", dismissible:false });
      const saved = new Map(["NODE_ENV","POSTAGE_REHEARSAL","ADMIN_PIN_COOKIE_SECRET"]
        .map(key => [key,process.env[key]]));
      try {
        process.env.ADMIN_PIN_COOKIE_SECRET = randomUUID();
        process.env.NODE_ENV="test";
        process.env.POSTAGE_REHEARSAL="1";
        await provePackageDeletion(prisma, staffDb, a.db, staffClient);
        await provePostageRace(staffDb);
      } finally {
        for (const [key,value] of saved) {
          if (value === undefined) delete process.env[key]; else process.env[key]=value;
        }
      }
      const staffOrder = await staffRead();
      assert.equal(staffOrder.reviewVersion, null);
      assert.match(staffOrder.reviewReason, /carrier credit/);
      // A replacement and an active sibling must not hide an earlier void.
      await seedOrder("partialvoid", true);
      await owner.query(`UPDATE public."Order" SET "reviewNeeded"=true, "labelClawbackGeneration"=2, "labelStatus"='PURCHASED'
        WHERE id='partialvoid'`);
      await owner.query(`UPDATE public."OrderPackage" SET
        "claimId"='partialclaim'||unit,"transactionId"=lpad(unit::text,32,'0'),
        "rateId"='partialrate'||unit, cents=725,carrier='UPS',tracking='PARCEL'||unit,
        "reversalId"='trr_partial'||unit,"completedAt"=now(),
        "voidedAt"=CASE WHEN unit=1 THEN now() END
        WHERE "orderId"='partialvoid'`);
      const evidence = async () => (await owner.query(`SELECT parcel,cents,
        purchase=sha256(convert_to(lpad('1',32,'0'),'UTF8')) AS correct,credit IS NULL AS pending
        FROM public."PostageEvidence" WHERE "orderId"='partialvoid'`)).rows;
      const captured = await evidence();
      assert.equal(captured.length, 1);
      assert.deepEqual(captured[0], { parcel: captured[0].parcel, cents: 725, correct: true, pending: true });
      const partial = await staff.readStaffOrderDetail("agent","partialvoid",staffClient);
      assert.deepEqual(partial.packages.map(p => p.voided), [true,false]);
      assert.match(partial.reviewReason, /carrier credit/);
      assert.equal(partial.reviewVersion, null);
      // Match account deletion's rate and tracking cleanup. Do not retain
      // package PII to keep a payment review open.
      await owner.query(`UPDATE public."Order" SET "shippoRateObjectId"=NULL,
        "trackingNumber"=NULL, "trackingCarrier"=NULL WHERE id='partialvoid'`);
      assert.equal((await owner.query(`SELECT count(*)::int n FROM public."OrderPackage"
        WHERE "orderId"='partialvoid'`)).rows[0].n, 0);
      assert.deepEqual(await evidence(), captured);
      const transactionId = "1".padStart(32,"0");
      const reversalId = "trr_partial1";
      const refundId = "f".repeat(32);
      const lookup = await owner.query("SELECT * FROM public.grainline_postage_resolve($1,$2)",
        [transactionId,reversalId]);
      const [resolved] = lookup.rows;
      assert.deepEqual(lookup.rows, [{ orderId:"partialvoid", packageId:captured[0].parcel,
        transferId:"tr_partialvoid", chargeId:"ch_partialvoid", cents:725, currency:"usd" }]);
      const latePair = async (credit, repayment, refund = refundId) => (await owner.query(
        "SELECT public.grainline_postage_record_pair($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result",
        [resolved.orderId,resolved.packageId,transactionId,reversalId,resolved.transferId,resolved.chargeId,
          resolved.cents,resolved.currency,credit,repayment,refund])).rows[0].result;
      assert.equal(await latePair("newcredit","tr_correction"),"conflict");
      assert.equal(await latePair("newcredit","tr_new","refund0"), "conflict");
      assert.equal(await latePair(credits[0].id, "tr_new"), "conflict");
      assert.equal(await latePair("newcredit", repayments[0].id), "conflict");
      assert.deepEqual(await evidence(), captured);
      // Rejoin synthetic incoming records after the tracking rows are gone.
      const { reconcilePostagePair } = await import("../../src/lib/postageProvider.ts");
      const lateTransfer = { ...transfer, id: "tr_partialvoid", source_transaction:"ch_partialvoid",
        amount:10000, amount_reversed:725, balance_transaction:"txn_partial" };
      const lateReaders = {
        shippoKey:"shippo_test_fixture",
        request:async () => Response.json({ object_id:refundId, transaction:transactionId, status:"SUCCESS", test:true }),
        transfers:{
          retrieve:async id => id === lateTransfer.id ? lateTransfer : {
            ...lateTransfer, id:"tr_new", source_transaction:null, amount:725, amount_reversed:0,
            balance_transaction:"txn_repaid", created:lateTransfer.created+2,
            metadata:{ reason:"postage_reimbursement", reversalId, orderId:"partialvoid", transferId:"tr_partialvoid" },
          },
          retrieveReversal:async () => ({ id:"trr_partial1", object:"transfer_reversal",
            amount:725, currency:"usd", balance_transaction:"txn_cost", transfer:"tr_partialvoid",
            created:lateTransfer.created+1, source_refund:null,
            metadata:{ reason:"label_cost_deduction", orderId:"partialvoid" } }),
        },
      };
      const box = { ...resolved, destination:"acct_proof", live:false, label:{
        packageId:resolved.packageId, cents:resolved.cents, currency:resolved.currency,
        transactionId, reversalId, refundId, repaymentId:"tr_new",
      } };
      const billing = { id:"newcredit", status:"posted", transactionId,
        refundId, currency:"usd", cents:725, live:false };
      const writes = [];
      const save = async receipt => {
        const result = await owner.query(
          "SELECT public.grainline_postage_record_pair($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result",
          [receipt.orderId,receipt.packageId,receipt.transactionId,receipt.reversalId,
            receipt.transferId,receipt.chargeId,receipt.cents,receipt.currency,
            receipt.creditId,receipt.repaymentId,receipt.refundId]);
        writes.push(result.rows[0].result);
        if (writes.length === 1) throw new Error("Simulated lost commit response");
        return result.rows[0].result;
      };
      assert.equal(await reconcilePostagePair(box,null,lateReaders,save),"needs_billing");
      assert.equal(await reconcilePostagePair({...box,orderId:"other"},billing,lateReaders,save),"conflict");
      assert.equal(await reconcilePostagePair(box,billing,{...lateReaders,
        request:async()=>new Response(null,{status:503})},save),"unavailable");
      assert.deepEqual(writes,[]);
      assert.deepEqual(await evidence(), captured);
      assert.equal(await reconcilePostagePair(box,billing,lateReaders,save),"unavailable");
      assert.equal(await reconcilePostagePair(box,billing,lateReaders,save),"replay");
      assert.deepEqual(writes,["recorded","replay"]);
      const lateReview = async version => (await staffDb.query(
        "SELECT public.grainline_postage_review('checker','partialvoid',$1,$2) AS result",
        [captured[0].parcel,version])).rows[0].result;
      const pendingConfirmation = await lateReview(null);
      assert.equal(pendingConfirmation.state, "matched");
      const { recheckPostageCredit } = await import("../../src/lib/postageProvider.ts");
      const prior = { orderId:resolved.orderId,packageId:resolved.packageId,live:false,transactionId,refundId,
        creditId:billing.id,cents:resolved.cents };
      const reversal = async () => ({...billing,status:"reversed"});
      const report = challengePostage.bind(null,owner);
      assert.equal(await recheckPostageCredit(prior,reversal,async change=>{
        assert.equal(await report(change),"challenged");
        throw new Error("Lost challenge response");
      }),"unavailable");
      assert.equal(await recheckPostageCredit(prior,reversal,report),"challenged");
      assert.deepEqual(await lateReview(pendingConfirmation.version), {state:"challenged"});
      assert.equal((await owner.query(`SELECT FROM public."AdminAuditLog"
        WHERE action='ACKNOWLEDGE_POSTAGE_PAIR' AND "targetId"='partialvoid'`)).rowCount,0);
      const scrubbed = await staff.readStaffOrderDetail("agent","partialvoid",staffClient);
      assert.match(scrubbed.reviewReason, /carrier credit/);
      assert.equal(scrubbed.reviewVersion, null);
      for (const client of [a.db, staffDb]) await verifyRefundReadiness(client, "ci");
      const review = async () => (await owner.query(`SELECT "reviewNeeded","reviewNote",xmin::text
        FROM public."Order" WHERE id=$1`, [orderId])).rows;
      const originalReview = await review();
      assert.equal(originalReview.length, 1);
      assert.equal(originalReview[0].reviewNeeded, true);
      assert.equal((await staffDb.query(
        "SELECT public.grainline_order_staff_mark_reviewed_v2('agent',$1,$2) AS result",
        [orderId, "0".repeat(64)])).rows[0].result, "unchanged");
      await assert.rejects(staffDb.query("SELECT public.grainline_order_staff_mark_reviewed('agent',$1)", [orderId]), { code: "42501" });
      assert.deepEqual(await review(), originalReview);
      for (const client of [a.db, staffDb]) {
        await assert.rejects(client.query('SELECT * FROM public."RefundInspection"'), { code: "42501" });
        await assert.rejects(client.query('SELECT * FROM public."RefundObservation"'), { code: "42501" });
        await assert.rejects(client.query('SELECT * FROM public."OrderPackage"'), { code: "42501" });
      }
      await refund("LABEL_BLOCKED");
      await owner.query(`UPDATE public."Order" SET "sellerRefundId"='pending',
        "sellerRefundLockedAt"=now()-interval '20 minutes' WHERE id=$1`, [orderId]);
      try {
        await refund("LABEL_BLOCKED");
      } finally {
        await owner.query(`UPDATE public."Order" SET "sellerRefundId"=NULL,"sellerRefundLockedAt"=NULL WHERE id=$1`, [orderId]);
      }
      assert.deepEqual(await deductions(), beforeRefunds);
      assert.deepEqual(await shipment(), before);
      const guard = "public.grainline_refund_create_allowed(text,text,text)";
      await owner.query(`ALTER FUNCTION ${guard} COST 99`);
      try {
        await assert.rejects(verifyRefundReadiness(a.db, "ci"), /readiness gate stopped/);
      } finally {
        await owner.query(`ALTER FUNCTION ${guard} COST 100`);
      }
      await verifyRefundReadiness(a.db, "ci");
      await owner.query(`GRANT EXECUTE ON FUNCTION ${guard} TO grainline_staff_read_runtime`);
      try {
        await assert.rejects(verifyRefundReadiness(staffDb, "ci"), /readiness gate stopped/);
      } finally {
        await owner.query(`REVOKE EXECUTE ON FUNCTION ${guard} FROM grainline_staff_read_runtime`);
      }
      await verifyRefundReadiness(staffDb, "ci");
      console.log("PG17 refund lifecycle held two voided labels with 12200 cents deducted");
    }
    assert.equal((await pdf(second)).status, 403);
    assert.equal(await reconcile(second), "not_purchased");
    await openPaymentDispute(orderId, "pkg");
    assert.equal((await updateTracking(second, { trackingNumber: "UPDATED2" })).reason, "open_dispute");
    if (withRefunds) assert.equal((await a.db.query(
      "SELECT public.grainline_seller_refund_preflight('maker',$1) AS decision", [orderId])).rows[0].decision, "OPEN_DISPUTE");
    console.log("PG17 shipped replacement preserved dates, sibling PDF and refund hold and refused dispute");
    await seedOrder("outside", true);
    const [one, two] = await read("maker", "outside");
    const send = (packageId, trackingNumber) => manual.transitionSellerOrderFulfillment({
      ...input, ...track, orderId: "outside", packageId, trackingNumber,
    }, a);
    assert.equal((await send(two.id,"EXTERNAL2")).outcome, "conflict");
    assert.equal((await send(one.id,"EXTERNAL1")).outcome, "package_recorded");
    assert.equal((await send(one.id,"EXTERNAL2")).outcome, "conflict");
    assert.equal((await send(two.id,"EXTERNAL1")).outcome, "conflict");
    assert.equal((await send(two.id,"EXTERNAL2")).newStatus, "SHIPPED");
    await owner.query(`UPDATE public."Order" SET "shippoRateObjectId"=NULL WHERE id=$1`, [orderId]);
    assert.deepEqual(await read(), []);
    if (withRefunds) {
      const retained = await owner.query(`SELECT count(*)::int AS boxes,sum(cents)::int AS cents
        FROM public."PostageEvidence" WHERE "orderId"=$1 AND "acknowledgedAt" IS NOT NULL`, [orderId]);
      assert.deepEqual(retained.rows, [{ boxes: 2, cents: 12200 }]);
    }
    assert.equal(await tracking("agent"), null);
    console.log("PG17 staff-only tracking, partial and complete packages, ban and retention passed");
    console.log("Two separate purchases, payout deductions, downloads, tracking, replay, manual and cleanup passed");
    await interruptedWorker(a, b, staffDb, deps, emails, staff, staffClient);
    return { staffDb, staff, staffClient };
  } finally {
    await prisma.$disconnect();
  }
}

async function paidPackageOrder(runtime, suffix = "") {
  const event = "evt_packages" + suffix;
  const session = "cs_test_packages" + suffix;
  const reservation = "packageproof" + suffix;
  const { sourceSnapshot, provider } = await import("../../tests/helpers/order-paid-checkout-fixture.mjs");
  const { quoteUnitShipping } = await import("../../src/lib/unitShipping.ts");
  const { normalizeShippoRateObjectId } = await import("../../src/lib/stripeWebhookState.ts");
  const source = sourceSnapshot();
  Object.assign(source.seller, { id: "shop", userId: "maker", displayName: "Maker" });
  source.item.quantity = 2;
  Object.assign(source.item.listing, { id: "piece", sellerId: "shop", priceCents: 10000,
    packagedWeightGrams: 45360, packagedLengthCm: 70, packagedWidthCm: 50, packagedHeightCm: 30 });
  await owner.query(`UPDATE public."SellerProfile" SET "chargesEnabled"=true,
    "acceptingNewOrders"=true, "vacationMode"=false WHERE id='shop';
    UPDATE public."SellerProfilePrivate" SET "stripeAccountId"='acct_proof',
    "stripeAccountVersion"='v2' WHERE "sellerProfileId"='shop'`);
  await owner.query(`INSERT INTO public."StripeWebhookEvent" (id,type,"sourceObjectId","claimGeneration","processingStartedAt","createdAt","updatedAt")
    VALUES ($1,'checkout.session.completed',$2,1,now(),now(),now())`, [event, session]);
  await owner.query(`INSERT INTO public."CheckoutStockReservation" (id,"checkoutLockKey","payloadHash",
    "buyerId","sellerId","stripeSessionId",status,"reservedItems","sourceSnapshot","expiresAt","createdAt","updatedAt")
    VALUES ($2,'single:buyer:piece',repeat('7',32),'buyer','shop',$3,'SESSION_CREATED',
    '[{"listingId":"piece","sellerId":"shop","quantity":2}]',$1::jsonb,now()+interval '30 min',now(),now())`,
    [JSON.stringify(source), reservation, session]);
  const quote = await quoteUnitShipping([{ quantity: 2, weightGrams: 45360, lengthCm: 70, widthCm: 50, heightCm: 30 }],
    async () => shipping.completedShippoShipment({ object_id: "checkout", status: "SUCCESS", test: true, rates: [
      { shipment: "checkout", object_id: "ground", amount: "61", currency: "USD", provider: "UPS", service: "Ground" },
    ] }, true), "usd", []);
  const [service] = quote.rates;
  const payment = provider({ chargedTotalCents: 32250, itemsSubtotalCents: 20000, shippingAmountCents: service.amountCents,
    shippingCarrier: service.carrier, shippingTitle: service.label, shippingService: service.service,
    quotedShippingAmountCents: service.amountCents, shippoShipmentId: null,
    shippoRateObjectId: normalizeShippoRateObjectId(service.objectId),
    paidItems: [{ sourceKey: "single:piece", listingId: "piece", variantKey: "", quantity: 2, unitAmountCents: 10000 }] });
  for (const key of ["stripePaymentIntentId", "stripeChargeId", "stripeApplicationFeeId", "stripeTransferId"]) {
    payment[key] += suffix;
  }
  const paid = new Date(Date.now() - 10000).toISOString();
  const apply = async () => (await runtime.db.query(`SELECT * FROM public.grainline_stripe_checkout_order_create(
    $3,1,$4,$5,$2::timestamp,$1::jsonb)`,
    [JSON.stringify(payment), paid, event, reservation, session])).rows[0];
  const created = await apply();
  assert.equal(created.outcome, "created");
  assert.equal(created.invalid_reason, null);
  assert.equal((await apply()).order_id, created.order_id);
  console.log("PG17 paid order created and replayed using per-unit quote");
  return created.order_id;
}

async function labelReviewCount(db) {
  const { rows: [row] } = await db.query(
    "SELECT manual_review_label_clawback_count FROM public.grainline_order_ops_health_summary()");
  return Number(row.manual_review_label_clawback_count);
}

// Stop immediately after the durable claim. No catch or timeout handler ran.
// Exercise the same owner lookup, provider scan and runtime writes as the CLI.
// Only the disposable lab owner seeds fixtures. Run the actual repair job
// through the staff connection, including its audit-based retry decision.
async function proveBanCheckoutRepair(runtime, staffClient) {
  await owner.query(`
    INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"bannedAt","createdAt","updatedAt")
      VALUES ('repairmaker','repairmaker','repair@example.test','Repair','USER',true,'2026-12-01 10:00:00',now(),now()),
             ('repairadmin','repairadmin','repairadmin@example.test','Admin','ADMIN',false,null,now(),now());
    INSERT INTO public."SellerProfile" (id,"userId","displayName","displayNameNormalized","createdAt","updatedAt")
      VALUES ('repairshop','repairmaker','Repair Shop','repair shop',now(),now());
    INSERT INTO public."SellerProfilePrivate" ("sellerProfileId","updatedAt")
      VALUES ('repairshop',now()) ON CONFLICT DO NOTHING;
    INSERT INTO public."AdminAuditLog" (id,"adminId",action,"targetType","targetId",metadata)
      VALUES ('currentban','repairadmin','BAN_USER','USER','repairmaker',
              '{"externalSyncVersion":1,"appliedBannedAt":"2026-12-01T10:00:00.000Z"}'),
             ('previousban','repairadmin','BAN_USER','USER','repairmaker',
              '{"externalSyncVersion":1,"appliedBannedAt":"2026-11-01T10:00:00.000Z"}')`);
  await assert.rejects(runtime.query("SELECT * FROM public.grainline_admin_audit_ban_repair_candidates(100)"),
    { code: "42501" });
  const audit = loadWithStubs("src/lib/adminAuditLogAccess.ts", imports);
  const attempt = { originalActionId: "currentban", targetId: "repairmaker" };
  const revoked = [], shops = [];
  const { processBanUserExternalSideEffectRepairBatch: run } = loadWithStubs("src/lib/banSideEffectRepair.ts", {
    "@/lib/adminAuditLogAccess": audit,
    "@/lib/orderStaffReadDb": { getOrderStaffReadClient: () => staffClient },
    "@/lib/userStaffAccess": loadWithStubs("src/lib/userStaffAccess.ts"),
    "@/lib/banAuditMetadata": await import("../../src/lib/banAuditMetadata.ts"),
    "@/lib/clerkUserLifecycle": { banClerkUserAndRevokeSessions: async id => {
      revoked.push(id);
      return { revokedSessionCount: 1 };
    } },
    "@/lib/checkoutSessionExpiry": { expireOpenCheckoutSessionsForSeller: async ({ sellerId }) => {
      shops.push(sellerId);
      return { checked: 1, expired: Number(shops.length > 1), failed: Number(shops.length === 1) };
    } },
  });
  const state = () => audit.adminAuditLogBanRepairState(staffClient, attempt);
  assert.equal((await run()).failed, 1);
  assert.deepEqual(await state(), { latestSyncAction: "BAN_USER_CLERK_SYNC", checkoutExpired: false });
  assert.equal((await run()).repaired, 1);
  assert.deepEqual(await state(), { latestSyncAction: "BAN_USER_CLERK_SYNC", checkoutExpired: true });
  assert.equal((await run()).skipped, 2);
  assert.deepEqual(revoked, ["repairmaker"]);
  assert.deepEqual(shops, ["repairshop", "repairshop"]);
  console.log("PG17 staff ban repair skipped stale authority, retried disconnected shop and preserved sign-out");
}

async function interruptedWorker(a, b, staffDb, deps, emails, staff, staffClient) {
  const initialReviewCount = await labelReviewCount(a.db);
  await assert.rejects(labelReviewCount(staffDb), { code: "42501" });
  const orderId = "worker-stop";
  const review = () => staff.readStaffOrderPage("agent", "LABEL_REVIEW", 1, 50, staffClient);
  const checkQueue = async expected => {
    const page = await review();
    assert.equal(page.totalCount, await labelReviewCount(a.db));
    const row = page.orders.find(order => order.id === orderId);
    if (expected) assert.equal(row?.labelReview, expected);
    else assert.equal(row, undefined);
  };
  assert.equal(await staff.readStaffOrderPage("maker", "LABEL_REVIEW", 1, 50, staffClient), null);
  await assert.rejects(staff.readStaffOrderPage("agent", "LABEL_REVIEW", 1, 50, a), { code: "42501" });
  await assert.rejects(staffDb.query(
    "SELECT * FROM public.grainline_order_staff_page('agent','LABEL_REVIEW',1,50)"), { code: "42501" });
  await seedOrder(orderId, true);
  const input = { actorUserId: "maker", orderId };
  const boxes = () => orderPackages("maker", orderId, b);
  const [first, second] = await boxes();
  const appDependencies = {
    ...deps["@/lib/orderLabelFinalization"],
    ...deps["@/lib/labelClawbackProvider"],
    finalizeLabelClawback: result => labels.finalizeLabelClawback(result, a),
  };
  const deductions = [];
  const stripeClient = { transfers: { async createReversal(transfer, params, options) {
    deductions.push(options.idempotencyKey);
    return { ...params, transfer, currency: "usd", created: Math.floor(Date.now()/1000),
      id: "trr_worker" + deductions.length };
  } } };
  const initialEmails = emails.length;
  let priorReview;
  for (const [index, parcel] of [first, second, second].entries()) {
    const rate = { packageId: parcel.id, objectId: "stopped-" + index, amountCents: 725,
      currency: "usd", label: "UPS Ground" };
    const offer = await labels.replaceSellerLabelQuote({ ...input, shipmentId: "ship-" + index, rates: [rate] }, a);
    assert.equal(offer.outcome, "changed");
    const claim = await labels.claimSellerLabelPurchase({ ...input, rateObjectId: rate.objectId }, a);
    assert.equal(claim.outcome, "claimed");
    const { claimId, claimGeneration } = claim;
    const target = { orderId, staffUserId: "agent", expectedCommit: "a".repeat(40) };
    const exact = { ...target, claimId, claimGeneration, shippoTestMode: true };
    await assert.rejects(inspectOrderLabelClaim(owner, target), /No eligible/);
    const args = ["agent", orderId, claimId, claimGeneration];
    const read = "SELECT public.grainline_order_label_ambiguous_claim_read($1,$2,$3,$4) AS r";
    const release = "SELECT public.grainline_order_label_ambiguous_release($1,$2,$3,$4,'PROVIDER_ERROR',$5) AS r";
    const inspect = async values => (await owner.query(read, values)).rows[0].r;
    const refuseRelease = async () => assert.equal((await owner.query(release, [...args, "a".repeat(64)])).rows[0].r.outcome, "conflict");
    const recover = (config, results) => runOrderLabelAmbiguousReconciliation(config, {
      ownerClient: owner, stripeClient, appDependencies,
      fetchImpl: async (url, options) => {
        assert.equal(options.method ?? "GET", "GET");
        assert.equal(new URL(url).searchParams.get("rate"), rate.objectId);
        return Response.json({ count: results.length, results, next: null });
      },
    });
    const transaction = { status: "SUCCESS", test: true, metadata: claimId, object_id: "interrupted-" + index,
      rate: { object_id: rate.objectId, amount: "7.25", provider: "UPS", currency: "USD", test: true },
      label_url: "https://example.test/label", tracking_number: "INTERRUPTED" + index };
    assert.equal((await inspect(args)).outcome, "conflict");
    assert.equal(await labelReviewCount(a.db), initialReviewCount);
    await checkQueue(null);
    await refuseRelease();
    await owner.query(`UPDATE public."Order" SET "labelClaimStartedAt"=(now() AT TIME ZONE 'UTC')-interval '1 day'
      WHERE id=$1`, [orderId]);
    for (const runtime of [a.db, staffDb]) {
      await assert.rejects(inspectOrderLabelClaim(runtime, target), { code: "42501" });
      await assert.rejects(runtime.query(read, args), { code: "42501" });
      await assert.rejects(runtime.query(release, [...args, "a".repeat(64)]), { code: "42501" });
    }
    assert.equal(await inspect(["maker", ...args.slice(1)]), null);
    assert.equal(await inspect([...args.slice(0, 3), claimGeneration + 1]), null);
    assert.equal((await inspect(args)).outcome, "ready");
    await assert.rejects(inspectOrderLabelClaim(owner, { ...target, staffUserId: "maker" }), /No eligible/);
    const report = await inspectOrderLabelClaim(owner, target);
    assert.equal(report.amountCents, 725);
    assert.equal(report.claimGeneration, claimGeneration);
    assert.ok(!JSON.stringify(report).includes(claimId));
    if (priorReview) {
      // The queue links to the same order, including after a failed second box.
      await assert.rejects(runOrderLabelAmbiguousReconciliation(priorReview, {
        ownerClient: owner, fetchImpl: async () => assert.fail("wrong purchase reached carrier"),
      }), /changed since review/);
    }
    const reviewed = { ...target, claimGeneration: report.claimGeneration, reviewSha256: report.reviewSha256,
      shippoTestMode: true };
    priorReview = reviewed;
    assert.equal((await recover(reviewed, [])).outcome.status, "provider-escalation-required");
    assert.equal(await labelReviewCount(a.db), initialReviewCount + 1);
    await assert.rejects(recover(reviewed, [{ ...transaction, status: "QUEUED" }]), /terminal/);
    await checkQueue("purchase");
    assert.equal(await saleHeld(b, orderId), true);
    assert.equal((await a.db.query("SELECT public.grainline_seller_refund_preflight('maker',$1) AS r",
      [orderId])).rows[0].r, "LABEL_BLOCKED");
    assert.equal((await manual.transitionSellerOrderFulfillment({ ...input, packageId: parcel.id,
      action: "shipped", trackingNumber: "MANUAL1", trackingCarrier: "UPS" }, b)).outcome, "conflict");
    if (index === 1) {
      const rejection = { ...transaction, status: "ERROR", tracking_number: null, label_url: null };
      assert.equal((await recover(reviewed, [rejection])).outcome.status, "released-provider-error");
      assert.equal((await recover(exact, [])).outcome.status, "already-released");
      assert.equal((await boxes())[1].carrier, null);
    } else {
      if (index === 2) {
        // Simulate a changed database response *after* the real label write.
        // Both the package and its shipment notification must roll back.
        const authority = deps["@/lib/orderLabelAuthority"];
        const changed = loadWithStubs("src/lib/orderLabelFinalization.ts", {
          ...deps, "@/lib/orderLabelAuthority": {
            ...authority,
            async recordSellerLabelProviderResult(request, tx) {
              const saved = await authority.recordSellerLabelProviderResult(request, tx);
              assert.equal(saved.outcome, "recorded");
              return { ...saved, transactionId: "different-transaction" };
            },
          },
        });
        await assert.rejects(changed.finalizeSellerLabelProviderResult({
          ...input, claimId, claimGeneration, outcome: "SUCCESS", transactionId: transaction.object_id,
          rateObjectId: rate.objectId, labelUrl: transaction.label_url, amountCents: rate.amountCents,
          currency: rate.currency, carrier: "UPS", trackingNumber: transaction.tracking_number,
        }), /does not match the purchase/);
        assert.equal((await inspect(args)).outcome, "ready");
        assert.equal((await boxes())[1].carrier, null);
        assert.equal(emails.length, initialEmails);
        assert.equal((await owner.query(`SELECT count(*)::int AS n FROM public."Notification"
          WHERE link='/dashboard/orders/'||$1`, [orderId])).rows[0].n, 0);
      }
      assert.equal((await recover(reviewed, [transaction])).outcome.status, "recorded-and-finalized");
      await refuseRelease();
      const again = await recover(exact, [transaction]);
      assert.equal(again.outcome.status, "already-finalized");
      assert.equal(again.outcome.productionChanged, false);
      assert.equal((await labels.sellerLabelDownload({ ...input, packageId: parcel.id }, b)).transactionId, transaction.object_id);
    }
    await assert.rejects(inspectOrderLabelClaim(owner, target), /No eligible/);
    await assert.rejects(recover(reviewed, []), /No eligible/);
    assert.equal(await saleHeld(b, orderId), false);
    assert.equal((await labels.sellerLabelDownload({ ...input, packageId: first.id }, b)).transactionId, "interrupted-0");
    assert.equal(await labelReviewCount(a.db), initialReviewCount);
    await checkQueue(null);
    assert.equal(deductions.length, index === 2 ? 2 : 1);
    assert.equal(emails.length, initialEmails + (index === 2 ? 1 : 0));
  }
  assert.equal(new Set(deductions).size, 2);
  assert.deepEqual((await boxes()).map(box => box.tracking), ["INTERRUPTED0", "INTERRUPTED2"]);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM public."Notification"
    WHERE link='/dashboard/orders/'||$1`, [orderId])).rows[0].n, 1);
  console.log("PG17 recovered interrupted first and last labels with one rejection, two deductions and one shipment notice");
}

async function openPaymentDispute(orderId, prefix) {
  await owner.query(`INSERT INTO public."OrderPaymentEvent" (id,"orderId","stripeEventId","stripeObjectId","stripeObjectType",
      "eventType","amountCents",currency,status,metadata,"stripeEventCreatedSeconds")
      SELECT $2||'_dispute',id,'evt_'||$2||'dispute','du_'||$2||'dispute','dispute','DISPUTE',500,'usd','needs_response',
        jsonb_build_object('chargeId',"stripeChargeId",'disputeId','du_'||$2||'dispute',
          'stripeEventType','charge.dispute.created','stripeEventCreated',extract(epoch FROM now())::bigint,
          'orderingAction','applied'),extract(epoch FROM now())::bigint
      FROM public."Order" WHERE id=$1`, [orderId, prefix]);
}

// An already-issued label can be bookmarked. Hiding the link in the sale
// cannot enforce a hold that arrived while the provider was being consulted.
async function verifyDownloadHolds(a, b, legacy) {
  const outcomes = {};
  for (const scenario of ["refund", ...(withRefunds ? ["inflight"] : [])]) {
    const orderId = "interrupt-" + scenario;
    const [box] = await orderPackages("maker", orderId, b);
    assert.equal(box.tracking, "KNOWN1");
    const input = { orderId, actorUserId: "maker", packageId: box.id };
    outcomes[scenario] = (await labels.sellerLabelDownload(input, b)).outcome;
    assert.equal((await participant.readSellerOrderDetail("maker", orderId, b)).labelDownloadAllowed, false);
    assert.equal((await labels.sellerLabelDownload({ ...input, actorUserId: "buyer" }, b)).outcome, "unauthorized");
  }
  const readLegacy = () => labels.sellerLabelDownload(legacy, a);
  assert.equal((await readLegacy()).transactionId, "legacytx");
  for (const [reason, change] of [
    ["pending", `"sellerRefundId"='pending',"sellerRefundLockedAt"=now()`],
    ["full", `"sellerRefundId"='re_legfull',"sellerRefundAmountCents"=10900`],
    ["partial", `"sellerRefundId"='re_legpart',"sellerRefundAmountCents"=500`],
    ["purged", `"buyerDataPurgedAt"=now()`],
    ["deauthorized", `"sellerDeauthorizedAt"=now(),"sellerDeauthorizationEventId"='evt_disconnect'`],
  ]) {
    await owner.query(`UPDATE public."Order" SET ${change} WHERE id=$1`, [legacy.orderId]);
    try {
      outcomes[reason] = (await readLegacy()).outcome;
      assert.equal((await legacyLabels.sellerLabelDownload(legacy, b)).outcome, outcomes[reason], reason);
      const shipping = await a.db.query("SELECT public.grainline_order_packages('maker',$1) AS state", [legacy.orderId]);
      assert.equal(shipping.rows[0].state.downloadAllowed, reason === "partial", reason);
    } finally {
      await owner.query(`UPDATE public."Order" SET "sellerRefundId"=NULL,"sellerRefundLockedAt"=NULL,
        "sellerRefundAmountCents"=NULL,"buyerDataPurgedAt"=NULL,"sellerDeauthorizedAt"=NULL,"sellerDeauthorizationEventId"=NULL WHERE id=$1`, [legacy.orderId]);
    }
  }
  assert.equal((await readLegacy()).transactionId, "legacytx");
  assert.equal((await participant.readSellerOrderDetail("maker", legacy.orderId, a)).labelDownloadAllowed, true);
  await openPaymentDispute(legacy.orderId, "legacy");
  assert.equal((await participant.readSellerOrderDetail("maker", legacy.orderId, a)).labelDownloadAllowed, false);
  assert.deepEqual(await readLegacy(), { outcome: "conflict", reason: "label_unavailable" });
  assert.deepEqual(outcomes, { refund: "conflict", ...(withRefunds ? { inflight: "conflict" } : {}),
    pending: "conflict", full: "conflict", partial: "ready", purged: "conflict", deauthorized: "conflict" });
  console.log("PG17 held package and legacy downloads refused, partial refund preserved");
}

async function interruptPackages(a,b,staffDb) {
  const scenarios = ["rejected", "ambiguous", "refund", "deduction", "void"];
  if (withRefunds) scenarios.push("beforeclaim", "inflight");
  for (const scenario of scenarios) {
    const orderId = "interrupt-" + scenario;
    await seedOrder(orderId, true);
    const input = { actorUserId: "maker", orderId };
    const parcels = () => orderPackages("maker", orderId, b);
    const [one,two] = await parcels();
    const rate = { objectId: "ship-" + scenario, amountCents: 725, currency: "usd", label: "UPS Ground" };
    const quote = packageId => labels.replaceSellerLabelQuote({
      ...input, shipmentId: "quote-" + packageId, rates: [{
        ...rate, packageId, objectId: packageId === one.id ? rate.objectId : "second-" + scenario,
      }],
    }, b);
    assert.equal((await quote(two.id)).outcome, "conflict");
    assert.equal((await quote(one.id)).outcome, "changed");
    const claim = () => labels.claimSellerLabelPurchase({ ...input, rateObjectId: rate.objectId }, a);
    const notice = () => owner.query(`INSERT INTO public."RefundObservation"
      ("eventId","orderId","refundId","eventType","eventSeconds","amountCents",currency,status)
      VALUES ('evt_'||$1,$1,'re_'||$1,'refund.failed',extract(epoch FROM now())::bigint,10900,'usd','failed')`, [orderId]);
    const track = () => manual.transitionSellerOrderFulfillment({ ...input, packageId: one.id,
      action: "shipped",trackingNumber: "EXTERNAL1",trackingCarrier: "UPS" }, b);
    if (scenario === "beforeclaim") {
      await notice();
      assert.equal((await claim()).reason, "refunded");
      assert.equal((await track()).reason, "refunded");
      assert.equal((await quote(one.id)).outcome, "conflict");
      assert.deepEqual(await parcels(), [one, two]);
      continue;
    }
    const winner = await claim();
    assert.equal(winner.outcome, "claimed");
    const key = { ...input, claimId: winner.claimId, claimGeneration: winner.claimGeneration };
    if (scenario === "inflight") await notice();
    assert.equal((await track()).outcome, "conflict");
    if (scenario === "rejected") {
      assert.equal((await labels.recordSellerLabelProviderResult({ ...key, outcome: "REJECTED" }, b)).outcome, "released");
      assert.equal((await claim()).outcome, "conflict");
      assert.equal((await track()).outcome, "package_recorded");
      assert.equal((await quote(two.id)).outcome, "changed");
      continue;
    }
    if (scenario === "ambiguous") {
      const count = await labelReviewCount(b.db);
      assert.equal((await labels.recordSellerLabelProviderResult({ ...key, outcome: "AMBIGUOUS" }, a)).outcome, "ambiguous");
      assert.equal(await labelReviewCount(b.db), count + 1);
      assert.equal((await labels.recordSellerLabelProviderResult({ ...key, outcome: "REJECTED" }, a)).outcome, "conflict");
      assert.equal((await claim()).outcome, "conflict");
      assert.equal((await track()).outcome, "conflict");
      assert.equal(await saleHeld(b, orderId), true);
      continue;
    }
    if (scenario === "refund") {
      await owner.query(`UPDATE public."Order" SET "sellerRefundLockedAt"=now(),"sellerRefundId"='pending'
        WHERE id=$1`, [orderId]);
    }
    const result = await labels.recordSellerLabelProviderResult({
      ...key, outcome: "SUCCESS", transactionId: "tx-" + scenario, labelUrl: "https://example.test/label",
      rateObjectId: rate.objectId, amountCents: rate.amountCents, currency: "usd", carrier:"UPS", trackingNumber:"KNOWN1",
    }, a);
    assert.equal(result.outcome, "recorded");
    assert.equal(result.fulfillmentStatus, "PENDING");
    assert.equal(result.clawbackStatus, ["refund", "inflight"].includes(scenario) ? "MANUAL_REVIEW" : "RETRYING");
    assert.equal((await quote(two.id)).outcome, "conflict");
    if (scenario === "void") {
      await labels.finalizeLabelClawback({
        ...key, clawbackGeneration: result.clawbackGeneration, outcome: "SUCCESS", reversalId: "trr_void",
      }, b);
      assert.equal((await quote(two.id)).outcome, "changed");
      const recorded = await staffDb.query(
        "SELECT public.grainline_order_staff_package_void('agent',$1,$2,'Carrier confirmed void') AS status",
        [orderId, one.id]);
      assert.equal(recorded.rows[0].status, "updated");
      assert.equal((await labels.sellerLabelPreflight(input,b)).outcome, "conflict");
      assert.equal((await quote(two.id)).outcome, "conflict");
      assert.equal((await labels.claimSellerLabelPurchase({ ...input, rateObjectId: "second-void" }, a)).outcome, "conflict");
      assert.equal((await manual.transitionSellerOrderFulfillment({ ...input, packageId: two.id,
        action: "shipped", trackingNumber: "MANUAL2", trackingCarrier: "UPS" }, b)).outcome, "conflict");
      assert.equal((await parcels())[1].carrier, null);
      const replace = (packageId, trackingNumber, client = b) => manual.transitionSellerOrderFulfillment({
        ...input, packageId, replacement: packageId === one.id, action: "shipped", trackingNumber, trackingCarrier: "USPS",
      }, client);
      assert.equal((await manual.transitionSellerOrderFulfillment({ ...input, packageId: one.id,
        action: "shipped", trackingNumber: "STALE1", trackingCarrier: "USPS" }, a)).outcome, "conflict");
      assert.equal((await replace(one.id,"kn own1")).outcome, "conflict");
      const attempts = await Promise.all([replace(one.id,"NEW123",a), replace(one.id,"NEW123",b)]);
      assert.deepEqual(attempts.map(result => result.outcome).sort(), ["conflict","package_recorded"]);
      const [replacement] = await orderPackages("buyer", orderId, b);
      assert.equal(replacement.replacement, true);
      assert.equal(replacement.tracking, "NEW123");
      assert.equal(replacement.cents, null);
      const saved = (await owner.query('SELECT tracking, "transactionId","reversalId", cents FROM public."OrderPackage" WHERE id=$1', [one.id])).rows[0];
      assert.deepEqual(saved, { tracking: "KNOWN1", transactionId: "tx-void", reversalId: "trr_void", cents: 725 });
      assert.equal((await labels.sellerLabelDownload({ ...input, packageId: one.id }, b)).outcome,"unauthorized");
      assert.equal((await labels.claimSellerLabelPurchase({ ...input, rateObjectId: "second-void" }, a)).outcome, "conflict");
      assert.equal((await quote(two.id)).outcome, "changed");
      assert.equal((await replace(two.id,"NEW123")).outcome, "conflict");
      assert.equal((await replace(two.id,"MANUAL2")).newStatus, "SHIPPED");
      console.log("PG17 outside replacement kept original charge, rejected stale rates and finished remaining shipment");
      continue;
    }
    if (scenario === "deduction") {
      await lostDeductionReply(result, a, b, () => quote(two.id));
      continue;
    }
    assert.equal(await saleHeld(b, orderId), true);
    assert.equal((await owner.query(`SELECT count(*) FROM public."Notification" WHERE link='/dashboard/orders/'||$1`,
      [orderId])).rows[0].count, "0");
  }
  console.log("PG17 rejection, ambiguous provider, refund and deduction retry boundaries passed");
}

async function verifyLabelRetention(client, b, input, boxes) {
  const { purgeOldFulfilledOrderBuyerPii: prune } = loadWithStubs("src/lib/orderPiiRetention.ts", {
    "@/lib/db": { prisma: client },
    "@/lib/orderPiiRetentionState": await import("../../src/lib/orderPiiRetentionState.ts"),
  });
  // Age the same completed shipment across each retention boundary. Only
  // the fixture clock uses the owner. The cleanup and reads use app logins.
  const asOf = async days => {
    await owner.query(`UPDATE public."Order" SET
      "createdAt"=now()-($2::int+8)*interval '1 day',
      "paidAt"=now()-($2::int+8)*interval '1 day',
      "shippedAt"=now()-($2::int+5)*interval '1 day',
      "estimatedDeliveryDate"=now()-($2::int+1)*interval '1 day',
      "fulfillmentStatus"='DELIVERED',"deliveredAt"=now()-$2::int*interval '1 day'
      WHERE id=$1`, [input.orderId, days]);
    assert.equal((await prune()).complete, true);
    return participant.readSellerOrderDetail("maker", input.orderId, b);
  };
  const read = () => labels.sellerLabelDownload(input, b);
  const recent = await asOf(89);
  assert.equal(recent.shipToLine1, "1 Example");
  assert.equal(recent.labelDownloadAllowed, true);
  assert.equal((await read()).outcome, "ready");
  const purged = await asOf(91);
  assert.ok(purged.buyerDataPurgedAt);
  assert.equal(purged.shipToLine1, null);
  assert.equal(purged.labelDownloadAllowed, false);
  assert.deepEqual(purged.packages, boxes);
  assert.deepEqual(await read(), { outcome: "conflict", reason: "label_unavailable" });
  const expired = await asOf(181);
  assert.deepEqual(expired.packages, []);
  assert.deepEqual(await orderPackages("buyer", input.orderId, b), []);
  assert.equal((await read()).outcome, "unauthorized");
  assert.deepEqual(await labels.sellerLabelDownload({actorUserId:"maker", orderId:input.orderId}, b),
    { outcome: "conflict", reason: "label_unavailable" });
  console.log("PG17 mixed shipment survived day 89, denied reprint at day 91 and dropped retained evidence at day 181");
}

async function mixedPackages(a, b) {
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: app.href }) });
  connections.push({ end: () => client.$disconnect() });
  const deps = {
    "node:crypto": { randomUUID }, "@/lib/db": { prisma: client },
    "@/lib/notificationPayload": await import("../../src/lib/notificationPayload.ts"),
    "@/lib/notificationSources": await import("../../src/lib/notificationSources.ts"),
  };
  const notifications = loadWithStubs("src/lib/notifications.ts", {
    ...deps, "@/lib/notificationServiceAccess": loadWithStubs("src/lib/notificationServiceAccess.ts", deps),
  });
  const emails = [];
  const finalizer = loadWithStubs("src/lib/orderFulfillmentFinalization.ts", {
    ...deps, "@/lib/notifications": notifications, "@/lib/orderFulfillmentAuthority": manual,
    "@/lib/email": { renderOrderShippedEmail: options => {
      assert.equal(options.multiplePackages, true);
      assert.equal(options.carrier, null);
      assert.equal(options.trackingNumber, null);
      return {};
    } },
    "@/lib/emailOutbox": { enqueueEmailOutboxOnce: job => { emails.push(job); return {}; } },
  });
  for (const paidIndex of [0, 1]) {
    const orderId = "mixed" + paidIndex;
    const input = { orderId, actorUserId: "maker" };
    await seedOrder(orderId, true);
    const read = () => orderPackages("maker", orderId, b);
    const boxes = await read();
    for (const [i, box] of boxes.entries()) {
      const packageId = box.id;
      if (i === paidIndex) {
        const rate = { packageId, objectId: "rate-" + orderId, amountCents: 725, currency: "usd", label: "UPS Ground" };
        assert.equal((await labels.replaceSellerLabelQuote({
          ...input, shipmentId: "quote-" + orderId, rates: [rate],
        }, b)).outcome, "changed");
        const claim = await labels.claimSellerLabelPurchase({ ...input, rateObjectId: rate.objectId }, a);
        assert.equal(claim.outcome, "claimed");
        const key = { ...input, claimId: claim.claimId, claimGeneration: claim.claimGeneration };
        const result = await labels.recordSellerLabelProviderResult({
          ...key, outcome: "SUCCESS", transactionId: "tx-" + orderId, labelUrl: "https://example.test/label",
          rateObjectId: rate.objectId, amountCents: 725, currency: "usd", carrier:"UPS", trackingNumber:"PAID1",
        }, a);
        assert.equal(result.outcome, "recorded");
        assert.equal(result.fulfillmentStatus, i ? "SHIPPED" : "PENDING");
        await labels.finalizeLabelClawback({
          ...key, clawbackGeneration: result.clawbackGeneration, outcome: "SUCCESS", reversalId: "trr_" + orderId,
        }, b);
      } else {
        const result = await finalizer.finalizeSellerOrderFulfillment({
          ...input, packageId, action:"shipped", trackingNumber:"OUTSIDE1", trackingCarrier:"USPS",
        });
        assert.equal(i ? result.newStatus : result.outcome, i ? "SHIPPED" : "package_recorded");
      }
      const current = await read();
      assert.equal(current[i].tracking, i === paidIndex ? "PAID1" : "OUTSIDE1");
      assert.equal(current[i].cents, i === paidIndex ? 725 : null);
      assert.equal((await owner.query(`SELECT count(*)::int AS n FROM public."Notification"
        WHERE link='/dashboard/orders/'||$1`, [orderId])).rows[0].n, i);
    }
    const message = (await owner.query(`SELECT body FROM public."Notification" WHERE link='/dashboard/orders/'||$1`, [orderId])).rows[0];
    assert.doesNotMatch(message.body, /UPS|USPS/);
    assert.equal(emails.length, 1);
    const paid = { ...input, packageId: boxes[paidIndex].id };
    assert.equal((await labels.sellerLabelDownload(paid, b)).outcome, "ready");
    if (paidIndex === 0) await verifyLabelRetention(client, b, paid, await read());
  }
  console.log("PG17 mixed purchased and outside labels passed in both orders");
}

function auditGrants(inventory) {
  return auditLiveDatabase({ client: owner, inventory, runtimeRole: "grainline_app_runtime",
    migrationRole: "ci", staffReadStage: "order-user-combined" });
}

async function provePackageGrants(inventory) {
  assert.ok(inventory.tables.includes("OrderPackage"));
  assert.deepEqual(await auditGrants(inventory), []);
  await owner.query("BEGIN");
  try {
    await owner.query('ALTER TABLE public."OrderPackage" NO FORCE ROW LEVEL SECURITY');
    assert.match((await auditGrants(inventory)).join("\n"), /OrderPackage must have FORCE ROW LEVEL SECURITY/);
    await owner.query(`ALTER TABLE public."OrderPackage" DISABLE ROW LEVEL SECURITY;
      ALTER TABLE public."OrderItem" DISABLE TRIGGER grainline_package_seed;
      ALTER TABLE public."Order" DISABLE TRIGGER grainline_package_sync;
      GRANT SELECT ON public."OrderPackage" TO grainline_app_runtime;
      GRANT EXECUTE ON FUNCTION public.grainline_next_package(text) TO grainline_app_runtime;
      GRANT EXECUTE ON FUNCTION public.grainline_label_download_allowed(text) TO grainline_app_runtime;
      GRANT EXECUTE ON FUNCTION public.grainline_order_staff_packages(text,text) TO grainline_app_runtime;
      REVOKE EXECUTE ON FUNCTION public.grainline_order_staff_packages(text,text) FROM grainline_staff_read_runtime;
      REVOKE EXECUTE ON FUNCTION public.grainline_order_package_ship(uuid,text,text,text,text,text) FROM grainline_app_runtime`);
    const drift = (await auditGrants(inventory)).join("\n");
    for (const expected of [/OrderPackage must have ENABLE and FORCE ROW LEVEL SECURITY/,
      /trigger drift: grainline_package_seed/, /trigger drift: grainline_package_sync/,
      /OrderPackage.*SELECT/, /grainline_next_package.*ungranted/, /grainline_label_download_allowed.*ungranted/,
      /grainline_order_staff_packages.*ungranted/,
      /grainline_order_package_ship.*lacks EXECUTE/, /grainline_staff_read_runtime effective function authority drifted/]) {
      assert.match(drift, expected);
    }
  } finally {
    await owner.query("ROLLBACK");
  }
  // Force recovery of actual missing grants, not just a no-op replay.
  await owner.query(`GRANT SELECT ON public."OrderPackage" TO grainline_app_runtime;
    GRANT EXECUTE ON FUNCTION public.grainline_next_package(text) TO grainline_app_runtime;
    GRANT EXECUTE ON FUNCTION public.grainline_label_download_allowed(text) TO grainline_app_runtime;
    REVOKE EXECUTE ON FUNCTION public.grainline_order_staff_packages(text,text) FROM grainline_staff_read_runtime;
    REVOKE EXECUTE ON FUNCTION public.grainline_order_package_ship(uuid,text,text,text,text,text) FROM grainline_app_runtime`);
  await createCiRoleScriptCallbacks().convergeRoles(createPostgresAdapter(owner), findRepositoryRoot(), { migration: null });
  assert.deepEqual(await auditGrants(inventory), []);
  console.log("PG17 package grants, intentional drift and role provisioning replay passed");
}

async function lostDeductionReply(result, a, b, secondQuote) {
  const provider = await import("../../src/lib/labelClawbackProvider.ts");
  const calls = [];
  const receipts = new Map();
  const stripeClient = { transfers: {
    async createReversal(transfer, params, options) {
      const key = options.idempotencyKey;
      calls.push({ transfer, params, key });
      if (receipts.has(key)) return receipts.get(key);
      receipts.set(key, { ...params, transfer, id: "trr_recovered", currency: "usd",
        created: Math.floor(Date.now() / 1000) });
      throw new Error("Provider processed the deduction but the response was lost");
    },
  } };
  const finalize = input => labels.finalizeLabelClawback(input, b);
  const first = await provider.settleLabelClawback(result, stripeClient, finalize);
  assert.equal(first.finalized.outcome, "recorded_failure");
  assert.equal(receipts.size, 1);
  assert.equal(await saleHeld(b, result.orderId), true);
  assert.equal((await secondQuote()).outcome, "conflict");
  await owner.query(`UPDATE public."Order" SET "labelClawbackNextAttemptAt"=now()-interval '1 minute'
    WHERE id=$1`, [result.orderId]);
  const worker = loadWithStubs("src/lib/labelClawbackRetry.ts", {
    "@/lib/labelClawbackProvider": provider,
    "@/lib/orderLabelAuthority": {
      claimLabelClawbackBatch: limit => labels.claimLabelClawbackBatch(limit, a),
      finalizeLabelClawback: finalize,
    },
    "@sentry/nextjs": { captureException: () => {} },
  });
  const run = () => worker.processLabelClawbackRetryBatch({ stripeClient, take: 1 });
  const recovery = await run();
  assert.equal(recovery.reversed, 1, JSON.stringify(recovery));
  assert.equal((await run()).scanned, 0);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(receipts.size, 1);
  assert.equal(calls[0].params.amount, 725);
  assert.deepEqual((await owner.query(`SELECT "reversalId" FROM public."OrderPackage"
    WHERE "orderId"=$1 ORDER BY unit`, [result.orderId])).rows, [{ reversalId: "trr_recovered" }, { reversalId: null }]);
  assert.equal(await saleHeld(b, result.orderId), false);
  assert.deepEqual(await finalize({ ...result, outcome: "SUCCESS", reversalId: "trr_late" }),
    { outcome: "conflict", reason: "stale_claim" });
  assert.equal((await secondQuote()).outcome, "changed");
  console.log("PG17 lost reversal response recovered once for the first label and unlocked the second");
}

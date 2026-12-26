import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";
import { z } from "zod";
import * as stock from "../src/lib/stockMutationState.ts";
import * as receipts from "../src/lib/listingStockMutation.ts";

let db;
before(async () => {
  db = new PGlite();
  await db.exec(`CREATE TYPE "ListingStatus" AS ENUM ('ACTIVE','SOLD_OUT','DRAFT','HIDDEN','REJECTED','PENDING_REVIEW','SOLD');
    CREATE TABLE "Listing" (id text PRIMARY KEY, "sellerId" text, title text,
      "stockQuantity" integer, status "ListingStatus", "isPrivate" boolean DEFAULT false,
      "listingType" text DEFAULT 'IN_STOCK', "archivedAt" timestamp,
      "rejectionReason" text, "updatedAt" timestamp DEFAULT now());
    CREATE TABLE "SystemAuditLog" (id text PRIMARY KEY, "actorType" text, "actorId" text,
      action text, "targetType" text, "targetId" text, metadata jsonb);
    CREATE FUNCTION grainline_listing_owner_stock_lock(p_listing_id text, p_seller_id text)
    RETURNS TABLE (id text, title text, "stockQuantity" integer, "listingType" text,
      status text, "isPrivate" boolean, "archivedAt" timestamp, "rejectionReason" text)
    LANGUAGE sql AS $$
      SELECT listing.id, listing.title, listing."stockQuantity", listing."listingType",
        listing.status::text, listing."isPrivate", listing."archivedAt", listing."rejectionReason"
      FROM "Listing" AS listing
      WHERE listing.id = p_listing_id AND listing."sellerId" = p_seller_id
      FOR UPDATE OF listing
    $$;
    CREATE FUNCTION grainline_listing_owner_stock_apply(
      p_listing_id text, p_seller_id text, p_apply_delta boolean,
      p_stock_delta integer, p_quantity integer
    ) RETURNS TABLE (id text, title text, "stockQuantity" integer, status text,
      "previousStockQuantity" integer, "previousStatus" text)
    LANGUAGE plpgsql AS $$
    BEGIN
      RETURN QUERY
      WITH previous_listing AS MATERIALIZED (
        SELECT listing.id, listing."stockQuantity", listing.status
        FROM "Listing" AS listing
        WHERE listing.id = p_listing_id AND listing."sellerId" = p_seller_id
        FOR UPDATE OF listing
      )
      UPDATE "Listing" AS target
      SET "stockQuantity" = CASE WHEN p_apply_delta
            THEN GREATEST(0, COALESCE(target."stockQuantity", 0) + p_stock_delta)
            ELSE p_quantity END,
          status = CASE
            WHEN target.status = 'ACTIVE' AND
              (CASE WHEN p_apply_delta THEN GREATEST(0, COALESCE(target."stockQuantity", 0) + p_stock_delta) ELSE p_quantity END) <= 0
              THEN 'SOLD_OUT'::"ListingStatus"
            WHEN target.status = 'SOLD_OUT' AND NOT target."isPrivate" AND
              (CASE WHEN p_apply_delta THEN GREATEST(0, COALESCE(target."stockQuantity", 0) + p_stock_delta) ELSE p_quantity END) > 0
              THEN 'ACTIVE'::"ListingStatus"
            ELSE target.status END,
          "updatedAt" = now()
      FROM previous_listing AS previous
      WHERE target.id = previous.id
      RETURNING target.id, target.title, target."stockQuantity", target.status::text,
        previous."stockQuantity", previous.status::text;
    END $$;`);
});
after(async () => { await db?.close(); });
function port(connection) {
  return {
    $queryRaw: async (parts, ...values) => (await connection.query(parts.reduce((sql, part, index) =>
      sql + (index ? `$${index}` : "") + part, ""), values)).rows,
    systemAuditLog: {
      findUnique: async ({ where }) => (await connection.query('SELECT * FROM "SystemAuditLog" WHERE id=$1', [where.id])).rows[0] ?? null,
      create: async ({ data }) => {
        const id = data.id ?? crypto.randomUUID();
        await connection.query('INSERT INTO "SystemAuditLog" VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [id, data.actorType, data.actorId, data.action, data.targetType, data.targetId, JSON.stringify(data.metadata)]);
        return { id };
      },
    },
  };
}
async function reset(quantity = 5, status = "DRAFT") {
  await db.exec('TRUNCATE "Listing", "SystemAuditLog"');
  await db.query('INSERT INTO "Listing" (id,"sellerId",title,"stockQuantity",status) VALUES ($1,$2,$3,$4,$5)',
    ["listing", "seller", "Test piece", quantity, status]);
}
async function quantity() { return (await db.query('SELECT "stockQuantity" FROM "Listing"')).rows[0].stockQuantity; }
function route({ failGuild = false, authenticated = true, owned = true, sellerProfileId = "seller", rejectReceipt = false, beforeTransaction, crossOrigin = false } = {}) {
  const tx = port(db);
  const prisma = { ...tx,
    // Evaluate the route's where clause; ignoring it would hide an ownership regression.
    listing: { findFirst: async ({ where }) => {
      const { id, sellerId, ...rest } = where;
      assert.deepEqual(rest, {}, "extend this mock to evaluate the new filter");
      const rows = (await db.query('SELECT * FROM "Listing" WHERE id=$1', [id])).rows;
      return rows.find((row) => sellerId === undefined || row.sellerId === sellerId) ?? null;
    } },
    $transaction: async (run) => {
      if (beforeTransaction) await beforeTransaction();
      return db.transaction((connection) => {
        const client = port(connection);
        if (rejectReceipt) client.systemAuditLog.create = async () => { throw Error("receipt failure"); };
        return run(client);
      });
    },
  };
  const dependencies = {
    "@clerk/nextjs/server": { auth: async () => ({ userId: authenticated ? "clerk_owner" : null }) },
    "next/server": { after() {} }, "@sentry/nextjs": { captureException() {} },
    "@/lib/db": { prisma }, "@/lib/apiAccountAccess": { accountAccessErrorResponse: () => null },
    "@/lib/privateResponse": { privateJson: (data, init) => Response.json(data, init), privateResponse: (x) => x },
    "@/lib/notifications": { createNotification: async () => {}, shouldSendEmail: async () => false },
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: {} },
    "@/lib/notificationOwnerAccess": { findRecentOwnerLowStockNotification: async () => null },
    "@/lib/stockNotificationAccess": { stockNotificationRestockCandidates: async () => [] },
    "@/lib/notificationServiceAccess": {}, "@/lib/email": {}, "@/lib/emailOutbox": {},
    "@/lib/userEmailDeliveryAccess": { userEmailDeliveryRecipients: async () => [] },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "owner" }) },
    "@/lib/sellerProfileOwnerAccess": { sellerOwnerCore: async () => (
      owned ? { sellerProfileId, displayName: "Seller", createdAt: new Date(), chargesEnabled: true, vacationMode: false } : null
    ) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/concurrency": {}, "@/lib/stockMutationState": stock,
    "@/lib/listingStockMutation": receipts,
    "@/lib/dbUserContext": { withDbUserContext: async (_userId, operation) => prisma.$transaction(operation) },
    "@/lib/listingOwnerAccess": { listingOwnerActionState: async (_userId, listingId) => {
      if (!owned || sellerProfileId !== "seller") return null;
      const row = (await db.query('SELECT * FROM "Listing" WHERE id=$1 AND "sellerId"=$2', [listingId, sellerProfileId])).rows[0];
      return row ? { ...row, sellerId: row.sellerId } : null;
    } },
    "@/lib/searchCache": { refreshCommittedInventoryCaches() {} },
    "@/lib/guildListingThreshold": { syncGuildMemberListingThreshold: async () => { if (failGuild) throw Error("post-commit guild failure"); } },
    "@/lib/requestBody": { readBoundedJson: (req) => req.json(), isInvalidJsonBodyError: () => false, isRequestBodyTooLargeError: () => false },
    "@/lib/serverErrorLogger": { logServerError() {} },
    "@/lib/systemAudit": { logSystemActionOrThrow: ({ client, ...data }) => client.systemAuditLog.create({ data }).then((row) => row.id) },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => crossOrigin ? {} : null },
    zod: { z },
  };
  const { outputText } = ts.transpileModule(readFileSync("src/app/api/listings/[id]/stock/route.ts", "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const routeModule = { exports: {} };
  new Function("require", "module", "exports", outputText)((name) => {
    assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name];
  }, routeModule, routeModule.exports);
  const alias = ts.transpileModule(readFileSync("src/app/api/listings/[id]/stock/adjustments/route.ts", "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const aliasModule = { exports: {} };
  new Function("require", "module", "exports", alias.outputText)((name) => {
    assert.equal(name, "../route"); return routeModule.exports;
  }, aliasModule, aliasModule.exports);
  assert.equal(aliasModule.exports.PATCH, routeModule.exports.PATCH);
  return (payload) => aliasModule.exports.PATCH(new Request("http://localhost/stock/adjustments", { method: "PATCH", body: JSON.stringify(payload) }),
    { params: Promise.resolve({ id: "listing" }) });
}
function attempt(overrides = {}) {
  return { quantity: 10, expectedQuantity: 5, mutationId: crypto.randomUUID(), issuedAt: Date.now(), ...overrides };
}
test("actual route applies one adjustment when a committed response is lost", async () => {
  await reset(); const patch = route(); const input = attempt();
  assert.equal((await patch(input)).status, 200);
  assert.equal((await patch(input)).status, 200);
  assert.equal(await quantity(), 10);
});
test("actual route recovers a post-commit failure without repeating its delta", async () => {
  await reset(); const input = attempt();
  assert.equal((await route({ failGuild: true })(input)).status, 500);
  assert.equal(await quantity(), 10);
  assert.equal((await route()(input)).status, 200);
  assert.equal(await quantity(), 10);
});
test("legitimate delta preserves stock already consumed by checkout", async () => {
  await reset(2); assert.equal((await route()(attempt())).status, 200);
  assert.equal(await quantity(), 7);
});

test("the actual edit writer preserves newer inventory on an unrelated content save", async () => {
  await reset(8);
  const editSource = readFileSync("src/app/dashboard/listings/[id]/edit/page.tsx", "utf8");
  assert.match(editSource, /updateListingOwnerContent\(tx,/);
  assert.match(editSource, /listingType !== stockContext\.listingType[\s\S]*prepareListingStockMutation/);
  assert.doesNotMatch(editSource, /tx\.listing\.update\(/);
  await db.query('UPDATE "Listing" SET title=$1', ["Edited"]);
  assert.equal(await quantity(), 8);
  assert.equal((await db.query('SELECT title FROM "Listing"')).rows[0].title, "Edited");
});

test("authentication, ownership, missing identity and payload drift cannot mutate stock", async () => {
  await reset(); const input = attempt();
  assert.equal((await route({ crossOrigin: true })(input)).status, 403);
  assert.equal((await route({ authenticated: false })(input)).status, 401);
  assert.equal((await route({ owned: false })(input)).status, 404);
  // Another maker's request finds nothing and changes nothing, and must not
  // learn the listing's type (400 for made-to-order would reveal it exists).
  assert.equal((await route({ sellerProfileId: "other-seller" })(input)).status, 404);
  await db.exec('UPDATE "Listing" SET "listingType"=\'MADE_TO_ORDER\'');
  assert.equal((await route({ sellerProfileId: "other-seller" })(input)).status, 404);
  await db.exec('UPDATE "Listing" SET "listingType"=\'IN_STOCK\'');
  assert.equal((await route()({ quantity: 10, expectedQuantity: 5 })).status, 400);
  assert.equal(await quantity(), 5);
  assert.equal((await route()(input)).status, 200);
  assert.equal((await route()({ ...input, quantity: 11 })).status, 409);
  assert.equal((await route()({ ...input, issuedAt: input.issuedAt + 1 })).status, 409);
  assert.equal(await quantity(), 10);
});
test("receipt insertion failure rolls back the adjustment and permits a safe retry", async () => {
  await reset(); const input = attempt();
  assert.equal((await route({ rejectReceipt: true })(input)).status, 500);
  assert.equal(await quantity(), 5);
  assert.equal((await route()(input)).status, 200);
  assert.equal(await quantity(), 10);
});
test("unknown expired requests are definitively unapplied; known receipts remain recoverable", async () => {
  await reset(); const old = attempt({ issuedAt: Date.now() - receipts.STOCK_MUTATION_WINDOW_MS });
  const rejected = await route()(old);
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).mutationNotApplied, true);
  assert.equal(await quantity(), 5);
  const input = attempt(); await route()(input);
  await db.transaction(async (connection) => {
    const claim = await receipts.prepareListingStockMutation(port(connection), { listingId: "listing", sellerId: "seller", actorId: "owner" },
      input, { kind: "inventory", quantity: 10, expectedQuantity: 5 }, () => input.issuedAt + 2 * receipts.STOCK_MUTATION_WINDOW_MS);
    assert.equal(claim.replayed, true);
  });
  assert.equal(await quantity(), 10);
});
test("replay never reapplies an adjustment after a later checkout or independent stock change", async () => {
  await reset(); const input = attempt(); await route()(input);
  await db.exec('UPDATE "Listing" SET "stockQuantity"="stockQuantity"-3');
  const replay = await route()(input);
  assert.equal(replay.status, 200);
  const receipt = await replay.json();
  assert.equal(receipt.stockQuantity, 10);
  assert.deepEqual(receipt.currentStockState, { kind: "IN_STOCK", quantity: 7 });
  assert.equal(await quantity(), 7);
  await route()(attempt({ quantity: 12, expectedQuantity: 7 }));
  const later = await (await route()(input)).json();
  assert.equal(later.stockQuantity, 10);
  assert.deepEqual(later.currentStockState, { kind: "IN_STOCK", quantity: 12 });
  assert.equal(await quantity(), 12);
});
test("a replay acknowledges that a later listing-type change removed manual stock", async () => {
  await reset(); const input = attempt(); await route()(input);
  await db.exec('UPDATE "Listing" SET "listingType"=\'MADE_TO_ORDER\', "stockQuantity"=NULL');
  const replay = await route()(input);
  assert.equal(replay.status, 200);
  const receipt = await replay.json();
  assert.equal(receipt.stockQuantity, 10);
  assert.deepEqual(receipt.currentStockState, { kind: "NO_MANUAL_STOCK" });
  assert.equal(await quantity(), null);
});
test("a fresh stock request cannot edit a made-to-order listing", async () => {
  await reset();
  await db.exec('UPDATE "Listing" SET "listingType"=\'MADE_TO_ORDER\', "stockQuantity"=NULL');
  const response = await route()(attempt());
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.mutationNotApplied, true);
  assert.deepEqual(body.currentStockState, { kind: "NO_MANUAL_STOCK" });
  assert.equal((await db.query('SELECT count(*)::int AS n FROM "SystemAuditLog"')).rows[0].n, 0);
});
test("an expired unknown request confirms that manual stock is no longer available", async () => {
  await reset();
  await db.exec('UPDATE "Listing" SET "listingType"=\'MADE_TO_ORDER\', "stockQuantity"=NULL');
  const response = await route()(attempt({ issuedAt: Date.now() - receipts.STOCK_MUTATION_WINDOW_MS }));
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.mutationNotApplied, true);
  assert.deepEqual(body.currentStockState, { kind: "NO_MANUAL_STOCK" });
});
test("receipt corruption fails closed without applying another adjustment", async () => {
  await reset(); const input = attempt(); await route()(input);
  await db.exec(`UPDATE "SystemAuditLog" SET metadata = jsonb_set(metadata, '{requestHash}', '"wrong"')`);
  assert.equal((await route()(input)).status, 409);
  assert.equal(await quantity(), 10);
});
test("listing-type receipt prevents replay even after the listing returns to its original type", async () => {
  await reset(); const identity = attempt(); const scope = { listingId: "listing", sellerId: "seller", actorId: "owner" };
  const payload = { kind: "listing-type", previousType: "IN_STOCK", listingType: "MADE_TO_ORDER", stockQuantity: null };
  await db.transaction(async (connection) => {
    const tx = port(connection); const claim = await receipts.prepareListingStockMutation(tx, scope, identity, payload);
    await connection.exec('UPDATE "Listing" SET "listingType"=\'MADE_TO_ORDER\', "stockQuantity"=NULL');
    await receipts.recordListingStockMutation(tx, claim, { listingType: "MADE_TO_ORDER", stockQuantity: null });
  });
  await db.exec('UPDATE "Listing" SET "listingType"=\'IN_STOCK\', "stockQuantity"=2');
  await db.transaction(async (connection) => {
    const tx = port(connection); const claim = await receipts.prepareListingStockMutation(tx, scope, identity, payload);
    assert.equal(claim.replayed, true);
    await assert.rejects(receipts.recordListingStockMutation(tx, claim, {}));
  });
  assert.equal(await quantity(), 2);
  const source = readFileSync("src/app/dashboard/listings/[id]/edit/page.tsx", "utf8");
  assert.match(source, /if \(modeMutation\?\.replayed\) throw new StockMutationConflict/);
  assert.match(source, /locked\.listingType !== stockContext\.listingType/);
  assert.match(source, /recordListingStockMutation\(tx, modeMutation/);
});

test("locked ownership/type rechecks reject a change after the optimistic read", async () => {
  for (const change of ['"sellerId"=\'another-seller\'', '"listingType"=\'MADE_TO_ORDER\'']) {
    await reset();
    const response = await route({ beforeTransaction: () => db.exec(`UPDATE "Listing" SET ${change}`) })(attempt());
    assert.ok([404, 409].includes(response.status)); assert.equal(await quantity(), 5);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM "SystemAuditLog"')).rows[0].n, 0);
  }
});
test("freshness is evaluated after the lock and malformed saved outcomes cannot reapply stock", async () => {
  await reset(); const input = attempt(); const tx = port(db);
  let clock = input.issuedAt;
  const lockedQuery = tx.$queryRaw;
  tx.$queryRaw = async (...args) => {
    const rows = await lockedQuery(...args); clock += receipts.STOCK_MUTATION_WINDOW_MS; return rows;
  };
  await assert.rejects(receipts.prepareListingStockMutation(tx,
    { listingId: "listing", sellerId: "seller", actorId: "owner" }, input, {}, () => clock), receipts.StockMutationExpired);
  assert.equal(await quantity(), 5);
  await route()(input);
  await db.exec(`UPDATE "SystemAuditLog" SET metadata = jsonb_set(metadata, '{result}', 'null')`);
  assert.equal((await route()(input)).status, 500); assert.equal(await quantity(), 10);
});
test("replay reuses the co-committed low-stock source and never publishes a draft", async () => {
  await reset(); const input = attempt({ quantity: 2 });
  const first = await route()(input); assert.equal(first.status, 200);
  assert.equal((await first.json()).status, "DRAFT");
  assert.equal((await route()(input)).status, 200);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM "SystemAuditLog"')).rows[0].n, 2);
  assert.equal(await quantity(), 2);
});

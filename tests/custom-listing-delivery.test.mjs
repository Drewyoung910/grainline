import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import * as crypto from "node:crypto";
import * as context from "../src/lib/dbUserContextState.ts";
import { PGlite } from "@electric-sql/pglite";
import * as prisma from "@prisma/client";
import * as lengths from "../src/lib/textLength.ts";
import { ListingStatus } from "@prisma/client";
import * as listingEditorInput from "../src/lib/listingEditorInput.ts";
import * as listingPackageInput from "../src/lib/listingPackageInput.ts";
import * as listingFulfillmentDays from "../src/lib/listingFulfillmentDays.ts";
import * as listingPrice from "../src/lib/listingPrice.ts";
import * as money from "../src/lib/money.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as prismaError from "../src/lib/prismaRawSqlError.ts";
import { listingDomainPreparationMigrationPath } from "./helpers/listing-domain-preparation-migration-path.mjs";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function find(node, prop) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) return node.map(child => find(child, prop)).find(Boolean);
  return node.props?.[prop] || find(node.props?.children, prop);
}

function ownerAccess(client, failSync = false) {
  return loadWithStubs("src/lib/listingOwnerAccess.ts", {
    "node:crypto": crypto, "@prisma/client": prisma, "@/lib/textLength": lengths,
    "@/lib/money": money,
    "@/lib/dbUserContext": { withDbUserContext: async (_, run) => run(client) },
    "@/lib/directUploadLifecycle": { syncListingDirectUploadReferences: async () => { if (failSync) throw Error("upload sync failed"); } },
  });
}
const { customListingAttemptId } = ownerAccess();
const nonce = crypto.randomUUID();
const piece = customListingAttemptId("maker", nonce);
const saved = { savedListing: piece };
const source = { conversationId: "thread", buyerId: "buyer" };
const recovery = new RegExp("redirect:/dashboard/listings/custom[?]savedListing=" + piece + "$");
const thread = /redirect:\/messages\/thread$/;
function fields() {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    customAttempt: nonce, conversationId: "thread", reservedForUserId: "buyer", title: "Maple desk", description: "Desk",
    price: "250", listingType: "MADE_TO_ORDER", category: "FURNITURE",
    processingTimeMinDays: "2", processingTimeMaxDays: "7",
    pkgLengthIn: "", pkgHeightIn: "", pkgWidthIn: "", pkgWeightLb: "",
    imageUrlsJson: "[]", imageOriginalUrlsJson: "[]", imageAltTextsJson: "[]",
  })) form.set(key, value);
  return form;
}

// Exercise the actual server actions and delivery helper. The in-memory port
// models the SQL authority returning the same message after a lost response.
function fixture() {
  const state = { seller: "shop", authorized: true, allowed: true, delivery: "ok", hold: false,
    created: 0, sends: [], notifications: [], emails: 0, errors: [], reversals: [], cards: 0 };
  const conversation = {
    getActorConversation: async () => ({ userAId: "maker", userBId: "buyer" }),
    startActorConversation: async () => ({ conversationId: "thread" }),
    findLatestActorCustomOrderRequest: async () => null,
    sendActorCustomOrderReady: async (actor, id) => {
      state.sends.push([actor, id, state.listing.status]);
      if (state.delivery === "blocked" || state.delivery === "mismatch") {
        throw Object.assign(new Error("refused"), { name: "PrismaClientKnownRequestError",
          code: "P2010", clientVersion: "test", meta: { code: state.delivery === "blocked" ? "42501" : "23514" } });
      }
      if (state.delivery === "offline") throw Error("offline");
      const created = state.cards === 0;
      if (created) state.cards++;
      if (state.delivery === "lost") throw Error("lost response");
      return { messageId: "card", listingId: id, sellerUserId: actor, buyerUserId: "buyer",
        conversationId: "thread", listingTitle: "Maple desk", currency: "usd", priceCents: 25000, created };
    },
  };
  const delivery = loadWithStubs("src/lib/customOrderReadyLink.ts", {
    "@/lib/conversationMessageAuthority": conversation,
    "@/lib/prismaRawSqlError": prismaError,
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { MESSAGE: "MESSAGE" } },
    "@/lib/notifications": { createNotification: async row => state.notifications.push(row) },
    "@/lib/userEmailDeliveryAccess": { userEmailDeliveryRecipient: async () => ({ email: "buyer@example.test" }) },
    "@/lib/email": { sendCustomOrderReady: async () => { state.emails++; } },
  });
  const page = loadWithStubs("src/app/dashboard/listings/custom/page.tsx", {
    "node:crypto": crypto,
    "@prisma/client": { ListingStatus },
    "next/navigation": { redirect: path => { throw Error("redirect:" + path); } },
    "@clerk/nextjs/server": { auth: async () => ({ userId: state.authorized ? "signed-in" : null }) },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: state.allowed }) },
    "@/lib/ensureSeller": { ensureSeller: async () => ({
      me: { id: "maker" }, seller: { id: state.seller, userId: "maker", chargesEnabled: true },
    }) },
    "@/lib/ai-review": { reviewListingWithAI: async () => ({
      approved: !state.hold, confidence: 1, flags: [], altTexts: [],
    }) },
    "@/lib/publicPaths": { publicListingPath: id => "/listing/" + id },
    "@/lib/conversationMessageAuthority": conversation,
    "@/lib/userRelationshipAccess": { userConversationParticipants: async () => [{ id: "buyer" }] },
    "@/lib/customOrderReadyLink": delivery,
    "@/lib/prismaRawSqlError": prismaError,
    "@/lib/listingEditorInput": listingEditorInput,
    "@/lib/listingPackageInput": listingPackageInput,
    "@/lib/listingFulfillmentDays": listingFulfillmentDays,
    "@/lib/listingPrice": listingPrice,
    "@/lib/sanitize": sanitize,
    "@/lib/money": money,
    "@/lib/serverErrorLogger": { logServerError: (_, context) => state.errors.push(context.source) },
    "@/lib/uploadPersistenceVerification": { verifyFirstPartyMediaUrlPairsForUser: async () => ({ ok: true, pairs: [] }) },
    "@/lib/listingOwnerAccess": {
      customListingAttemptId,
      createListingOwner: async (actor, input) => {
        const id = customListingAttemptId(actor, input.customAttempt);
        if (state.listing || state.failBefore) throw Error("insert failed");
        state.created++;
        state.listing = { ...input, id, sellerId: "shop", updatedAt: new Date(1), currency: "usd" };
        if (state.lostInsert) throw Error("lost commit response");
        return { ...state.listing };
      },
      listingOwnerActionState: async (actor, id) => actor === "maker" && id === state.listing?.id ? state.listing : null,
      listingOwnerAiReviewContext: async () => ({ sellerProfileId: "shop",
        listingUpdatedAt: new Date(state.stale ? 2 : 1), recentTitles: [], photoUrls: [] }),
      listingOwnerTransition: async (_, input) => {
        state.reversals.push(input);
        if (state.race) return false;
        state.listing.status = "DRAFT";
        return true;
      },
    },
    "@/lib/listingAiReviewTransition": {
      applyVersionBoundListingAiReviewTransition: async () => true,
      applyVersionBoundListingAiReviewTransitionState: async () => {
        state.listing.status = "ACTIVE";
        state.listing.updatedAt = new Date(2);
        return { applied: true, updatedAt: new Date(2) };
      },
    },
  });
  state.render = params => page.default({ searchParams: Promise.resolve(params) });
  state.action = async params => find(await state.render(params), "action");
  state.create = async (form = fields()) => (await state.action(source))(null, form);
  return state;
}

test("lost message acknowledgement recovers the same card without creating another listing or email", async () => {
  const f = fixture();
  f.delivery = "lost";
  await assert.rejects(f.create(), recovery);
  assert.equal(f.cards, 1);
  assert.deepEqual(f.errors, ["custom_listing_after_create"]);
  assert.deepEqual(f.reversals, []);
  const retry = await f.action({ ...saved, buyerId: "other", conversationId: "wrong" });
  f.delivery = "ok";
  await assert.rejects(retry(), thread);
  assert.equal(f.created, 1);
  assert.equal(f.cards, 1);
  assert.equal(f.emails, 0);
  assert.deepEqual(f.sends, Array(2).fill(["maker", piece, "ACTIVE"]));
  assert.equal(f.notifications[0].sourceId, "card");
  assert.equal(f.notifications[0].userId, "buyer");
});

test("an unavailable writer can recover after creation, and repeated attempts reuse the card", async () => {
  const f = fixture();
  f.delivery = "offline";
  await assert.rejects(f.create(), recovery);
  const retry = await f.action(saved);
  assert.match((await retry()).error, /unconfirmed/);
  f.delivery = "blocked";
  assert.match((await retry()).error, /unavailable/);
  f.delivery = "mismatch";
  assert.match((await retry()).error, /contact support/);
  f.delivery = "ok";
  await assert.rejects(retry(), thread);
  await assert.rejects(retry(), thread);
  assert.equal(f.created, 1);
  assert.equal(f.cards, 1);
  assert.equal(f.emails, 1);
  assert.deepEqual(f.reversals, []);
});

test("confirmed refusal only returns the activated version to draft", async () => {
  for (const race of [false, true]) {
    const f = fixture();
    f.race = race;
    f.delivery = "blocked";
    await assert.rejects(f.create(), recovery);
    assert.deepEqual(f.reversals, [{ listingId: piece, operation: "RETURN_TO_DRAFT", expectedUpdatedAt: new Date(2) }]);
    assert.equal(f.listing.status, race ? "ACTIVE" : "DRAFT");
    assert.equal(Boolean(await f.action(saved)), race);
    assert.equal(f.cards, 0);
  }
});

test("held or changed reviews never send a link or offer creation again", async () => {
  for (const stale of [true, false]) {
    const f = fixture();
    f.hold = true;
    f.stale = stale;
    await assert.rejects(f.create(), stale ? recovery : new RegExp("redirect:/listing/" + piece + "[?]preview=1"));
    assert.equal(f.listing.status, "PENDING_REVIEW");
    assert.equal(await f.action(saved), undefined);
    assert.deepEqual(f.sends, []);
  }
});

test("retries recheck auth, rate, seller ownership, status, version and reservation", async () => {
  const f = fixture();
  await assert.rejects(f.create(), thread);
  const retry = await f.action(saved);
  f.authorized = false;
  await assert.rejects(retry(), /redirect:\/sign-in/);
  f.authorized = true;
  f.allowed = false;
  assert.match((await retry()).error, /Too many/);
  f.allowed = true;
  const original = f.listing;
  for (const patch of [{ sellerId: "another" }, { isPrivate: false }, { archivedAt: new Date() },
    { reservedForUserId: null }, { customOrderConversationId: null }, { updatedAt: new Date(3) }, { status: "SOLD" }]) {
    f.listing = { ...original, ...patch };
    assert.match((await retry()).error, /changed/);
  }
  assert.equal(f.sends.length, 1);
  assert.equal(f.emails, 1);
});

test("malformed or duplicate buyer and thread identifiers cannot create a listing", async () => {
  const f = fixture();
  for (const key of ["conversationId", "reservedForUserId"]) {
    const form = fields();
    form.append(key, "other");
    assert.equal((await f.create(form)).ok, false);
  }
  await assert.rejects(f.render({ ...source, buyerId: ["buyer"] }), /redirect:\/messages/);
  await assert.rejects(f.render({ savedListing: ["piece"] }), /redirect:\/dashboard\/listings/);
  assert.equal(f.created, 0);
});

test("a mounted draft keeps its attempt on refresh and a new draft starts separately", async () => {
  const f = fixture();
  const initial = find(await f.render(source), "initial");
  const refreshed = find(await f.render(source), "initial");
  assert.ok(customListingAttemptId("maker", initial));
  assert.ok(customListingAttemptId("maker", refreshed));
  assert.notEqual(initial, refreshed);
  let mounted;
  const Attempt = loadWithStubs("src/app/dashboard/listings/custom/CustomListingAttempt.tsx", {
    react: { useState: value => [mounted ??= value] },
  }).default;
  const first = Attempt({ initial });
  assert.equal(first.props.name, "customAttempt");
  assert.equal(first.props.value, initial);
  assert.equal(Attempt({ initial: refreshed }).props.value, initial);
  mounted = undefined;
  assert.equal(Attempt({ initial: refreshed }).props.value, refreshed);
});

test("a lost creation response opens the actual saved reservation without publishing it", async () => {
  const f = fixture();
  f.lostInsert = true;
  const recovered = "redirect:/dashboard/listings/custom?savedListing=" + piece + "&recovered=1";
  await assert.rejects(f.create(), { message: recovered });
  assert.equal(f.listing.status, "PENDING_REVIEW");
  const changed = fields();
  changed.set("price", "500");
  await assert.rejects(f.create(changed), { message: recovered });
  assert.equal(f.created, 1);
  assert.equal(f.listing.priceCents, 25000);
  assert.equal(f.sends.length, 0);
  for (const patch of [{ sellerId: "elsewhere" }, { reservedForUserId: "other" },
    { customOrderConversationId: "another" }, { isPrivate: false }, { archivedAt: new Date() }]) {
    const original = f.listing;
    f.listing = { ...original, ...patch };
    await assert.rejects(f.create(), /insert failed/);
    f.listing = original;
  }
});

test("two submissions of one form produce one activation and one message", async () => {
  const f = fixture();
  const submit = await f.action(source);
  const results = await Promise.allSettled([submit(null, fields()), submit(null, fields())]);
  assert.deepEqual(results.map(r => r.reason?.message).sort(), [
    "redirect:/dashboard/listings/custom?savedListing=" + piece + "&recovered=1",
    "redirect:/messages/thread",
  ]);
  assert.equal(f.created, 1);
  assert.equal(f.cards, 1);
  assert.equal(f.emails, 1);
  assert.equal(f.sends.length, 1);
});

test("a failed insert can be retried, malformed attempts cannot create anything", async () => {
  const f = fixture();
  assert.notEqual(piece, customListingAttemptId("other", nonce));
  assert.notEqual(piece, customListingAttemptId("maker", crypto.randomUUID()));
  assert.notEqual(piece, nonce);
  for (const value of [null, "invalid", nonce]) {
    const form = fields();
    if (value === null) form.delete("customAttempt");
    else if (value === nonce) form.append("customAttempt", value);
    else form.set("customAttempt", value);
    assert.equal((await f.create(form)).ok, false);
  }
  f.failBefore = true;
  await assert.rejects(f.create(), /insert failed/);
  assert.equal(f.created, 0);
  f.failBefore = false;
  await assert.rejects(f.create(), thread);
  assert.equal(f.created, 1);
});

function sqlFunction(migration, name) {
  const sql = readFileSync(migration ? "prisma/migrations/" + migration + "/migration.sql"
    : listingDomainPreparationMigrationPath(), "utf8");
  const start = sql.indexOf((migration ? "CREATE OR REPLACE" : "CREATE") + " FUNCTION public." + name + "(");
  const delimiter = "$" + name + "$;";
  const end = sql.indexOf(delimiter, start);
  assert.ok(start >= 0 && end > start);
  return sql.slice(start, end + delimiter.length);
}

test("real owner insert rejects a second submission and ready-card reuse rechecks eligibility", async t => {
  // Match adapter-pg's UTC decoding for Prisma timestamp without time zone.
  const db = new PGlite({ parsers: { 1114: value => new Date(value.replace(" ", "T") + "Z") } });
  t.after(() => db.close());
  await db.exec(`
    CREATE TYPE "ListingStatus" AS ENUM ('ACTIVE', 'DRAFT', 'PENDING_REVIEW', 'SOLD', 'SOLD_OUT', 'HIDDEN');
    CREATE TYPE "Category" AS ENUM ('FURNITURE');
    CREATE TYPE "ListingType" AS ENUM ('MADE_TO_ORDER', 'IN_STOCK');
    CREATE TABLE "Photo" (id text PRIMARY KEY, "listingId" text, url text, "originalUrl" text,
      "altText" text, "sortOrder" int, "createdAt" timestamp);
    CREATE TABLE "ListingVariantGroup" ("listingId" text);
    CREATE TABLE "User" (id text PRIMARY KEY, banned boolean DEFAULT false, "deletedAt" timestamp);
    CREATE TABLE "Block" ("blockerId" text, "blockedId" text);
    CREATE TABLE "SellerProfile" (id text, "userId" text, "chargesEnabled" boolean,
      "stripeAccountSupported" boolean, "vacationMode" boolean, "displayName" text);
    CREATE TABLE "SellerProfilePrivate" ("sellerProfileId" text, "stripeAccountId" text);
    CREATE TABLE "Listing" ("archivedAt" timestamp, "rejectionReason" text, id text PRIMARY KEY, "sellerId" text, "reservedForUserId" text,
      "customOrderConversationId" text, "isPrivate" boolean, status "ListingStatus",
      title text, "priceCents" int, currency text, description text, "createdAt" timestamp, "updatedAt" timestamp,
      tags text[], "metaDescription" text, materials text[], "productLengthIn" float, "productWidthIn" float,
      "productHeightIn" float, "packagedLengthCm" float, "packagedWidthCm" float, "packagedHeightCm" float,
      "packagedWeightGrams" int, category "Category", "listingType" "ListingType", "stockQuantity" int,
      "shipsWithinDays" int, "processingTimeMinDays" int, "processingTimeMaxDays" int);
    CREATE TABLE "Conversation" (id text, "userAId" text, "userBId" text);
    CREATE TABLE "Message" (id text PRIMARY KEY, "conversationId" text, "senderId" text,
      "recipientId" text, "contextListingId" text, body text, kind text, "isSystemMessage" boolean,
      "createdAt" timestamp);
    INSERT INTO "User" (id) VALUES ('maker'), ('buyer');
    INSERT INTO "SellerProfile" VALUES ('shop','maker',true,true,false,'Shop');
    INSERT INTO "SellerProfilePrivate" VALUES ('shop','fixture');
    ALTER TABLE "SellerProfile" ADD COLUMN "ownerAccountActive" boolean DEFAULT true;
    SET app.user_id = 'maker';
    INSERT INTO "Conversation" VALUES ('thread','buyer','maker');
  `);
  await db.exec(sqlFunction("20260726022500_prepare_conversation_message_authority", "grainline_conversation_lock_pair_core"));
  await db.exec(sqlFunction("20261013150000_move_custom_order_seller_private_sql_callers", "grainline_message_send_custom_order_ready"));
  const { sendActorCustomOrderReady } = loadWithStubs("src/lib/conversationMessageAuthority.ts", {
    "node:crypto": crypto, "@/lib/dbUserContextState": context,
  });
  const port = {
    async $queryRaw(strings, ...args) {
      const sql = strings.reduce((text, part, i) => text + (i ? "$" + i : "") + part, "");
      return (await db.query(sql, args)).rows;
    },
  };
  await db.exec(sqlFunction(null, "grainline_listing_children_replace_core"));
  await db.exec(sqlFunction(null, "grainline_listing_owner_create"));
  await db.exec(sqlFunction(null, "grainline_listing_owner_action_state"));
  const { createListingOwner, listingOwnerActionState } = ownerAccess(port);
  const input = { customAttempt: nonce, status: "PENDING_REVIEW", isPrivate: true,
    reservedForUserId: "buyer", customOrderConversationId: "thread", title: "Desk", description: "Desk",
    priceCents: 25000, tags: [], metaDescription: null, materials: [], productLengthIn: null,
    productWidthIn: null, productHeightIn: null, packagedLengthCm: null, packagedWidthCm: null,
    packagedHeightCm: null, packagedWeightGrams: null, category: "FURNITURE", listingType: "MADE_TO_ORDER",
    stockQuantity: null, shipsWithinDays: null, processingTimeMinDays: 2, processingTimeMaxDays: 7,
    photos: [], variantGroups: [] };
  await t.test("ordinary saves commit a receipt with photos, blocking changed intent and deleted draft replays", async () => {
    await db.exec(readFileSync("prisma/migrations/20260529173000_add_system_audit_log/migration.sql", "utf8"));
    const draft = { ...input, customAttempt: undefined, listingAttempt: nonce, status: "DRAFT",
      isPrivate: false, reservedForUserId: null, customOrderConversationId: null,
      photos: [{ url: "crop", originalUrl: "source", altText: "Desk" }] };
    const run = (operation, failSync = false) => db.transaction(async tx => {
      const client = {
        async $queryRaw(parts, ...values) {
          const sql = parts.reduce((text, part, i) => text + (i ? "$" + i : "") + part, "");
          return (await tx.query(sql, values)).rows;
        },
        systemAuditLog: {
          findUnique: async ({ where }) => (await tx.query('SELECT * FROM "SystemAuditLog" WHERE id=$1', [where.id])).rows[0],
          create: async ({ data }) => {
            await tx.query('INSERT INTO "SystemAuditLog" (id,"actorType","actorId",action,"targetType","targetId",metadata) VALUES ($1,$2,$3,$4,$5,$6,$7)',
              [data.id, data.actorType, data.actorId, data.action, data.targetType, data.targetId, JSON.stringify(data.metadata)]);
          },
        },
      };
      return operation(ownerAccess(client, failSync));
    });
    const save = api => api.createListingOwner("maker", draft);
    const replay = api => api.createListingOwner("maker", { ...draft, status: "PENDING_REVIEW", priceCents: 40000 });
    const lookup = api => api.savedListingAttempt("maker", nonce);
    const counts = async () => (await db.query('SELECT (SELECT count(*)::int FROM "Listing") AS listings, (SELECT count(*)::int FROM "Photo") AS photos, (SELECT count(*)::int FROM "SystemAuditLog") AS receipts')).rows[0];
    await assert.rejects(run(save, true), /upload sync failed/);
    assert.deepEqual(await counts(), { listings: 0, photos: 0, receipts: 0 });
    const original = await run(save);
    await assert.rejects(run(replay), { code: "23505" });
    assert.deepEqual(await counts(), { listings: 1, photos: 1, receipts: 1 });
    const recovered = await run(lookup);
    assert.equal(recovered.listing.id, original.id);
    assert.equal(recovered.listing.status, "DRAFT");
    assert.equal(recovered.listing.priceCents, 25000);
    assert.equal(await run(api => api.savedListingAttempt("other", nonce)), null);
    await db.exec('DELETE FROM "Photo"; DELETE FROM "Listing"');
    await assert.rejects(run(replay), { code: "23505" });
    assert.deepEqual(await run(lookup), { listing: null });
    assert.deepEqual(await counts(), { listings: 0, photos: 0, receipts: 1 });
  });
  const created = await createListingOwner("maker", input);
  assert.equal(created.id, piece);
  await assert.rejects(createListingOwner("maker", { ...input, priceCents: 40000 }), { code: "23505" });
  assert.deepEqual((await db.query('SELECT id, "priceCents" FROM "Listing"')).rows, [{ id: piece, priceCents: 25000 }]);
  await t.test("seller cannot reopen a custom piece with an order or a pending checkout", async () => {
    await db.exec(`
      ALTER TABLE "Conversation" ADD COLUMN "contextListingId" text;
      CREATE TABLE "OrderItem" ("listingId" text);
      CREATE TABLE "Review" ("listingId" text);
      CREATE TABLE "CheckoutStockReservation" (status text, "reservedItems" jsonb, "sourceSnapshot" jsonb);
    `);
    const sql = readFileSync("prisma/migrations/20261013040000_add_listing_archived_at/migration.sql", "utf8");
    const start = sql.indexOf("CREATE FUNCTION public.grainline_listing_delete_reference_state(");
    const end = sql.indexOf("REVOKE ALL ON FUNCTION", start);
    assert.ok(start >= 0 && end > start);
    await db.exec(sql.slice(start, end));
    const { canReopenCustomSale, listingHasNoOpenCheckout } = ownerAccess(port);
    assert.equal(await listingHasNoOpenCheckout(port, "maker", piece), true);
    assert.equal(await listingHasNoOpenCheckout(port, "buyer", piece), false);
    assert.equal(await canReopenCustomSale("maker", piece), true);
    assert.equal(await canReopenCustomSale("buyer", piece), false);
    await db.query(`INSERT INTO "CheckoutStockReservation" VALUES ('SESSION_CREATED','[]',$1)`,
      [JSON.stringify({ items: [{ listing: { id: piece } }] })]);
    assert.equal(await canReopenCustomSale("maker", piece), false);
    assert.equal(await listingHasNoOpenCheckout(port, "maker", piece), false);
    await db.exec('DELETE FROM "CheckoutStockReservation"');
    await db.exec(sqlFunction(null, "grainline_listing_owner_delete_lock"));
    await db.exec(sqlFunction(null, "grainline_listing_owner_review_transition"));
    await db.exec(`
      ALTER TABLE "Listing" ADD COLUMN "sellerPubliclyOrderable" boolean DEFAULT true,
        ADD COLUMN "aiReviewScore" double precision, ADD COLUMN "aiReviewFlags" text[];
      UPDATE "Listing" SET status='SOLD';
    `);
    const { applyVersionBoundListingAiReviewTransition: apply } = loadWithStubs("src/lib/listingAiReviewTransition.ts", {
      "@prisma/client": prisma, "@/lib/textLength": lengths, "@/lib/listingOwnerAccess": ownerAccess(port),
      "@/lib/dbUserContext": { withDbUserContext: (_, run) => db.transaction(tx => run({
        async $queryRaw(parts, ...values) {
          if (parts.text) return (await tx.query(parts.text, parts.values)).rows;
          const sql = parts.reduce((text, part, i) => text + (i ? "$" + i : "") + part, "");
          return (await tx.query(sql, values)).rows;
        },
      })) },
    });
    const transition = status => apply("maker", {
      listingId: piece, reviewedAt: created.updatedAt, sourceStatus: "SOLD", status, flags: [], score: 1,
    });
    assert.equal(await canReopenCustomSale("maker", piece), true);
    await db.query(`INSERT INTO "CheckoutStockReservation" VALUES ('SESSION_CREATED','[]',$1)`,
      [JSON.stringify({ items: [{ listing: { id: piece } }] })]);
    assert.equal(await transition("ACTIVE"), false);
    assert.equal(await listingHasNoOpenCheckout(port, "maker", piece), false);
    await db.exec('DELETE FROM "CheckoutStockReservation"');
    await db.query('INSERT INTO "OrderItem" VALUES ($1)', [piece]);
    assert.equal(await canReopenCustomSale("maker", piece), false);
    assert.equal(await transition("ACTIVE"), false);
    assert.equal(await transition("PENDING_REVIEW"), false);
    assert.equal((await listingOwnerActionState("maker", piece)).status, "SOLD");
    await db.exec('DELETE FROM "OrderItem"');
    assert.equal(await transition("ACTIVE"), true);
    await db.exec(`UPDATE "Listing" SET status='PENDING_REVIEW'`);
  });
  await t.test("owner cards carry revisions from the same filtered page in one statement", async () => {
    await db.exec(sqlFunction(null, "grainline_listing_owner_catalog_page"));
    await db.exec(`
      ALTER TABLE "Listing" ADD COLUMN "favoriteCount" integer DEFAULT 0;
      INSERT INTO "Listing" (id, "sellerId", title, "priceCents", currency, status, "listingType", "isPrivate", "updatedAt")
      VALUES ('live', 'shop', 'Chair', 15000, 'usd', 'ACTIVE', 'MADE_TO_ORDER', false, '2026-12-01 13:25:00.123'),
             ('draft', 'shop', 'Table', 30000, 'usd', 'DRAFT', 'MADE_TO_ORDER', false, '2026-12-01 13:25:00.123');
    `);
    await db.exec(`UPDATE "Listing" SET description='Furniture', tags='{}' WHERE id IN ('draft','live')`);
    let calls = 0;
    const { listingOwnerCatalogPage } = loadWithStubs("src/lib/listingOwnerCatalogAccess.ts", {
      "@prisma/client": prisma, "@/lib/textLength": lengths,
      "@/lib/dbUserContext": { withDbUserContext: (_, run) => run({
        $queryRaw(...args) { calls++; return port.$queryRaw(...args); },
      }) },
    });
    const page = (offset, limit) => listingOwnerCatalogPage("maker", "shop", { sort: "price_asc" }, offset, limit);
    const revision = Date.parse("2026-12-01T13:25:00.123Z");
    const result = await page(0, 3);
    assert.equal(calls, 1);
    assert.deepEqual(result.listings.map(item => [item.id, item.revision]), [
      ["live", revision], [piece, (await listingOwnerActionState("maker", piece)).updatedAt.getTime()], ["draft", revision],
    ]);
    assert.equal("reservedForUserId" in result.listings[1], false);
    assert.deepEqual((await page(0, 0)).listings, []);
    await db.exec(`UPDATE "Listing" SET "updatedAt" = "updatedAt" + interval '1 millisecond' WHERE id='draft'`);
    assert.equal((await page(2, 1)).listings[0].revision, revision + 1);
    await db.exec("SET app.user_id = 'buyer'");
    await assert.rejects(page(0, 3), /cardinality/);
    await db.exec("SET app.user_id = 'maker'");
    await db.exec(sqlFunction(null, "grainline_listing_owner_transition"));
    for (const [operation, status] of [["MARK_SOLD", "SOLD"], ["HIDE", "HIDDEN"]]) {
      await db.exec(`UPDATE "Listing" SET status='ACTIVE', "updatedAt"='2026-12-01 13:25:00.124' WHERE id='live'`);
      const transition = stamp => db.transaction(tx => ownerAccess({
        async $queryRaw(parts, ...values) {
          const sql = parts.reduce((text, part, i) => text + (i ? "$" + i : "") + part, "");
          return (await tx.query(sql, values)).rows;
        },
      }).listingOwnerTransition("maker", { listingId: "live", operation, expectedUpdatedAt: new Date(stamp) }));
      assert.equal(await transition(revision), false);
      assert.equal((await listingOwnerActionState("maker", "live")).status, "ACTIVE");
      assert.equal(await transition(revision + 1), true);
      assert.equal((await listingOwnerActionState("maker", "live")).status, status);
    }
    await db.exec(`DELETE FROM "Listing" WHERE id IN ('live', 'draft')`);
  });
  await t.test("locked buyer and thread authorize photo-free edits, with review and stock preserved", async () => {
    await db.exec('ALTER TABLE "Listing" ADD COLUMN "priceVersion" int DEFAULT 1');
    await db.exec(sqlFunction(null, "grainline_listing_owner_content_update"));
    const edit = async (overrides = {}) => {
      const row = await listingOwnerActionState("maker", piece);
      return ownerAccess(port).updateListingOwnerContent(port, {
        ...input, listingId: piece, expectedUpdatedAt: row.updatedAt, expectedStatus: row.status,
        expectedListingType: row.listingType, incrementPriceVersion: false, allowEmptyPhotos: true,
        ...overrides,
      });
    };
    await db.exec(`UPDATE "Listing" SET status='DRAFT', "updatedAt"=timestamp '2099-01-01'`);
    const stamp = (await listingOwnerActionState("maker", piece)).updatedAt;
    await assert.rejects(edit(), /content-update input is invalid/);
    const draft = readFileSync("docs/rls-drafts/listing-owner-edit-parity.sql", "utf8");
    await db.exec(draft.slice(draft.indexOf("CREATE OR REPLACE FUNCTION"), draft.indexOf("COMMIT;")));
    for (const column of ["reservedForUserId", "customOrderConversationId"]) {
      await db.exec(`UPDATE "Listing" SET "${column}"=NULL`);
      await assert.rejects(edit(), /requires a photo/);
      await db.query(`UPDATE "Listing" SET "${column}"=$1`, [input[column]]);
    }
    const savedDraft = await edit();
    assert.equal(savedDraft.approvedStatus, "DRAFT");
    assert.equal(savedDraft.updatedAt.getTime(), stamp.getTime() + 1);
    assert.equal((await edit({ expectedUpdatedAt: stamp })).applied, false);
    await db.exec(`UPDATE "Listing" SET status='SOLD_OUT', "listingType"='IN_STOCK', "stockQuantity"=0,
      "updatedAt"=timestamp '2026-12-01'`);
    const approve = async result => {
      const { rows } = await db.query(`
        SELECT * FROM public.grainline_listing_owner_review_transition(
          $1, $2::timestamp, 'PENDING_REVIEW', $3, ARRAY[]::text[], 1::double precision)
      `, [piece, result.updatedAt, result.approvedStatus]);
      return rows[0].applied;
    };
    const privateEdit = await edit();
    assert.equal(privateEdit.approvedStatus, "SOLD_OUT");
    assert.equal((await listingOwnerActionState("maker", piece)).status, "PENDING_REVIEW");
    assert.equal(await approve(privateEdit), true);
    assert.equal((await listingOwnerActionState("maker", piece)).status, "SOLD_OUT");
    await db.exec(`UPDATE "Listing" SET status='SOLD_OUT', "isPrivate"=false, "listingType"='IN_STOCK', "stockQuantity"=0`);
    await assert.rejects(edit(), /requires a photo/);
    const result = await edit({ allowEmptyPhotos: false, photos: [
      { url: "https://example.test/desk.jpg", originalUrl: "https://example.test/desk.jpg", altText: "Desk" },
    ] });
    assert.equal(result.approvedStatus, "ACTIVE");
    assert.equal(result.requiresReview, true);
    assert.equal(await approve(privateEdit), false);
    assert.equal(await approve(result), true);
    assert.equal((await listingOwnerActionState("maker", piece)).status, "ACTIVE");
    await db.exec(`UPDATE "Listing" SET "isPrivate"=true, status='PENDING_REVIEW'`);
  });
  const savedRow = await listingOwnerActionState("maker", piece);
  assert.equal(savedRow.customOrderConversationId, "thread");
  assert.equal(savedRow.reservedForUserId, "buyer");
  assert.equal(savedRow.status, "PENDING_REVIEW");
  await db.exec("SET app.user_id = 'buyer'");
  assert.equal(await listingOwnerActionState("buyer", piece), null);
  await db.exec("SET app.user_id = 'maker'");
  const send = (actor = "maker") => sendActorCustomOrderReady(actor, piece, port);
  await assert.rejects(send(), { code: "42501" });
  await db.exec(`UPDATE "Listing" SET status='ACTIVE'`);
  const first = await send();
  assert.equal(first.created, true);
  assert.deepEqual(await send(), { ...first, created: false });
  await assert.rejects(send("buyer"), { code: "42501" });
  for (const [deny, restore] of [
    ['INSERT INTO "Block" VALUES (\'buyer\',\'maker\')', 'DELETE FROM "Block"'],
    ['INSERT INTO "Block" VALUES (\'maker\',\'buyer\')', 'DELETE FROM "Block"'],
    ['UPDATE "User" SET banned=true', 'UPDATE "User" SET banned=false'],
    ['UPDATE "SellerProfile" SET "vacationMode"=true', 'UPDATE "SellerProfile" SET "vacationMode"=false'],
    ['UPDATE "Listing" SET status=\'DRAFT\'', 'UPDATE "Listing" SET status=\'ACTIVE\''],
  ]) {
    await db.exec(deny);
    await assert.rejects(send(), { code: "42501" });
    await db.exec(restore);
  }
  await db.exec('UPDATE "Listing" SET "priceCents"=30000');
  await assert.rejects(send(), { code: "23514" });
  const rows = (await db.query('SELECT id, "recipientId", body FROM "Message"')).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, first.messageId);
  assert.equal(rows[0].recipientId, "buyer");
  assert.equal(JSON.parse(rows[0].body).priceCents, 25000);
});

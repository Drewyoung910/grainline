import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import * as crypto from "node:crypto";
import * as context from "../src/lib/dbUserContextState.ts";
import { PGlite } from "@electric-sql/pglite";
import { ListingStatus } from "@prisma/client";
import * as listingEditorInput from "../src/lib/listingEditorInput.ts";
import * as listingPackageInput from "../src/lib/listingPackageInput.ts";
import * as listingFulfillmentDays from "../src/lib/listingFulfillmentDays.ts";
import * as listingPrice from "../src/lib/listingPrice.ts";
import * as money from "../src/lib/money.ts";
import * as sanitize from "../src/lib/sanitize.ts";
import * as prismaError from "../src/lib/prismaRawSqlError.ts";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function find(node, prop) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) return node.map(child => find(child, prop)).find(Boolean);
  return node.props?.[prop] || find(node.props?.children, prop);
}

const saved = { savedListing: "piece" };
const source = { conversationId: "thread", buyerId: "buyer" };
const recovery = /redirect:\/dashboard\/listings\/custom\?savedListing=piece$/;
const thread = /redirect:\/messages\/thread$/;
function fields() {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    conversationId: "thread", reservedForUserId: "buyer", title: "Maple desk", description: "Desk",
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
      createListingOwner: async (_, input) => {
        state.created++;
        state.listing = { ...input, id: "piece", sellerId: "shop", updatedAt: new Date(1), currency: "usd" };
        return { ...state.listing };
      },
      listingOwnerActionState: async (actor, id) => actor === "maker" && id === "piece" ? state.listing : null,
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
  assert.deepEqual(f.sends, Array(2).fill(["maker", "piece", "ACTIVE"]));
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
    assert.deepEqual(f.reversals, [{ listingId: "piece", operation: "RETURN_TO_DRAFT", expectedUpdatedAt: new Date(2) }]);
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
    await assert.rejects(f.create(), stale ? recovery : /redirect:\/listing\/piece\?preview=1/);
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

function sqlFunction(migration, name) {
  const sql = readFileSync("prisma/migrations/" + migration + "/migration.sql", "utf8");
  const start = sql.indexOf("CREATE OR REPLACE FUNCTION public." + name + "(");
  const delimiter = "$" + name + "$;";
  const end = sql.indexOf(delimiter, start);
  assert.ok(start >= 0 && end > start);
  return sql.slice(start, end + delimiter.length);
}

test("the real ready-card writer rechecks eligibility before reusing a committed message", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TYPE "ListingStatus" AS ENUM ('ACTIVE', 'DRAFT');
    CREATE TABLE "User" (id text PRIMARY KEY, banned boolean DEFAULT false, "deletedAt" timestamp);
    CREATE TABLE "Block" ("blockerId" text, "blockedId" text);
    CREATE TABLE "SellerProfile" (id text, "userId" text, "chargesEnabled" boolean,
      "stripeAccountSupported" boolean, "vacationMode" boolean, "displayName" text);
    CREATE TABLE "SellerProfilePrivate" ("sellerProfileId" text, "stripeAccountId" text);
    CREATE TABLE "Listing" (id text, "sellerId" text, "reservedForUserId" text,
      "customOrderConversationId" text, "isPrivate" boolean, status "ListingStatus",
      title text, "priceCents" int, currency text);
    CREATE TABLE "Conversation" (id text, "userAId" text, "userBId" text);
    CREATE TABLE "Message" (id text PRIMARY KEY, "conversationId" text, "senderId" text,
      "recipientId" text, "contextListingId" text, body text, kind text, "isSystemMessage" boolean,
      "createdAt" timestamp);
    INSERT INTO "User" (id) VALUES ('maker'), ('buyer');
    INSERT INTO "SellerProfile" VALUES ('shop','maker',true,true,false,'Shop');
    INSERT INTO "SellerProfilePrivate" VALUES ('shop','fixture');
    INSERT INTO "Listing" VALUES ('piece','shop','buyer','thread',true,'ACTIVE','Desk',25000,'usd');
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
  const send = (actor = "maker") => sendActorCustomOrderReady(actor, "piece", port);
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

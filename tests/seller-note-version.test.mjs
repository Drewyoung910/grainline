import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { z } from "zod";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as sanitize from "../src/lib/sanitize.ts";
import * as body from "../src/lib/requestBody.ts";
import * as responses from "../src/lib/privateResponse.ts";
import { HTTP_STATUS } from "../src/lib/httpStatus.ts";
import { getPrismaRawSqlState } from "../src/lib/prismaRawSqlError.ts";

function fixture(initial = "Prior note") {
  const state = { notes: initial, reads: 0, writes: 0 };
  class KnownRequestError extends Error {}
  const prisma = {
    async $transaction(run, options) {
      assert.equal(options.isolationLevel, "RepeatableRead");
      const revision = state.writes;
      return run({ $queryRaw: async statement => {
        if (statement.query.includes("grainline_order_seller_notes_update(")) {
          await state.beforeLock?.();
          // Model the lock conflict only. No actual PostgreSQL connection.
          if (state.writes !== revision) throw {
            name: "PrismaClientKnownRequestError", clientVersion: "test", code: "P2010",
            meta: { driverAdapterError: { name: "DriverAdapterError",
              cause: { originalCode: "40001", kind: "TransactionWriteConflict" } } },
          };
        }
        return this.$queryRaw(statement);
      } });
    },
    async $queryRaw({ query, values }) {
      assert.deepEqual(values.slice(0, 2), ["maker", "order"]);
      if (query.includes("grainline_order_seller_detail_v5(")) {
        state.reads++;
        return state.hidden ? [] : [{ order_id: "order", seller_notes: state.notes, purged: !!state.purged }];
      }
      assert.match(query, /grainline_order_seller_notes_update\(/);
      if (state.collision) throw state.collision;
      if (state.denied) return [{ result: null }];
      state.writes++;
      state.notes = values[2];
      return [{ result: { orderId: "order", outcome: "changed", auditLogId: "audit", hasNotes: state.notes !== null } }];
    },
  };
  const authority = loadWithStubs("src/lib/orderFulfillmentAuthority.ts", {
    "node:crypto": { createHash },
    "./prismaRawSqlError.ts": { getPrismaRawSqlState },
    "@/lib/dbUserContextState": { normalizeDbUserContextUserId: (id) => id },
    "@/lib/db": { prisma },
    "@prisma/client": { Prisma: {
      sql: (strings, ...values) => ({ query: strings.join("?"), values }),
      PrismaClientKnownRequestError: KnownRequestError,
    } },
  });
  const { POST } = loadWithStubs("src/app/api/orders/[id]/fulfillment/route.ts", {
    "@clerk/nextjs/server": { auth: async () => ({ userId: "user" }) },
    "@/lib/ensureUser": { ensureUserByClerkId: async () => ({ id: "maker" }) },
    "@/lib/requestOriginGuard": { getExplicitCrossOriginPostRejection: () => null },
    "@/lib/ratelimit": { safeRateLimit: async () => ({ success: true }) },
    "@/lib/httpStatus": { HTTP_STATUS },
    "@/lib/appBaseUrl": { APP_BASE_URL: "https://example.test" },
    "next/server": { NextResponse: { redirect: (target, init) => Response.redirect(target, init.status) } },
    "@/lib/privateResponse": responses,
    "@/lib/requestBody": body,
    "@/lib/sanitize": sanitize,
    "@/lib/orderFulfillmentAuthority": authority,
    "@/lib/serverErrorLogger": { logServerError(error) { throw error; } },
    zod: { z },
  });
  const version = () => createHash("sha256").update(JSON.stringify(["order", state.notes])).digest("hex");
  const send = (payload, receipt = true) => POST(new Request("https://example.test/notes", {
    method: "POST", headers: { "Content-Type": "application/json", ...(receipt ? { "X-Grainline-Receipt": "1" } : {}) },
    body: JSON.stringify(payload),
  }), { params: Promise.resolve({ id: "order" }) });
  const edit = (noteEntry, notesVersion = version()) => send({ action: "edit_notes", noteEntry, notesVersion });
  const form = (fields) => {
    const data = new URLSearchParams(fields);
    return POST(new Request("https://example.test/notes", {
      method: "POST", headers: { "Content-Length": String(Buffer.byteLength(data.toString())) }, body: data,
    }), { params: Promise.resolve({ id: "order" }) });
  };
  return { state, version, edit, send, form, KnownRequestError };
}

test("two open copies cannot overwrite, clear or resurrect notes after another save", async () => {
  for (const [first, second] of [["New", "Old draft"], ["New", null], [null, "Old draft"]]) {
    const { state, version, edit } = fixture();
    const original = version();
    const response = await edit(first, original);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Cache-Control"), /private, no-store/);
    const expected = first === null ? null : "Prior note\n\nNew";
    assert.equal(state.notes, expected);
    assert.deepEqual(await response.json(), {
      ok: true, orderId: "order", action: "edit_notes", sellerNotes: expected, notesVersion: version(),
    });
    assert.notEqual(version(), original);
    const stale = await edit(second, original);
    assert.equal(stale.status, 409);
    assert.equal(state.notes, expected);
    assert.equal(state.writes, 1);
    assert.equal((await edit("Next draft")).status, 200);
  }
});

test("only explicit null clears and an older notes client receives a reload message", async () => {
  const { state, version, edit, send } = fixture();
  const legacy = await send({ action: "update_notes", sellerNotes: null });
  assert.equal(legacy.status, 409);
  assert.match((await legacy.json()).error, /reload/i);
  for (const invalid of ["", "   ", undefined, "<script>hidden</script>", 12]) {
    assert.equal((await edit(invalid)).status, 400);
  }
  for (const invalid of [{ trackingNumber: "12345" }, { sellerNotes: null }, { notesVersion: "" }]) {
    assert.equal((await send({ action: "edit_notes", notesVersion: version(), noteEntry: "new", ...invalid })).status, 400);
  }
  assert.equal(state.writes, 0);
  assert.equal(state.notes, "Prior note");
});

test("ambiguous form fields cannot erase a note or dispatch an order", async () => {
  const { state, version, form } = fixture();
  for (const field of [["action", "shipped"], ["notesVersion", version()], ["noteEntry", "other"]]) {
    const response = await form([["action", "edit_notes"], ["notesVersion", version()], ["noteEntry", "one"], field]);
    assert.equal(response.status, 400);
  }
  assert.equal(state.reads, 0);
  assert.equal(state.writes, 0);
});

test("sanitize only new text, normalize CRLF and enforce the 2,000 character combined boundary", async () => {
  const prior = "old ½ & note  ";
  const { state, edit } = fixture(prior);
  const text = "🪵".repeat(2000 - prior.length - 4);
  assert.equal((await edit(text + "\r\n🪵🪵")).status, 400);
  assert.equal((await edit(text + "\r\n<b>🪵</b>")).status, 200);
  assert.equal(state.notes, prior + "\n\n" + text + "\n🪵");
  assert.equal(Array.from(state.notes).length, 2000);
  assert.equal((await edit("x")).status, 400);
  assert.equal(state.writes, 1);
  const empty = fixture(null);
  assert.equal((await empty.edit("a".repeat(1999) + "½")).status, 400);
  assert.equal((await empty.edit("🪵".repeat(2000))).status, 200);
});

test("the snapshot and writer both retain their refusal paths", async () => {
  for (const flag of ["hidden", "purged", "denied", "collision"]) {
    const { state, edit } = fixture();
    state[flag] = flag === "collision"
      ? { name: "PrismaClientKnownRequestError", clientVersion: "test", code: "P2010", meta: { code: "40001" } }
      : true;
    assert.equal((await edit("New note")).status, flag === "hidden" || flag === "denied" ? 403 : 409);
    assert.equal(state.writes, 0);
    assert.equal(state.notes, "Prior note");
  }
});

test("a competing edit is rejected at the next version read before a second write attempt", async () => {
  for (const [first, second] of [["First", "Later"], ["First", null], [null, "Later"]]) {
    const { state, edit, version } = fixture();
    const original = version();
    state.beforeLock = async () => {
      state.beforeLock = null;
      assert.equal((await edit(first, original)).status, 200);
    };
    const stale = await edit(second, original);
    assert.equal(stale.status, 409);
    assert.match((await stale.json()).error, /notes changed/i);
    assert.equal(state.notes, first === null ? null : "Prior note\n\nFirst");
    assert.equal(state.writes, 1);
    // Both editors read the old version. The losing editor sees the winner
    // on a fresh snapshot and must stop before attempting another write.
    assert.equal(state.reads, 3);
  }
});

test("a transaction conflict stops without retry or replay of a clear", async () => {
  const { state, edit, KnownRequestError } = fixture();
  state.collision = Object.assign(new KnownRequestError("synthetic"), { code: "P2034" });
  assert.equal((await edit(null)).status, 409);
  assert.equal(state.notes, "Prior note");
  assert.equal(state.writes, 0);
  assert.equal(state.reads, 1);
});

test("the staged versioned marker redirects only on success and does not repeat or silently replace notes", async () => {
  const { send, version, state } = fixture(null);
  const marker = "abcd".repeat(8);
  const request = { action: "edit_notes", noteEntry: "<script>unsafe</script> " + marker, notesVersion: version() };
  const saved = await send(request, false);
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get("location"), "https://example.test/dashboard/sales/order");
  assert.equal(await saved.text(), "");
  assert.equal(state.notes, marker);
  for (const stale of [request, { action: "update_notes", sellerNotes: "overwrite" }]) {
    const refusal = await send(stale, false);
    assert.equal(refusal.status, 409);
    assert.equal(refusal.headers.get("location"), null);
  }
  assert.equal(state.writes, 1);
  assert.equal(state.notes, marker);
});

test("unrelated serialization abort rechecks the original version once and appends only once", async () => {
  const { state, edit } = fixture();
  state.beforeLock = async () => {
    state.beforeLock = null;
    throw { name: "PrismaClientKnownRequestError", clientVersion: "test", code: "P2010", meta: { code: "40001" } };
  };
  assert.equal((await edit("Wrap carefully")).status, 200);
  assert.equal(state.notes, "Prior note\n\nWrap carefully");
  assert.equal(state.writes, 1);
  assert.equal(state.reads, 2);
});

test("a second serialization abort allows manual retry without claiming the notes changed", async () => {
  const { state, edit, version } = fixture();
  const original = version();
  state.collision = { name: "PrismaClientKnownRequestError", clientVersion: "test", code: "P2010", meta: { code: "40001" } };
  const busy = await edit(null, original);
  assert.equal(busy.status, 409);
  assert.equal((await busy.json()).code, "NOTES_BUSY");
  assert.equal(state.reads, 2);
  assert.equal(state.writes, 0);
  state.collision = null;
  assert.equal((await edit("Other note")).status, 200);
  assert.equal((await edit(null, original)).status, 409);
  assert.equal(state.notes, "Prior note\n\nOther note");
  assert.equal(state.writes, 1);
});

test("a retry after serialization checks access and purge status again", async () => {
  for (const flag of ["hidden", "purged"]) {
    const { state, edit } = fixture();
    state.beforeLock = async () => {
      state.beforeLock = null;
      state[flag] = true;
      throw { name: "PrismaClientKnownRequestError", clientVersion: "test", code: "P2010", meta: { code: "40001" } };
    };
    const result = await edit("wrap");
    assert.equal(result.status, flag === "hidden" ? 403 : 409);
    assert.notEqual((await result.json()).code, "NOTES_BUSY");
    assert.equal(state.reads, 2);
    assert.equal(state.writes, 0);
  }
});

test("an ambiguous write failure never replays even if its text mentions a transaction abort", async () => {
  const { state, edit } = fixture();
  state.collision = new Error("write timed out after 40001");
  await assert.rejects(edit("wrap"), /write timed out/);
  assert.equal(state.reads, 1);
  assert.equal(state.writes, 0);
});

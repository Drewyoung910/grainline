import * as staffForm from "../src/lib/staffFormText.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as length from "../src/lib/textLength.ts";

const path = "src/app/admin/actions.ts";

function fixture({ packageFulfillment = true, noteStatus = "updated", labelStatus = "updated" } = {}) {
  const state = {
    clientRequests: 0,
    committed: [],
    events: [],
    logged: [],
    revalidated: [],
  };
  let staged = [];
  const tx = { name: "label-void-transaction" };
  const client = {
    async $transaction(callback) {
      state.events.push("tx:start");
      staged = [];
      try {
        const result = await callback(tx);
        state.committed.push(...staged);
        state.events.push("tx:commit");
        return result;
      } catch (error) {
        staged = [];
        state.events.push("tx:rollback");
        throw error;
      }
    },
  };
  const unused = () => {
    throw new Error("Unexpected dependency call");
  };
  const dependencies = {
    "@/lib/staffFormText": staffForm,
    "@/lib/textLength": length,
    "@/lib/shipping-token": { PACKAGE_FULFILLMENT: packageFulfillment },
    "@clerk/nextjs/server": {
      auth: async () => ({ userId: "clerk-admin", sessionId: "session" }),
    },
    "next/cache": {
      revalidatePath: (value) => state.revalidated.push(value),
    },
    "next/headers": {
      cookies: async () => ({ get: () => ({ value: "valid-pin" }) }),
    },
    "@/lib/db": { prisma: {} },
    "@/lib/userIdentityAccess": {
      userClerkGate: async () => ({
        id: "staff-admin",
        role: "ADMIN",
        banned: false,
        deletedAt: null,
      }),
    },
    "@/lib/adminPin": {
      ADMIN_PIN_COOKIE_NAME: "admin-pin",
      verifyAdminPinCookieValue: async () => true,
    },
    "@/lib/ratelimit": {
      adminActionRatelimit: {},
      safeRateLimit: async () => ({ success: true }),
    },
    "@/lib/serverErrorLogger": {
      logServerError: (error) => state.logged.push(error),
    },
    "@/lib/adminPinApi": { adminPinExpiredActionState: () => null },
    "@/lib/orderStaffReadDb": {
      getOrderStaffReadClient: () => {
        state.clientRequests++;
        return client;
      },
    },
    "@/lib/orderStaffMutationAuthority": {
      markStaffOrderReviewed: unused,
      appendStaffOrderNote: async (_actorId, _orderId, _note, receivedTx) => {
        assert.equal(receivedTx, tx);
        state.events.push("note");
        if (noteStatus === "updated") staged.push("note");
        return noteStatus;
      },
      recordStaffPackageVoided: async (actor, order, id, evidence, receivedTx) => {
        assert.equal(receivedTx, tx);
        assert.equal(actor, "staff-admin");
        assert.equal(order, "order-p");
        assert.equal(id, "12345678-1234-1234-1234-123456789012");
        assert.equal(evidence, "Verified by carrier");
        staged.push("package");
        return labelStatus;
      },
      recordStaffOrderLabelVoided: async (_actorId, _orderId, receivedTx) => {
        assert.equal(receivedTx, tx);
        state.events.push("label");
        if (labelStatus === "updated") staged.push("label");
        return labelStatus;
      },
    },
  };

  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const loaded = { exports: {} };
  vm.runInNewContext(
    javascript,
    {
      exports: loaded.exports,
      module: loaded,
      FormData,
      Error,
      Intl,
      String,
      console,
      require: (name) => dependencies[name] ?? unused,
    },
    { filename: path },
  );

  return { action: loaded.exports.recordLabelVoided, appendNote: loaded.exports.appendNote, state };
}

function evidenceForm(value) {
  const form = new FormData();
  form.set("evidence", value);
  return form;
}

test("label void refuses invalid evidence before opening a transaction", async () => {
  const { action, state } = fixture();
  const result = await action("order-1", undefined, evidenceForm("short"));

  assert.equal(result.ok, false);
  assert.match(result.error, /at least 10 characters/);
  assert.equal(state.clientRequests, 0);
  assert.deepEqual(state.events, []);
  assert.deepEqual(state.committed, []);
});

test("label void records evidence before the transition and commits them together", async () => {
  const { action, state } = fixture();
  const result = await action(
    "order-2",
    undefined,
    evidenceForm("Carrier confirmation 12345 was verified."),
  );

  assert.equal(result.ok, true);
  assert.deepEqual(state.events, ["tx:start", "note", "label", "tx:commit"]);
  assert.deepEqual(state.committed, ["note", "label"]);
  assert.deepEqual(state.revalidated, [
    "/admin/orders/order-2",
    "/admin/flagged",
    "/admin/orders",
  ]);
});

test("a refused label transition rolls back its evidence note", async () => {
  const { action, state } = fixture({ labelStatus: "not_purchased" });
  const result = await action(
    "order-3",
    undefined,
    evidenceForm("Carrier confirmation 67890 was verified."),
  );

  assert.equal(result.ok, false);
  assert.match(result.error, /does not have a purchased Grainline label/);
  assert.deepEqual(state.events, ["tx:start", "note", "label", "tx:rollback"]);
  assert.deepEqual(state.committed, []);
  assert.deepEqual(state.revalidated, []);
  assert.deepEqual(state.logged, []);
});

test("package confirmation never falls through to the whole-order transition", async () => {
  const form = evidenceForm("Verified by carrier");
  const { action, state } = fixture();
  form.set("packageId", "");
  assert.equal((await action("order-p", undefined, form)).ok, false);
  form.set("packageId", "12345678-1234-1234-1234-123456789012");
  form.append("packageId", form.get("packageId"));
  assert.equal((await action("order-p", undefined, form)).ok, false);
  assert.equal(state.clientRequests, 0);
  form.set("packageId", form.get("packageId"));
  assert.equal((await action("order-p", undefined, form)).ok, true);
  assert.deepEqual(state.committed, ["package"]);
  const stale = fixture({ labelStatus: "not_purchased" });
  assert.equal((await stale.action("order-p", undefined, form)).ok, false);
  assert.deepEqual(stale.state.committed, []);
});

for (const [kind, value] of [
  ["file", new File(["Carrier confirmed"], "note.txt")],
  ["NUL", "Carrier confirmed\0later"],
  ["short Unicode", "📦".repeat(5)],
  ["duplicate", "Carrier confirmed"],
]) {
  test(`staff evidence rejects ${kind} before either label write`, async () => {
    const { action, state } = fixture();
    const form = evidenceForm(value);
    if (kind === "duplicate") form.append("evidence", "Another confirmation");
    for (const order of ["order-2", "order-p"]) {
      if (order === "order-p") form.set("packageId", "12345678-1234-1234-1234-123456789012");
      const result = await action(order, undefined, form);
      assert.equal(result.ok, false);
      assert.match(result.error, /evidence/i);
      assert.equal(state.clientRequests, 0);
      assert.deepEqual(state.committed, []);
    }
  });
}

test("legacy fulfillment cannot submit a package from a stale staff page", async () => {
  const { action, state } = fixture({ packageFulfillment: false });
  const form = evidenceForm("Verified by carrier");
  form.set("packageId", "12345678-1234-1234-1234-123456789012");
  assert.equal((await action("order-p", undefined, form)).ok, false);
  assert.equal(state.clientRequests, 0);
  form.delete("packageId");
  form.set("evidence", "📦".repeat(10));
  assert.equal((await action("order-2", undefined, form)).ok, true);
  assert.deepEqual(state.committed, ["note", "label"]);
});

test("internal order notes also reject files, ambiguous fields and unpersistable text", async () => {
  const { appendNote, state } = fixture();
  const form = new FormData();
  form.set("note", new File(["not a note"], "note.txt"));
  assert.equal((await appendNote("order", undefined, form)).ok, false);
  form.set("note", "test\0note");
  assert.equal((await appendNote("order", undefined, form)).ok, false);
  form.set("note", "first");
  form.append("note", "second");
  assert.equal((await appendNote("order", undefined, form)).ok, false);
  assert.equal(state.clientRequests, 0);
});

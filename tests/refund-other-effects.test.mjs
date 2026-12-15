import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inspectOrderRefundProviderEffect, isOrderRefundProviderReconciliationRequiredError,
} from "../src/lib/orderRefundProviderReconciliation.ts";
import {
  inspectCaseRefundProviderEffect, isCaseRefundProviderReconciliationRequiredError,
} from "../src/lib/caseRefundProviderReconciliation.ts";

const clock = 1_777_046_000;
const other = {
  object: "refund", id: "re_external", created: clock + 1,
  payment_intent: "pi_piece", charge: "ch_piece", currency: "usd", amount: 200,
  status: "succeeded", metadata: {}, balance_transaction: null, transfer_reversal: null, source_transfer_reversal: null,
};

for (const source of ["SELLER", "BLOCKED_CHECKOUT", "CASE"]) {
  const isCase = source === "CASE";
  const prefix = isCase ? "case-resolve" : source === "SELLER" ? "seller-refund" : "blocked-checkout-refund";
  const resolution = isCase ? "REFUND_PARTIAL" : "FULL";
  const amount = isCase ? 500 : 1200;
  const claimId = (isCase ? "case_resolution" : "order_refund") + "_claim_8b0d3dbf-58cc-4c38-9c7b-fbc1d35df79d";
  const claim = {
    claimId, claimGeneration: 1n, source, resolution, orderId: "order", caseId: "case",
    paymentIntentId: other.payment_intent, refundAmountCents: amount, currency: "usd",
    itemsSubtotalCents: 1200, shippingAmountCents: 0, giftWrappingPriceCents: 0,
    taxAmountCents: 0, canReverseTransfer: true, idempotencyScope: `${prefix}:${claimId}:${resolution}:${amount}`,
  };
  const exact = { ...other, id: "re_matched", amount, metadata: {
    grainline_refund_claim_id: claimId, grainline_refund_claim_generation: "1",
    grainline_refund_claim_source: source, grainline_refund_idempotency_scope: claim.idempotencyScope,
    grainline_refund_component: isCase ? "seller" : "full",
  } };
  const inspect = isCase ? inspectCaseRefundProviderEffect : inspectOrderRefundProviderEffect;
  const required = isCase ? isCaseRefundProviderReconciliationRequiredError : isOrderRefundProviderReconciliationRequiredError;
  const scan = (rows, age) => inspect(claim, {
    now: new Date((clock + age) * 1000), providerAuthorizedAtSeconds: clock,
    client: {
      list: async ({ starting_after }) => {
        const index = starting_after ? rows.findIndex(r => r.id === starting_after) + 1 : 0;
        return { data: [rows[index]], has_more: index + 1 < rows.length };
      },
      retrieve: async id => rows.find(r => r.id === id),
    },
  });

  describe(source + " recovery on a payment with another refund", () => {
    it("never acts on a missing or unconfirmed inspection ticket", async () => {
      let scans = 0;
      const check = (query, rows = []) => inspect(claim, {
        providerAuthorizedAtSeconds: clock,
        client: {
          list: async () => { scans++; return { data: rows, has_more: false }; },
          retrieve: async () => rows[0],
        },
        conflictClient: { $queryRaw: query },
      });
      await assert.rejects(check(async () => { throw new Error("offline"); }), /offline/);
      await assert.rejects(check(async () => [{ ticket: "busy" }]), err => !required(err) && /in progress/.test(err.message));
      assert.equal(scans, 0);
      const writes = [];
      const holdKey = "e94c60ad-1a9d-4bed-bc18-c416b60f309d";
      const resume = ticket => async (sql, ...args) => {
        if (sql.join("").includes("grainline_refund_inspection_begin")) return [{ ticket: ticket + ":" + holdKey }];
        assert.match(sql.join(""), /grainline_refund_inspection_finish/);
        writes.push(args);
        return [{ finished: true }];
      };
      const digest = createHash("sha256").update(claimId + ":" + exact.id).digest("hex");
      const found = "found:" + digest;
      const checking = "recheck:" + digest;
      // The old shape has no authority to preserve a late conflict. Refuse
      // it before the network read, including a matching historical digest.
      for (const ticket of ["held", found, found + ":" + holdKey, checking + ":bad", "held:" + holdKey + ":extra"]) {
        await assert.rejects(check(async () => [{ ticket }], [exact]), /Invalid refund inspection/);
      }
      assert.equal(scans, 0);
      for (const ticket of ["held", checking]) {
        await assert.rejects(check(resume(ticket)), required);
        await assert.rejects(check(resume(ticket), [{ ...exact, status: "failed" }]), required);
      }
      await assert.rejects(check(resume(checking), [{ ...exact, id: "re_other" }]), /differs/);
      assert.deepEqual(writes.splice(0), Array(3).fill([claimId, claim.idempotencyScope, holdKey, true, null]));
      assert.equal((await check(resume(checking), [exact])).disposition, "USABLE_REFUND");
      assert.deepEqual(writes.splice(0), [[claimId, claim.idempotencyScope, holdKey, false, exact.id]]);
      // A previous unresolved read may still locate a receipt, but cannot clear its hold.
      assert.equal((await check(resume("locked:" + digest), [exact])).disposition, "USABLE_REFUND");
      assert.deepEqual(writes, []);
      assert.equal(scans, 7);
    });

    it("keeps an interrupted recheck held and never returns an unconfirmed matching ID", async () => {
      const digest = createHash("sha256").update(claimId + ":" + exact.id).digest("hex");
      const key = "e94c60ad-1a9d-4bed-bc18-c416b60f309d";
      const writes = [];
      const inspectAgain = (list, finish) => inspect(claim, {
        providerAuthorizedAtSeconds: clock,
        client: { list, retrieve: async () => exact },
        conflictClient: { async $queryRaw(sql, ...args) {
          if (sql.join("").includes("grainline_refund_inspection_begin")) {
            return [{ ticket: "recheck:" + digest + ":" + key }];
          }
          writes.push(args);
          return finish();
        } },
      });
      const offline = async () => { throw new Error("connection lost"); };
      await assert.rejects(inspectAgain(offline, offline), /connection lost/);
      assert.deepEqual(writes, []);
      for (const finish of [offline, () => [{ finished: false }]]) {
        await assert.rejects(inspectAgain(async () => ({ data: [exact], has_more: false }), finish),
          error => required(error) && /Unable to confirm/.test(error.message));
        assert.deepEqual(writes.splice(0), [[claimId, claim.idempotencyScope, key, false, exact.id]]);
      }
    });

    it("persists an interrupted or contradictory terminal claim across empty rescans", async () => {
      const failed = { ...exact, status: "failed" };
      const canceled = { ...exact, status: "canceled" };
      const writes = [];
      const simulate = (listed, retrieve) => inspect(claim, {
        providerAuthorizedAtSeconds: clock,
        client: { list: async () => ({ data: listed, has_more: false }), retrieve },
        conflictClient: { $queryRaw: async (sql, ...values) => {
          if (sql.join("").includes("grainline_refund_inspection_begin"))
            return [{ ticket: "cf6c7ba9-7913-4448-829a-2c06ce485943" }];
          writes.push(values.slice(3));
          return [{ finished: true }];
        } },
      });
      for (const [rows, retrieve] of [
        [[failed], async () => canceled],
        [[canceled], async () => { throw new Error("interrupted"); }],
        [[{ ...failed, balance_transaction: "txn_one" }]],
        [[{ ...failed, amount: 2 }]],
        [[{ ...other, amount, status: "failed" }]],
        [[{ ...other, status: "failed", payment_intent: "pi_other" }, canceled]],
      ]) {
        await assert.rejects(simulate(rows, retrieve), required);
        assert.deepEqual(writes.splice(0), [[true, null]]);
      }
      assert.equal((await simulate([failed], async () => failed)).disposition, "TERMINAL_NO_EFFECT");
      assert.deepEqual(writes, [[false, null]]);
    });

    it("retains the whole page when an earlier row stops inspection before a successful refund", async () => {
      const terminal = { ...other, status: "failed", amount };
      for (const rows of [
        [terminal, exact],
        [exact, terminal],
        [{ ...terminal, amount: 1, payment_intent: "pi_wrong" }, other],
        [{ ...terminal, metadata: exact.metadata, amount: 1 }, { ...other, id: "re_partial" }],
      ]) {
        const writes = [];
        await assert.rejects(inspect(claim, {
          providerAuthorizedAtSeconds: clock,
          client: { list: async () => ({ data: rows, has_more: false }) },
          conflictClient: { $queryRaw: async (sql, ...values) => {
            if (sql.join("").includes("grainline_refund_inspection_begin"))
              return [{ ticket: "cf6c7ba9-7913-4448-829a-2c06ce485943" }];
            writes.push(values.slice(3));
            return [{ finished: true }];
          } },
        }), required);
        assert.deepEqual(writes, [[true, null]], "the next empty scan must not authorize a retry");
      }
    });

    it("keeps a conflict after contradictory evidence or interrupted retrieval", async () => {
      const writes = [];
      const ticket = "cf6c7ba9-7913-4448-829a-2c06ce485943";
      const withTicket = finish => ({ $queryRaw: async (sql, ...values) => {
        assert.deepEqual(values.slice(0, 2), [claimId, claim.idempotencyScope]);
        if (sql.join("").includes("grainline_refund_inspection_begin")) return [{ ticket }];
        assert.match(sql.join(""), /grainline_refund_inspection_finish/);
        assert.equal(values[2], ticket);
        return finish(values[3], values[4]);
      } });
      const conflictClient = withTicket(async (conflict, discovery) => {
        writes.push([conflict, discovery]);
        return [{ finished: true }];
      });
      const check = (client, db = conflictClient) => inspect(claim, {
        providerAuthorizedAtSeconds: clock, client, conflictClient: db,
      });
      const offline = async () => { throw new Error("offline"); };
      await assert.rejects(check({ list: offline }), /offline/);
      await assert.rejects(check({ list: async ({ starting_after }) => starting_after
        ? offline() : { data: [{ ...other, status: "failed", created: clock - 3600 }], has_more: true } }), /offline/);
      assert.equal((await check({ list: async () => ({ data: [], has_more: false }) })).disposition, "ABSENT");
      assert.deepEqual(writes.splice(0), Array(3).fill([false, null]));
      const list = async () => ({ data: [exact], has_more: false });
      await assert.rejects(check({ list, retrieve: offline }), required);
      await assert.rejects(check({ list, retrieve: async () => ({ ...exact, status: "failed" }) }), required);
      await assert.rejects(check({ list: async () => ({ data: [other], has_more: false }) }), required);
      await assert.rejects(check({
        list: async () => ({ data: [{ ...exact, status: "failed" }], has_more: false }),
        retrieve: async () => exact,
      }), required);
      assert.deepEqual(writes.splice(0), Array(4).fill([true, null]));
      assert.equal((await check({ list, retrieve: async () => exact })).disposition, "USABLE_REFUND");
      assert.deepEqual(writes, [[false, exact.id]]);
      for (const ticketRows of [[], [{ ticket: null }], [{ ticket: "old" }], [{ ticket }, { ticket }]]) {
        let read = false;
        await assert.rejects(check({ list: async () => { read = true; } }, { $queryRaw: async () => ticketRows }), required);
        assert.equal(read, false);
      }
      let attempts = 0;
      await assert.rejects(check({ list, retrieve: offline }, withTicket(async conflict => {
        assert.equal(conflict, true);
        if (++attempts === 1) throw new Error("commit reply lost");
        return [{ finished: true }];
      })), error => required(error) && /not be fully verified/.test(error.message));
      assert.equal(attempts, 2);
      const messages = [];
      const original = console.error;
      try {
        console.error = (...args) => messages.push(args);
        for (const result of [[], [{ finished: false }], [{ finished: "true" }], [{ finished: true }, { finished: true }], null]) {
          let calls = 0;
          await assert.rejects(check({ list, retrieve: offline }, withTicket(async () => {
            calls++;
            if (!result) throw new Error("database failure for " + claimId);
            return result;
          })), error => required(error) && /Unable to confirm/.test(error.message));
          assert.equal(calls, result ? 1 : 2);
        }
      } finally {
        console.error = original;
      }
      assert.deepEqual(messages, Array(5).fill(["[refund_inspection_hold_unconfirmed] Manual verification required"]));
    });

    for (const [name, rows] of [
      ["two partial refunds across pages", [other, { ...other, id: "re_rest", amount: amount - other.amount }]],
      ["pending partial", [{ ...other, status: "pending" }]],
      ["missing status", [{ ...other, status: null }]],
      ["partial requiring action", [{ ...other, status: "requires_action" }]],
      ["failed partial with destination reversal", [{ ...other, status: "failed", source_transfer_reversal: "trr_one" }]],
      ["failure under dispute", [{ ...other, status: "failed", failure_reason: "charge_for_pending_refund_disputed" }]],
      ["prior successful partial", [{ ...other, created: clock - 3600 }]],
      ["unknown status", [{ ...other, status: "unknown" }]],
      ["payment reversal on a failed partial", [{ ...other, status: "failed", transfer_reversal: "trr_one" }]],
      ["balance adjustment on a canceled partial", [{ ...other, status: "canceled", failure_balance_transaction: "txn_one" }]],
      ["external partial beside a terminal match", [{ ...exact, status: "failed" }, other]],
      ["external partial beside a successful match", [exact, other]],
    ]) {
      for (const elapsed of [60, 26 * 3600]) {
        it("requires review for " + name + " at " + elapsed + " seconds", async () => {
          await assert.rejects(scan(rows, elapsed), required);
        });
      }
    }
    for (const status of ["failed", "canceled"]) {
      for (const [name, patch] of [
        ["balance entry", { balance_transaction: "txn_original" }],
        ["expanded balance entry", { balance_transaction: { id: "txn_original", object: "balance_transaction" } }],
        ["no balance field", { balance_transaction: undefined }],
        ["missing reversal field", { transfer_reversal: undefined }],
        ["missing destination reversal field", { source_transfer_reversal: undefined }],
      ]) {
        it("does not infer absence or release from a " + status + " refund with " + name, async () => {
          const prior = { ...other, status, ...patch };
          const matched = { ...exact, status, ...patch };
          await assert.rejects(scan([prior], 60), required);
          await assert.rejects(scan([matched], 26 * 3600), required);
        });
      }

      it("checks both reads of a " + status + " claim for balance changes", async () => {
        const clean = { ...exact, status };
        const debit = { ...clean, balance_transaction: "txn_debit" };
        for (const [listed, retrieved] of [[clean, debit], [debit, clean]]) {
          await assert.rejects(inspect(claim, {
            providerAuthorizedAtSeconds: clock,
            client: { list: async () => ({ data: [listed], has_more: false }), retrieve: async () => retrieved },
          }), required);
        }
        assert.equal((await scan([clean], 26 * 3600)).disposition, "TERMINAL_NO_EFFECT");
        const posted = { ...exact, balance_transaction: "txn_posted" };
        assert.equal((await scan([posted], 60)).disposition, "USABLE_REFUND");
      });

      it("keeps a clean " + status + " attempt separate from a later exact refund", async () => {
        const prior = { ...other, created: clock - 3600, status };
        assert.equal((await scan([prior], 60)).disposition, "ABSENT");
        assert.equal((await scan([exact, prior], 60)).providerResult.primaryRefundId, exact.id);
        await assert.rejects(scan([{ ...other, amount, status }], 60), required);
      });
    }
  });
}

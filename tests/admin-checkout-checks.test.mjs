import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as policy from "../src/lib/checkoutStockReservationRepairState.ts";
import { PGlite } from "@electric-sql/pglite";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const db = new PGlite();
after(() => db.close());
await db.exec(`
  CREATE TABLE "CronRun" (id text PRIMARY KEY, "jobName" text, bucket text, status text,
    result jsonb, "startedAt" timestamp, "completedAt" timestamp);
`);
let projected;
const scheduled = loadWithStubs("src/lib/adminScheduledRuns.ts", {
  "@/lib/db": { prisma: { async $queryRaw(strings, ...values) {
    const query = strings.reduce((sql, part, i) => sql + "$" + i + part);
    projected = (await db.query(query, values)).rows;
    return projected;
  } } },
});
const { readCheckoutChecks } = loadWithStubs("src/lib/adminCheckoutChecks.ts", { "@/lib/adminScheduledRuns": scheduled });
const slot = 900_000;
const end = Date.UTC(2027, 0, 1, 0, 15);
const start = end - 96 * slot;
const job = "checkout-stock-reservations";
const quiet = { scanned: 0, paidWithoutOrder: 0, manualReview: 0, failed: 0, completedUnpaid: 0 };
async function add(i, result, state = "COMPLETED", name = job, elapsed = 500) {
  const at = new Date(start + i * slot);
  const bucket = at.toISOString().slice(0, 16);
  await db.query('INSERT INTO "CronRun" VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [name + ":" + bucket, name, bucket, state, JSON.stringify(result), at.toISOString(),
      elapsed === null ? null : new Date(at.getTime() + elapsed).toISOString()]);
}

test("actual scheduled job keys and results count each check once across retries and the UTC year boundary", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: end - 1 });
  const warning = { ...quiet, scanned: 50, paidWithoutOrder: 4, manualReview: 4, completedUnpaid: 2, failed: 1 };
  // Exercise the actual repair counters and the route that saves them.
  // One more paid reservation already has an order at finalization.
  const restore = loadWithStubs("src/lib/checkoutStockRestore.ts", {
    "@/lib/checkoutStockReservationRepairState": policy,
    "@/lib/checkoutStockReservationAuthority": {
      claimStaleCheckoutStockReservations: async take => {
        assert.equal(take, 50);
        return ["paid", "settled", "unpaid", "error"].map(reservationId => ({
          reservationId, stripeSessionId: "cs_test_" + reservationId, repairGeneration: 2n,
        }));
      },
      finalizeCheckoutStockReservationRepair: async ({ reservationId }) =>
        ({ result: reservationId === "settled" ? "completed" : "deferred" }),
    },
    "@/lib/stripe": { stripe: { checkout: { sessions: { retrieve: async id => {
      const reservationId = id.slice("cs_test_".length);
      if (reservationId === "error") throw new Error("private-session");
      return { id, mode: "payment", livemode: false, metadata: { checkoutReservationId: reservationId },
        payment_status: reservationId === "unpaid" ? "unpaid" : "paid", status: "complete" };
    } } } } },
  });
  const route = loadWithStubs("src/app/api/cron/checkout-stock-reservations/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (name, schedule, run) => {
      assert.equal(name, job);
      assert.equal(schedule.value, "*/15 * * * *");
      return run();
    } },
    "@/lib/cronRun": {
      beginCronRun: (name, key) => ({ acquired: true, name, key }),
      completeCronRun: ({ name, key }, result) => {
        assert.equal(name, job);
        assert.equal(key, "2027-01-01T00:00");
        return add(95, result);
      },
      failCronRun: (_, error) => { throw error; },
    },
    "@/lib/checkoutStockRestore": {
      ...restore,
      pruneTerminalCheckoutStockReservations: async () => ({ privateId: 456789 }),
    },
  });
  const res = await route.GET({});
  assert.equal(res.status, 200);
  const summary = await res.json();
  assert.equal(summary.paidWithoutOrder, 1);
  assert.equal(summary.completedUnpaid, 1);
  assert.equal(summary.failed, 1);
  await add(0, { ...warning, failed: 0 });
  await add(1, { scanned: 1, skipped: 1, errors: ["private-session"] });
  await add(2, warning, "FAILED");
  await add(3, warning, "RUNNING", job, null);
  await add(4, quiet);
  await add(5, warning, "COMPLETED", "other-job");
  await add(96, warning);
  t.mock.timers.tick(60000);
  assert.equal((await readCheckoutChecks()).paid, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(await readCheckoutChecks(), { start, end, completed: 3, failed: 1, unfinished: 1, missing: 90,
    unusable: 1, busy: 2, limited: 1, paid: 2, unpaid: 2, errors: 1, latestPaid: end - slot });
  assert.doesNotMatch(JSON.stringify(projected), /private|456789|errors|checkout-stock|terminalPrune/);
  assert.ok(projected.filter(row => row.state !== "COMPLETED").every(row => row.counts === null));
});

test("unavailable, malformed, empty and idle windows stay distinct", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: end + 60000 });
  await db.exec('TRUNCATE "CronRun"');
  assert.equal((await readCheckoutChecks()).missing, 96);
  const bad = [{ scanned: "1" }, { scanned: 51 }, { scanned: 0.5 }, { manualReview: 1 }, { failed: -1 },
    { failed: 1 }, { scanned: 1, paidWithoutOrder: 1, manualReview: 1, completedUnpaid: 1 }];
  for (const [i, row] of bad.entries()) await add(i, { ...quiet, ...row });
  await add(8, quiet, "COMPLETED", job, -1);
  await add(9, quiet, "COMPLETED", job, 100 * slot);
  await add(10, quiet);
  const report = await readCheckoutChecks();
  assert.equal(report.completed, 1);
  assert.equal(report.unusable, bad.length + 2);
  assert.equal(report.latestPaid, null);
  assert.equal(report.busy, 0);
  await db.exec('DROP TABLE "CronRun"');
  assert.equal(await readCheckoutChecks(), null);
});

import assert from "node:assert/strict";
import { seedRefundFixture } from "./order-refund-immutable-event.mjs";

const RUNTIME = "grainline_app_runtime";

/** #248. Every write runs as the site's own restricted database user. */
export async function proveOrderMakerFee({ database, connect, seller }) {
  const as = async (sql, params = [], db = database) => {
    await db.query(`SET SESSION AUTHORIZATION ${RUNTIME}`);
    try { return (await db.query(sql, params)).rows; } finally { await db.query("RESET SESSION AUTHORIZATION"); }
  };
  const one = async (sql, params, db) => (await as(sql, params, db))[0].r;
  const claim = (db) => one(`SELECT public.grainline_order_maker_fee_claim() r`, [], db);
  const quote = (id, gen, card, tax) => one(`SELECT public.grainline_order_maker_fee_quote($1,$2,$3,$4) r`, [id, gen, card, tax]);
  const finish = (id, gen, outcome, reversal = null) => one(`SELECT public.grainline_order_maker_fee_finish($1,$2,$3,$4,NULL) r`, [id, gen, outcome, reversal]);
  const refundClaim = (id, db) => one(`SELECT public.grainline_seller_refund_claim($1,$2) r`, [seller.userId, id], db);
  const refundRecord = (c, f, cents) => one(
    `SELECT public.grainline_seller_refund_record($1,$2,$3::bigint,$4,'succeeded',$5,$6) r`,
    [seller.userId, c.claimId, String(c.claimGeneration), f.refundId, f.reversalId, cents]);
  const row = async (id) => (await database.query(`SELECT * FROM public."OrderMakerFee" WHERE "orderId"=$1`, [id])).rows[0];
  const age = (id) => database.query(`UPDATE public."OrderMakerFee" SET
    "claimedAt"="claimedAt" - interval '11 minutes', "nextAttemptAt"="nextAttemptAt" - interval '3 days',
    "quotedAt"="quotedAt" - interval '24 hours' WHERE "orderId"=$1`, [id]);
  const fixture = (suffix) => seedRefundFixture(database, seller, { suffix });
  const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };
  // Only this proof's orders should be claimable.
  await database.query(`UPDATE public."OrderMakerFee" SET status='NOT_APPLICABLE', "nextAttemptAt"=NULL, "claimedAt"=NULL, "resolvedAt"=now() WHERE status IN ('PENDING','PROCESSING')`);

  // No direct access for the site, staff or public.
  for (const sql of ['SELECT * FROM public."OrderMakerFee"', 'DELETE FROM public."OrderMakerFee"',
    'UPDATE public."OrderMakerFee" SET "cardFeeCents"=1', `INSERT INTO public."OrderMakerFee"("orderId",currency) VALUES ('x','usd')`,
    `SELECT public.grainline_order_maker_fee_taken_cents('x')`]) {
    await assert.rejects(as(sql), code("42501"));
  }
  const posture = (await database.query(`SELECT c.relrowsecurity e, c.relforcerowsecurity f,
    (SELECT count(*)::int FROM pg_policies WHERE tablename='OrderMakerFee') p,
    has_table_privilege('grainline_staff_read_runtime', c.oid, 'SELECT,INSERT,UPDATE,DELETE') s
    FROM pg_class c WHERE c.oid='public."OrderMakerFee"'::regclass`)).rows[0];
  assert.deepEqual(posture, { e: true, f: true, p: 0, s: false });

  // Taken, then fully refunded. The refund must record the smaller remainder.
  const a = await fixture("feetaken");
  const c1 = await claim();
  assert.equal(c1.orderId, a.orderId);
  assert.equal(c1.quoteAgeMs, null);
  assert.equal(await claim(), null, "one order is never claimed twice");
  await assert.rejects(refundClaim(a.orderId), code("55P03"), "a refund waits while a fee is moving");
  await assert.rejects(quote(a.orderId, c1.generation, 900, 0), code("22023"));
  assert.equal(await quote(a.orderId, c1.generation + 1, 68, 7), false);
  assert.equal(await quote(a.orderId, c1.generation, 68, 7), true);
  assert.equal(await quote(a.orderId, c1.generation, 68, 7), true);
  assert.equal(await quote(a.orderId, c1.generation, 69, 7), false, "saved amounts never change");
  assert.equal(await finish(a.orderId, c1.generation, "TAKEN", "trr_feeA"), "TAKEN");
  assert.equal(await finish(a.orderId, c1.generation, "TAKEN", "trr_feeA"), "TAKEN");
  assert.equal(await finish(a.orderId, c1.generation, "TAKEN", "trr_other"), "STALE");
  const read = (user, id) => as(`SELECT * FROM public.grainline_order_maker_fee_seller_read($1,$2)`, [user, id]);
  assert.deepEqual(await read(seller.userId, a.orderId), [{ status: "TAKEN", platformFeeCents: 50, cardFeeCents: 68, taxFeeCents: 7 }]);
  assert.deepEqual(await read(a.buyerId, a.orderId), [], "the buyer cannot read the maker's fees");
  const ra = await refundClaim(a.orderId);
  await assert.rejects(refundRecord(ra, a, 1200), code("23514"), "the old exact amount is now wrong");
  await assert.rejects(refundRecord(ra, a, 1124), code("23514"));
  assert.equal((await refundRecord(ra, a, 1125)).action, "recorded");
  assert.equal((await refundRecord(ra, a, 1125)).action, "replay");

  // Refunded before the fee was taken: nothing is owed, and the refund is unchanged.
  const b = await fixture("feeskipped");
  const rb = await refundClaim(b.orderId);
  assert.equal(await claim(), null);
  assert.equal((await row(b.orderId)).status, "SKIPPED");
  assert.equal((await refundRecord(rb, b, 1200)).action, "recorded");

  // A lost Stripe reply blocks refunds until the truth is known.
  const c = await fixture("feelost");
  const c2 = await claim();
  await quote(c.orderId, c2.generation, 68, 0);
  assert.equal(await finish(c.orderId, c2.generation, "RETRY"), "RETRY");
  await assert.rejects(refundClaim(c.orderId), code("55P03"));
  await age(c.orderId);
  const c3 = await claim();
  assert.deepEqual([c3.orderId, c3.cardFeeCents, c3.taxFeeCents, c3.attempts], [c.orderId, 68, 0, 2]);
  // The age counts from the first save and survives a repeated one.
  const day = 24 * 3_600_000;
  assert.ok(c3.quoteAgeMs >= day && c3.quoteAgeMs < day + 120_000, String(c3.quoteAgeMs));
  assert.equal(await quote(c.orderId, c3.generation, 68, 0), true);
  const kept = await database.query(`SELECT "quotedAt" < now() AT TIME ZONE 'UTC' - interval '23 hours' k FROM public."OrderMakerFee" WHERE "orderId"=$1`, [c.orderId]);
  assert.equal(kept.rows[0].k, true);
  assert.equal(await finish(c.orderId, c2.generation, "TAKEN", "trr_stale"), "STALE", "an old worker cannot finish");
  assert.equal(await finish(c.orderId, c3.generation, "MANUAL_REVIEW"), "MANUAL_REVIEW");
  assert.equal((await refundRecord(await refundClaim(c.orderId), c, 1200)).action, "recorded");

  // A failure before amounts are saved never asked Stripe, so a refund may go ahead.
  const d = await fixture("feeunquoted");
  const d1 = await claim();
  await finish(d.orderId, d1.generation, "RETRY");
  await refundClaim(d.orderId);
  await age(d.orderId);
  assert.equal(await claim(), null);
  assert.equal((await row(d.orderId)).status, "SKIPPED");

  // A crashed worker's claim is taken over.
  const e = await fixture("feecrash");
  const e1 = await claim();
  await age(e.orderId);
  const e2 = await claim();
  assert.deepEqual([e2.orderId, e2.generation], [e.orderId, e1.generation + 1]);
  await finish(e.orderId, e2.generation, "NOT_APPLICABLE");

  // Real races, on separate connections. Exactly one side may win.
  for (let i = 0; i < 12; i += 1) {
    const f = await fixture(`feerace${i}`);
    const [left, right] = await Promise.all([connect(), connect()]);
    try {
      const results = await Promise.allSettled(i % 2
        ? [claim(left), refundClaim(f.orderId, right)] : [refundClaim(f.orderId, right), claim(left)].reverse());
      const feeWon = (await row(f.orderId)).status === "PROCESSING";
      const refunding = (await database.query(`SELECT "sellerRefundId" r FROM public."Order" WHERE id=$1`, [f.orderId])).rows[0].r === "pending";
      assert.notEqual(feeWon && refunding, true, JSON.stringify(results));
      if (feeWon) await finish(f.orderId, (await row(f.orderId)).generation, "NOT_APPLICABLE");
    } finally { await Promise.all([left.end(), right.end()]); }
    await claim();
  }
}

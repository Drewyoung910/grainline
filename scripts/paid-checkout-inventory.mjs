// For an isolated, authorized inspection only. No environment reads, credential
// loading, application endpoint, artifact writer or provider mutations here.
const options = { timeout: 5_000, maxNetworkRetries: 0 };

function requireEvidence(condition) {
  if (!condition) throw new Error("Incomplete checkout evidence");
}

function identity(value, prefix) {
  return typeof value === "string" && value.length <= 255 && value.startsWith(prefix) && !value.includes("_secret_")
    && /^[a-zA-Z0-9_]+$/.test(value.slice(prefix.length));
}

// Keep just the join fields in memory. Never send metadata, names, addresses,
// client secrets, or a raw session to the database or include them in errors.
function payment(session) {
  const { payment_intent: intent, livemode, currency, amount_total: cents } = session;
  const charge = intent?.latest_charge;
  requireEvidence(Number.isSafeInteger(cents) && cents > 0 && cents <= 2147483647 &&
    typeof currency === "string" && /^[a-z]{3}$/.test(currency) &&
    intent?.object === "payment_intent" && identity(intent.id, "pi_") &&
    intent.livemode === livemode && intent.status === "succeeded" &&
    intent.currency === currency && intent.amount === cents && intent.amount_received === cents &&
    charge?.object === "charge" && identity(charge.id, "ch_") &&
    charge.livemode === livemode && charge.payment_intent === intent.id &&
    charge.status === "succeeded" && charge.paid === true && charge.captured === true &&
    charge.amount === cents && charge.amount_captured === cents &&
    charge.currency === currency && typeof charge.disputed === "boolean" &&
    Number.isSafeInteger(charge.amount_refunded) &&
    charge.amount_refunded >= 0 && charge.amount_refunded <= cents);
  return { session: session.id, intent: intent.id, charge: charge.id, currency, cents,
    refunded: charge.amount_refunded > 0, disputed: charge.disputed };
}

async function collect({ stripe, account, live, from, until }) {
  requireEvidence(typeof live === "boolean" && identity(account, "acct_") &&
    Number.isSafeInteger(from) && Number.isSafeInteger(until) &&
    from > 0 && until > from && until - from <= 86400 && until <= Date.now() / 1000);
  const current = await stripe.accounts.retrieve({}, options);
  requireEvidence(current?.object === "account" && current.id === account);
  const payments = [];
  const seen = new Set();
  let cursor;
  let previous = until;
  let unpaid = 0;
  let noPaymentRequired = 0;
  let otherModes = 0;
  for (let page = 0; page < 20; page++) {
    const result = await stripe.checkout.sessions.list({
      created: { gte: from, lt: until }, status: "complete", limit: 100,
      expand: ["data.payment_intent.latest_charge"],
      ...(cursor ? { starting_after: cursor } : {}),
    }, options);
    requireEvidence(result?.object === "list" && Array.isArray(result.data) && result.data.length <= 100 &&
      typeof result.has_more === "boolean" && (page === 0 && !result.has_more || result.data.length > 0));
    for (const row of result.data) {
      requireEvidence(row?.object === "checkout.session" && identity(row.id, "cs_") &&
        row.status === "complete" && row.livemode === live &&
        !row.id.startsWith(live ? "cs_test_" : "cs_live_") &&
        Number.isSafeInteger(row.created) && row.created >= from && row.created < until &&
        row.created <= previous && !seen.has(row.id));
      previous = row.created;
      cursor = row.id;
      seen.add(row.id);
      if (row.mode === "subscription" || row.mode === "setup") {
        otherModes++;
        continue;
      }
      requireEvidence(row.mode === "payment");
      if (row.payment_status === "unpaid" || row.payment_status === "no_payment_required") {
        const intent = row.payment_intent;
        const charge = intent?.latest_charge;
        requireEvidence(intent === null || (intent?.object === "payment_intent" &&
          identity(intent.id, "pi_") && intent.livemode === live && intent.amount_received === 0 &&
          ["processing", "canceled", "requires_action", "requires_capture",
            "requires_confirmation", "requires_payment_method"].includes(intent.status) &&
          (charge === null || (charge?.object === "charge" && identity(charge.id, "ch_") &&
            charge.livemode === live && charge.payment_intent === intent.id && charge.paid === false))));
        if (row.payment_status === "unpaid") unpaid++;
        else noPaymentRequired++;
        continue;
      }
      requireEvidence(row.payment_status === "paid");
      const paid = payment(row);
      requireEvidence(!seen.has(paid.intent) && !seen.has(paid.charge));
      seen.add(paid.intent);
      seen.add(paid.charge);
      payments.push(paid);
    }
    if (!result.has_more) return { payments, unpaid, noPaymentRequired, otherModes };
  }
  throw new Error("Incomplete checkout pages");
}

const comparison = `
  WITH classified AS (
    SELECT p.refunded, p.disputed, r.status AS reservation,
      CASE
        WHEN o.id IS NULL THEN CASE
          WHEN intent.id IS NOT NULL OR charge.id IS NOT NULL THEN 'conflict'
          ELSE 'missing' END
        WHEN intent.id IS DISTINCT FROM o.id AND intent.id IS NOT NULL
          OR charge.id IS DISTINCT FROM o.id AND charge.id IS NOT NULL
          OR o."stripePaymentIntentId" <> p.intent OR o."stripeChargeId" <> p.charge
          OR o.currency <> p.currency OR o."chargedTotalCents" <> p.cents THEN 'conflict'
        WHEN o."paidAt" IS NULL OR o."chargedTotalCents" IS NULL
          OR o."stripePaymentIntentId" IS NULL OR o."stripeChargeId" IS NULL THEN 'incomplete'
        ELSE 'matched'
      END AS outcome
    FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS p(
      session text, intent text, charge text, currency text, cents int, refunded boolean, disputed boolean)
    LEFT JOIN public."Order" o ON o."stripeSessionId" = p.session
    LEFT JOIN public."Order" intent ON intent."stripePaymentIntentId" = p.intent
    LEFT JOIN public."Order" charge ON charge."stripeChargeId" = p.charge
    LEFT JOIN public."CheckoutStockReservation" r ON r."stripeSessionId" = p.session
  )
  SELECT count(*) FILTER (WHERE outcome='matched')::int AS matched,
    count(*) FILTER (WHERE outcome='missing')::int AS "noOrder",
    count(*) FILTER (WHERE outcome='conflict')::int AS conflicting,
    count(*) FILTER (WHERE outcome='incomplete')::int AS incomplete,
    count(*) FILTER (WHERE outcome='missing' AND reservation IS NULL)::int AS "noReservation",
    count(*) FILTER (WHERE outcome='missing' AND reservation='RESTORED')::int AS "stockRestored",
    count(*) FILTER (WHERE outcome='missing' AND refunded)::int AS "refundObserved",
    count(*) FILTER (WHERE outcome='missing' AND disputed)::int AS "disputeObserved"
  FROM classified`;

const keys = ["matched", "noOrder", "conflicting", "incomplete", "noReservation", "stockRestored",
  "refundObserved", "disputeObserved"];

// Use a dedicated, idle pg.Client. Never hold the database snapshot across
// network pagination. RLS filtering must fail inspection, never look like zero.
export async function inspectPaidCheckouts(input) {
  try {
    const { database, login, from, until, live, focusSession } = input;
    const focused = focusSession !== undefined;
    requireEvidence(typeof login === "string" && login.trim().length > 0 &&
      (!focused || identity(focusSession, "cs_")));
    const window = await collect(input);
    // Narrow a finding using a session already known to the operator. Still
    // validate the entire window, even when the first page contains that ID.
    const payments = focused
      ? window.payments.filter(row => row.session === focusSession)
      : window.payments;
    requireEvidence(!focused || payments.length === 1);
    await database.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      await database.query("SET LOCAL statement_timeout = '15s'");
      await database.query("SET LOCAL lock_timeout = '3s'");
      await database.query("SET LOCAL idle_in_transaction_session_timeout = '30s'");
      const scope = await database.query(`
        SELECT session_user = $1 AND current_user = session_user
          AND current_setting('transaction_read_only') = 'on'
          AND current_setting('transaction_isolation') = 'repeatable read'
          AND NOT pg_catalog.row_security_active('public."Order"')
          AND NOT pg_catalog.row_security_active('public."CheckoutStockReservation"') AS visible`, [login]);
      requireEvidence(scope.rows.length === 1 && scope.rows[0].visible === true);
      const { rows } = await database.query(comparison, [JSON.stringify(payments)]);
      const counts = rows[0];
      requireEvidence(rows.length === 1 && Object.keys(counts).length === keys.length &&
        keys.every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0) &&
        counts.matched + counts.noOrder + counts.conflicting + counts.incomplete === payments.length &&
        counts.noReservation + counts.stockRestored <= counts.noOrder &&
        counts.refundObserved <= counts.noOrder && counts.disputeObserved <= counts.noOrder);
      const { unpaid, noPaymentRequired, otherModes } = window;
      return { from, until, live, modeObserved: payments.length + unpaid + noPaymentRequired + otherModes > 0,
        ...(focused ? { scope: "one_session" } : { scope: "window", unpaid, noPaymentRequired, otherModes }),
        paid: payments.length, ...counts };
    } finally {
      await database.query("ROLLBACK");
    }
  } catch {
    // SDK and PostgreSQL exceptions can carry identifiers or request bodies.
    throw new Error("Paid checkout inventory incomplete. No result is available.");
  }
}

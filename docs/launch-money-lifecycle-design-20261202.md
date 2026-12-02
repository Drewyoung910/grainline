# Launch Money Lifecycle — Delivery Holds And Negative Balances

Date: 2026-12-02  
Status: source design and read-only provider proof prepared; payout mutation and
Production activation remain separate authorization boundaries.

## Decision

Keep Grainline's existing destination-charge model. Do not rewrite checkout to
separate charges and transfers before launch. The smaller compatible design is:

1. Stripe transfers the seller portion into the connected account balance when
   payment succeeds, as it does today.
2. Every Grainline connected account uses a manual payout schedule.
3. Express sellers cannot initiate manual or instant payouts themselves.
4. Grainline releases one reconciled payable only after buyer-confirmed delivery
   or pickup, with a provider idempotency key and a durable local attempt record.
5. Refund, dispute, label-clawback, open-case, seller-deauthorization and manual
   review state block release. Stripe's connected balance absorbs negative
   transactions against later earnings; Grainline never describes this as zero
   residual platform risk.

Stripe explicitly documents both supported hold patterns: keep funds in the
platform before a transfer, or keep funds in the connected account before a
manual payout. The second preserves Grainline's current refund, transfer
reversal, dispute-recovery and label-clawback behavior. A manual schedule alone
is insufficient: Express can expose manual or instant payout controls to the
seller unless the platform disables them.

Primary provider references:

- [Understanding Connect account balances](https://docs.stripe.com/connect/account-balances#holding-funds)
- [Using manual payouts](https://docs.stripe.com/connect/manual-payouts)
- [Manage payout schedule](https://docs.stripe.com/connect/manage-payout-schedule)
- [Manage connected account payouts](https://docs.stripe.com/connect/manage-connected-account-payouts)
- [Express payout controls](https://support.stripe.com/express/questions/how-do-i-manage-my-payouts)

## Why Not Separate Charges And Transfers Now

That model would defer the seller transfer until fulfillment, but it would also
change the charge balance owner and invalidate current assumptions throughout
refunds, partial transfer reversals, dispute recovery, label clawbacks and their
retained evidence. It is a larger financial migration with no launch-value
advantage once connected-balance payouts are fully controlled.

## Required Local State

Use a durable payout-attempt ledger rather than a single payout id on `Order`.
At minimum, each attempt must bind:

- Order, seller profile and connected account;
- immutable eligible amount and currency derived from the original transfer
  net of confirmed reversals;
- fulfillment evidence and the exact delivery/pickup eligibility time;
- monotonic claim generation and provider idempotency scope;
- Stripe payout id, lifecycle status, submitted/paid/failed timestamps and
  bounded failure details;
- the refund, dispute, case, label and seller-authorization state rechecked
  immediately before the provider call.

Only fixed database operations may claim/finalize attempts. Ordinary runtime
must have no direct table authority. Process at most one payable per seller at a
time, oldest eligible first, so a negative balance is recovered deterministically
from future earnings. If available balance is insufficient, retain the payable
and retry with bounded backoff; do not create a partial payout that silently
changes the order-level accounting promise.

## Release And Reconciliation Sequence

1. Buyer receipt confirmation marks the order eligible in the same transaction
   as the fulfillment audit event. It does not call Stripe inline.
2. A short cron claim rechecks every hold and derives a provider-bound attempt.
3. The worker retrieves the original transfer and verifies destination,
   currency, amount and cumulative reversals.
4. The worker creates a connected-account payout with an idempotency key bound
   to order plus claim generation.
5. Signed connected-account payout events and a polling repair path converge
   `pending`, `paid`, `failed` and `canceled` results into the local ledger.
6. Failed/canceled payouts retain history and create a new generation only
   through the reviewed retry operation.
7. Ops health reports overdue eligible payables, stale processing claims,
   failures, manual review and provider/local drift without exporting raw ids.

## Source Preparation Checkpoint

The isolated source candidate now prepares the local half of this design in
`20261202010000_prepare_order_seller_payout_ledger`:

- `OrderSellerPayout` records one delivery/pickup-gated payable per Order;
- `OrderSellerPayoutAttempt` retains every claim generation, account target,
  provider idempotency scope and terminal attempt evidence;
- a private fulfillment trigger creates eligibility in the same transaction as
  the reviewed `SHIPPED -> DELIVERED` or `READY_FOR_PICKUP -> PICKED_UP`
  transition;
- the fixed claim rechecks refund, dispute, Case, label-clawback, review,
  seller-account and transfer bindings, processes only the oldest unresolved
  payable per seller, and reuses a stale generation instead of duplicating it;
- the fixed finalizer records only a bounded provider failure or a submitted
  payout no larger than the original seller transfer maximum; and
- both tables are policyless `ENABLE` plus `FORCE ROW LEVEL SECURITY`, with no
  ordinary-runtime or `PUBLIC` table authority.

This remains source preparation, not an active payout system. It deliberately
does not include a Stripe payout API caller, webhook/event convergence, polling
repair, a cron route, a deployment, or a Production migration. Those pieces
must not be enabled until provider controls, full test-mode reconciliation and
the separate Production gates below are satisfied.

## Provider Gates

Before enabling live checkout:

- run `npm run audit:stripe-payout-holds` with a live read-only key and retain
  the mode-0600 sanitized artifact proving every application-liable Express
  account has `payments.payouts.schedule.interval=manual`;
- retain Stripe Dashboard evidence that sellers cannot edit their payout
  schedule or initiate manual/instant payouts;
- prove the expanded classic Connect webhook event set and distinct signing
  secret before relying on payout lifecycle events;
- run the full test-mode path: payment, held balance, delivery/pickup,
  payout submission, paid result, failed result, retry and negative-balance
  offset against later earnings.

The read-only audit intentionally does not mutate Stripe. Its
`sellerInitiatedPayoutControls` result remains `manual-evidence-required`
because the inspected Balance Settings API does not prove the Express Dashboard
feature switch.

### Test-mode observation

A read-only run on 2026-12-02 at source commit
`5b0c346f10f85121ef9b95284e788eda251f903a` inspected nine
application-liable Express test accounts. Two had a manual payout schedule and
seven still had the daily default. The temporary artifact contained only
salted account-id digests and was removed after the aggregate was recorded; no
raw account ids or credentials were retained. This is test-mode evidence only,
not live readiness and not authority to change either mode.

## Copy And Policy

Attorney-reviewed Terms and seller help must say that earnings remain in the
seller's Stripe balance until delivery/pickup release, may be retained for open
refunds/disputes/cases and negative balances, and are paid within Stripe's legal
holding period. Copy must not call the arrangement escrow. A separately
authorized payment method is required before Grainline can charge a backup card;
the payout debit card is not assumed chargeable.

## Acceptance Criteria

- No seller can withdraw held funds through Grainline or Express.
- No payout is created before reviewed delivery/pickup evidence.
- Every provider payout maps to one immutable local attempt.
- Refund/dispute/label/case state blocks a not-yet-submitted payout.
- Negative balances recover oldest-first from future available earnings.
- Provider ambiguity is idempotently repaired, not duplicated.
- Exact tests cover concurrency, insufficient funds, reversal drift, payout
  failure, retry, seller deauthorization and deleted participants.
- Production mutation, migration, deployment and live checkout activation each
  retain their separate reviewed gate.

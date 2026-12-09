# Area 3 — Checkout, Stripe, cart and reservations

## Verdict

The recent checkout work substantially improves failure recovery. I did not
find a new path that charges a buyer without an order, bypasses the marketplace
launch gate, oversells stock, trusts a client price, or groups another buyer's
receipt into the success total.

The server still validates listing state, reservation ownership, variants,
price versions, signed shipping quotes, seller payment eligibility, blocks,
private-listing ownership, gift-wrap price, currency and Stripe destination.
Stock is reserved before Stripe session creation, session creation is
idempotent behind an ownership token, and uncertain Stripe outcomes retain the
reservation until the session is known expired. The webhook remains the only
order writer.

Three actionable issues remain: the previously recorded Buy Now close/reopen
race, a same-page browser Back race during cart checkout creation, and
attacker-controlled Stripe read amplification on the receipt page. I also
found an inherited shared-stock cart gap that the recent display work exposes
but does not finish.

## Traced paths

- Signed-in and anonymous cart add/merge/read/update/remove behavior.
- Stock shared across option lines and made-to-order quantity handling.
- Cart and Buy Now address, quote, gift, session creation and payment steps.
- Marketplace transaction launch gate and existing-session recovery.
- Shipping quote refresh, expiry, stale response and selection locking.
- Cart and single-checkout locks, payload hashes and Stripe idempotency keys.
- Snapshot stock reservation creation, session binding, abort and restoration.
- Partial multi-maker creation and rollback result classification.
- Checkout resume, complete-but-unpaid processing and expired sessions.
- Checkout-success ownership, group validation, receipt authority and delayed
  webhook display.
- Changed checkout tests, including whether they execute behavior or only
  inspect source.

## Properties that held

- New checkout creation fails closed unless the server-only launch flag is
  exactly `true`; missing or malformed values do not enable payments.
- Existing sessions can still be resumed and completed, which is deliberate:
  disabling new sessions does not strand a buyer already inside Stripe.
- Prices, variant adjustments, gift-wrap prices and transfer amounts come from
  server state.
- Shipping rates are signed over buyer, address, item/variant, quantity, price,
  package and seller context, and are reverified at session creation.
- A stale quote response cannot replace a newer address's selection.
- A quote expiring while session creation is in progress cannot silently swap
  the rate used by that session.
- Duplicate create clicks serialize in both cart and Buy Now.
- Partial multi-maker creation attempts to expire every already-opened session,
  and keeps a payable or uncertain session visible when rollback cannot prove
  it closed.
- Paid, processing, retryable and terminal rollback states are not conflated.
- Receipt reads are buyer-authorized database functions. Extra session IDs are
  included only when Stripe confirms the same buyer and checkout group.
- Unknown extra sessions never add old buyer-owned orders to the displayed
  total.

## Findings

### RW-02 — Buy Now reopen can race established-session rollback

Severity: LOW-MEDIUM.

Closing an already-established Buy Now payment starts rollback without tracking
that promise, clears the local session immediately, and allows the modal to be
reopened. The resume lookup can reinstall the still-open session just before
rollback expires it. The embedded form then disappears or fails underneath the
buyer. No charge-without-order path was found.

Proportional fix: retain an established-session rollback promise/state and do
not run resume until the server classifies it as restored, paid, processing or
retryable.

### RW-05 — browser Back does not invalidate cart session creation

Severity: MEDIUM correctness/usability.

`handleProceedToPayment` uses `checkoutAttemptRef` to reject late answers. The
visible Change and Back buttons increment it, but the URL synchronization
effect does not. While one or more seller sessions are being created, browser
Back changes `/cart?step=shipping` to the address step without invalidating the
attempt. Creation continues and then sends the buyer back to payment.

The address form is also live on that step. If the buyer edits and confirms a
new address before the old request finishes, the screen can show the new
address while the Stripe sessions were signed and created for the old one. The
buyer must still submit payment, so this is not an automatic charge path, but
it defeats the intent of going back and can produce an order for the address
the buyer tried to replace.

Proportional fix: centralize every transition away from an in-flight shipping
attempt, including browser history, so it increments the attempt generation,
waits for bounded rollback, and only then accepts a new address or quote.

### RW-06 — receipt URL can amplify one request into 50 Stripe API calls

Severity: MEDIUM availability/security.

After validating one paid primary session belongs to the signed-in buyer, the
success page accepts up to 49 additional syntactically valid session IDs from
the URL and retrieves them from Stripe concurrently. The page is dynamic and
has no request rate limit. Any buyer with one historical paid session can
repeat a crafted request and turn a small number of site requests into bursts
against the account-wide Stripe API limit, potentially delaying real checkout
creation and operational requests.

The ownership/group check prevents disclosure, but it occurs after the Stripe
calls and therefore does not address availability.

Proportional fix: derive the session group from server-owned checkout locks or
an authenticated group record/token rather than an arbitrary URL list. At
minimum, apply a buyer/IP budget and process only session IDs proved to belong
to the primary checkout before fanning out.

### RW-07 — cart add still treats option lines as separate stock pools

Severity: LOW-MEDIUM product correctness. This is an inherited gap, not a new
oversell introduced by the reviewed range.

The cart read now correctly sums every option line for one listing against the
listing's shared stock. The add transaction still compares only the matching
`variantKey` line with stock. A buyer can therefore add, for example, two red
and two blue variants of a listing with stock three. The cart later marks the
piece over stock and checkout refuses it, so no oversell or charge occurs.

The newly returned `addable` and `inCart` fields have the same per-variant
blind spot. Anonymous-cart merge can therefore claim more stock fits than is
actually left across the buyer's other option lines, leaving the buyer to
manually repair the cart after sign-in.

Proportional fix: under the existing cart-row lock, aggregate quantity by
`listingId` as well as by variant, and compute `addable` from that total. Add a
two-option concurrent-add and anonymous-merge behavior test.

## Test-effectiveness assessment

The new race tests execute extracted current handlers with controlled async
ports, and the rollback suite executes the current classification logic. Those
tests meaningfully cover duplicate clicks, stale responses, partial creation,
failed rollback and late quote responses.

The gaps are specific:

- no browser-history transition test while cart creation is in flight;
- no bounded-load or authorization-first test for receipt session fan-out;
- no add/merge test with two variant lines sharing one listing's stock;
- no single test runs the real path from both checkout routes through a Stripe
  completion event into order creation and receipt display.

The last item remains the highest-value integration test for preventing a
repeat of paid-without-order defects. It should use controlled provider
fixtures and real PostgreSQL authorities, not a source-text assertion.

## Product assessment

The new held-checkout explanations, partial-payment recovery, loading states,
cart-load retry, price acceptance, shared-stock warning and receipt grouping
are useful. They replace generic errors with actions a buyer can understand.

The fail-closed marketplace gate is proportionate as a launch control. It is
one server-side check reused by both creation routes, not another per-table
release framework. The operational runbook must still state that sessions
already created can remain payable for their roughly 31-minute lifetime.

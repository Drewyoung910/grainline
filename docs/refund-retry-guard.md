# Refund retry guard, December 14

App-only candidate based on `545ce55c9`. No migration, permission, provider configuration or production change. Keep separate from the draft inspection protocol.

## Reproductions

- Two partial refunds on one payment covered the amount under review. The previous app treated both as irrelevant because their amounts differed from the claim. On a lost-reply retry it attempted an additional create in seller, blocked checkout and Case flows. This happened under the 470-migration schema and again under the 471-migration candidate with the draft hold already present.
- The administrator action verified the existing refund and then issued another lookup during recording. With an empty second result it attempted a create for both seller and blocked checkout and left the original ID unsaved.

The disposable PostgreSQL 17 replays used runtime connections and synthetic provider responses. They show attempted calls only. They give no evidence of actual duplicate payments. The fixed runs made zero extra create attempts across those eight cases. Both staff replays recorded the original ID after one lookup. Fifteen ordinary results including evidence digests matched the base byte for byte.

## Scope

The [shared scan](../src/lib/refundProviderScan.ts) checks all pages up to the existing limit. Conflicting, incomplete or otherwise potentially effective adjustments require review regardless of age or amount. A separate clean failed or canceled attempt may be ignored unless the existing same-amount window applies. A conflict does not mean Stripe rejected the payment. The [staff action](../src/app/admin/orders/%5Bid%5D/refundReconciliationActions.ts) uses the exact inspected evidence when recording an existing effect. Only a retry decision can enter the create path. Existing timing, identity, stock and accounting checks remain.

The original scan failed 72 of 78 initial cases. The old staff action failed four of six checks. The seller route also gave an incorrect rejection message. The corrected branch passed 498 refund and reconciliation tests plus 13 historical release checks, targeted lint and TypeScript. Three historical tests fail with every migration visible on both base and candidate. The historical checks passed in an isolated copy through the reviewed September 5 17:00 prefix, holding out the September 1 16:10 correction as in CI. No release checks were changed to bypass a failure.

## First provider result and seller controls

Four verified problems are fixed in this local candidate. No audit allegations were closed as stale or false. This pass covers the paths below, without reclassifying unrelated findings.

1. A first refund response could have a different amount or claim and still record the requested amount. Creation and inspection now share payment and amount checks. A new receipt must echo the claim ID, generation, source, scope and component. Contradictions enter the existing reconciliation path. A network failure remains distinct.
2. An accepted refund could still be pending. Seller feedback waits for order state. Buyer emails distinguish confirmed and unconfirmed outcomes. A case decision describes approval. Both notification displays soften the old unconditional settlement wording without changing stored history. Earlier emails, raw API rows and exports can retain the old text.
3. A lost reply could leave a second action available. The seller page now coordinates label purchase, manual shipping, pickup and refund controls until a quote, correctable refusal or refreshed state resolves the operation. If the outcome is unknown, check the order first. A seller claim alone pauses handoff even before a payment event exists.
4. A redirect could masquerade as a saved shipment. Interactive fulfillment requests opt into an order and action receipt. Existing clients and note updates keep their redirect. A label can be purchased immediately from a stored rate, so a lost first response also requires checking the order.

### Reproduction and checks

The tests for [first responses](../tests/refund-created-evidence.test.mjs), [seller controls](../tests/seller-refund-feedback.test.mjs), fulfillment receipts and email rendering failed against the original sources at 545ce55c9. The baseline used the new test harness and its context dependency without wiring that context into the old components.

On disposable PostgreSQL 17 with 470 migrations and synthetic provider responses, exercise seller full refunds, blocked checkout and partial case decisions. Return one dollar less than requested, then try the correct amount with a different claim ID. The old code recorded all six as succeeded at the requested amount. The candidate rejected all six without a payment receipt. Repeat each path with succeeded, pending, requires_action and explicit null status. All twelve receipts retained their status and amount. The buyer and maker functions agreed and the opposite actor got no row. The app role lacked direct order update and ledger insert. The eight order notifications produced by the original SQL were checked through the bell read and the new formatter.

Label preflight and manual shipping refused all six seller claims and all four recorded results. Ordinary shipping and pickup both returned the correct order and action. Chrome with production React and simulated HTTP and navigation passed 15 checks including competing clicks, lost replies, quote release, stale handlers, wrong order and pending status. A first browser check looked for the initial refund button after confirmation had opened. The corrected check verifies the active control is disabled.

859 selected tests and 13 historical release checks passed without skips, along with scoped lint, project TypeScript and whitespace checks. Historical checks used the prefix described above. The first local notification fixture used a non-UUID ID and was rejected. The repeat used generated UUIDs. No production calls or actual money movement were involved.

## Failed refunds and handoff before a receipt

In the [Stripe refund fields](https://docs.stripe.com/api/refunds/object), the original balance transaction and the credit for a failed refund carry different evidence. A failed or canceled adjustment with an original transaction still requires review. Treat a missing balance or reversal field as incomplete. Only explicit nulls for the three required nullable fields, with no failure credit or reason, pass this part of the check. The existing amount, time, identity and matching checks still apply. This rule applies both to the page and to the retrieved claim. The stored digest format is unchanged.

On disposable PostgreSQL 17 with 470 migrations, interrupt the first provider reply and restart the worker with an unrelated smaller adjustment on the payment. Repeat for seller, blocked checkout and Case. Return a failed refund with a balance ID, a canceled refund with an expanded balance entry and a failed refund with the balance field omitted. Both `545ce55c9` and `9c2d02a64` attempted another create in all nine cases. This revision attempted none. All three controls with a clean unrelated failure still reached the intended retry. Provider responses and create calls were simulated. The [scan tests](../tests/refund-other-effects.test.mjs) also exercise the exact claim, disagreement between reads and missing reversal fields.

Six [order detail checks](../tests/buyer-order-display-consistency.test.mjs) failed before the change. The pages could show Paid and pickup instructions while the maker claim was processing or ambiguous. They also invited pickup after collection. Both detail pages now use the outstanding claim before a receipt exists. They pause preparation and pickup guidance, keep past milestones and tracking, and withhold buyer confirmation. A finalized partial refund alone still allows eligible handoff. Only detail pages receive this claim state. The tests render real JSX slices and the timeline with synthetic inputs. They do not exercise a signed-in browser or change database permissions.

The final local pass ran 972 selected tests and the same 13 historical release checks without failures or skips. Project TypeScript, scoped lint and whitespace checks passed. The separate delivery rehearsal suite overlaps this selection.

## Shipping label downloads after a hold

On the route and 470 migrations from `545ce55c9`, a purchased label could still redirect to the carrier after the buyer address had been purged. Hiding the button alone leaves the same route reachable from a bookmark. The refund guard now checks a seller's current permission twice, before consulting the carrier and immediately before issuing the redirect. The second check must match the order, transaction, rate, amount and currency. Each check uses one statement against existing seller functions. It returns no address to the handler. It adds a database read on success and no carrier calls.

Local PostgreSQL 17 replay used a synthetic paid order, the real claim and purchase recording path, an app login, the real retention job and a simulated authenticated request and carrier. These are observed HTTP results, not evidence of a production download.

| State | Before | Candidate | Candidate carrier reads |
| --- | --- | --- | --- |
| Purchased, eligible | 302 | 302 | 1 |
| Buyer requesting seller copy | 403 | 403 | 0 |
| Refund claim starts during carrier read | 302 | 404 | 1 |
| Outstanding seller refund | 302 | 404 | 0 |
| Full refund recorded | 302 | 404 | 0 |
| Completed partial refund, no stock restoration | 302 | 302 | 1 |
| Seller disconnected | 302 | 404 | 0 |
| After address purge at day 91 | 302 | 404 | 0 |

**Compatibility limit.** This app-only bridge relies on the [existing preflight](../prisma/migrations/20261013170000_move_order_label_seller_private_sql_caller/migration.sql) checking payment, refund, dispute, Case and disconnection before ordinary repeat-purchase refusals. Only accept the exact expected refusal for a purchased shipping label in the corresponding fulfillment state. The [database regression](../tests/order-label-authority-postgres.test.mjs) exercises those routines with a reduced seller detail projection. The [route checks](../tests/label-download-rate-limit.test.mjs) also cover changed carrier evidence. Recheck the order of those decisions on any preflight replacement. Prefer the shared database rule once package preparation is installed. Keep package selection and the second read when reconciling the two branches.

This protects new redirects through this build. It does not restrict older servers or change the legacy SQL function in isolation. A change after the last read, a previously issued carrier URL and a printed copy remain outside this control. Verify authenticated downloads and carrier URL lifetime in approved staging before release. The local selection passed 722 tests with no skips, TypeScript, scoped lint and whitespace checks.

## Remaining limits

This patch cannot persist a conflict across worker crashes or a later empty provider response. It cannot fence old workers, prevent a concurrent external refund or establish settlement. Before release verify the exact app build, provider test-mode receipts, eligible prior sessions, drain and rollback compatibility. Keep ambiguous payments under manual review. Do not deploy the experimental schema or assume a database hold alone protects older apps.

For release, replay the payment cases in provider test mode and verify an authenticated seller session with two tabs, current and prior client bundles, a lost reply and a delayed webhook. Verify the order, stock, reversal, buyer and staff views after a later failed or canceled refund. The existing payment reader can omit terminal failures. This candidate does not repair that lifecycle, alter stored notifications or enforce cross-tab exclusion in the browser. Keep the database review, rollback and release gates separate. Reconcile the delivery draft by behavior and preserve its package-aware routes and staff checks. Do not overwrite those files with this single-order version.

## Checkout protection on the predecessor

With all 470 baseline migrations a paid Buy Now or cart order failed when wrapping was enabled with a blank stored price. The writer required a non-null snapshot. Explicit zero and 450 cents worked. This candidate hides unpriced wrapping in the listing, signed-in cart and guest cart and rejects stale selections before reservation. Gift notes remain available. The exact seller snapshot is unchanged. Saving an enabled offer with a blank price stores zero so the seller can offer it for free.

The checkout identity now includes the selected wrapping amount. Both routes previously returned the old payment panel after a change from 450 cents to zero. Identical new requests recover the same session. Wrapped sessions started under the old hash can remain held until expiry. Do not clear a hold or start a second payment as a workaround.

Both checkout routes now specify [exclusive tax behavior](https://docs.stripe.com/tax/products-prices-tax-codes-tax-behavior) on merchandise and paid wrapping, matching shipping and the order writer's additive totals. No tax rates, fee policy or provider settings changed. An enabled blank shop price saves as zero. A conflicting payment, charge or transfer source during payment lookup stops before the order write or blocked refund. A missing transfer still follows the bounded retry path. Local mismatch tests exercise synthetic responses and do not establish a provider incident.

Before release, review existing paid sessions without matching orders from the first deployment of the strict writer through expiry of the last old session. Include reused sessions, late payment events, outstanding refunds and unprocessed webhook records. Use authorized read-only reconciliation and avoid logging personal or payment data. Do not infer that a missing order means another charge, replay or refund is safe. No customer records were checked here.

This is a temporary prevention measure. It cannot repair already-paid sessions, stop older builds or replace the staged writer correction. The delivery candidate has the permanent fix and its own session identity checks. Preserve those when integrating the two branches. Confirm the protected writer upgrade before restoring legacy free offers or considering a replay.

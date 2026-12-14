# OrderPackage access review · December 13

**Decision.** Go for local migration rehearsal. No activation or shared database change. This audit follows the initial disposable implementation. The two PostgreSQL 17 rehearsals are local evidence only.

## Product and authority

Each marked shipped unit gets a box. Keep one paid order, the agreed shipping total, and one final shipment notification. Preserve earlier orders and pickup. A buyer must be able to see partial tracking and ask for help after the delivery deadline. A maker needs a fresh label price per box and must be able to finish the rest after a pause.

| Principal | Intended operation | Boundary |
| --- | --- | --- |
| Buyer | View and export own tracking | Participant lookup excludes postage, rate IDs, reversal references and printable labels |
| Maker | View own sale, quote, pay for, download or manually track the next box | Sale ownership and actor checks, matching package, server quote and amount, locked order, one outstanding provider result |
| Staff | Read tracking from Order and Case, record an external void on one purchased label from Order | Separate staff login, active staff, PIN, package and order match, locked purchase and evidence. No label downloads or direct writes |
| Unrelated, banned or deleted actor | No participant access | Fixed functions check membership and actor state. No direct table grants |
| Paid checkout and retention | Seed from immutable item snapshots, synchronize reversal, clear records on purge | Owner trigger functions only. No public execution or independent app insert |
| Retry worker | Settle existing order deduction | Reuse original purchase clock and payment identity. No authority to buy the next label |

Use a private SQL table with ENABLE and FORCE and no policies. A row contains participant data alongside seller costs and provider identifiers. Separate projections prevent the buyer or staff receiving those fields. The runtime must still authenticate the actor before calling a participant function. Passing an actor ID does not establish provider identity. Test the effective owner’s ability to operate under FORCE and separately test app and staff logins.

## Paths and failure handling

- `api/shipping/quote`, both cart checkout routes and the paid order writer carry the signed plan. The item trigger recognizes only marked shipping orders. Replaying payment must leave the original package identities intact.
- `api/orders/[id]/label` and `fulfillment` use the existing order lock. Concurrent manual shipping and provider claims must have a single winner. Preserve uncertain outcomes and prevent reuse of the quoted rate. The label retry cron must settle the matching deduction before another label. Keep refund review, payout holds and active Case fences.
- Dashboard Orders and Sales show partial tracking. Staff Order and Case use `orderStaffReadAuthority`. Participant export reads groups of 25 orders. Keep package identifiers out of public pages, analytics and notification links. A final shipment alert links to order tracking. Legacy tracking stays available only on legacy orders.
- The order update trigger retains the reversal by claim ID and follows order shipping cleanup. Order and item deletion cascade. Monitor unresolved claims and the package and shipment audit actions. Never recover by clearing the ledger or issuing an unverified second purchase.
- The quote path groups equal dimensions and weights with at most six distinct carrier lookups. Rows are indexed by order, item and unit. The participant parser caps arrays at 4,950. A large order still loads the full array. Check worst-case export size, package rendering and lock duration before raising limits.

## Gates

- **FIX_BEFORE_ACTIVATION** Exercise the package selector with a signed-in staff account and real sandbox evidence. Verify carrier credit, seller accounting, refund handling and replacement or cancellation after a partial void. A void records external action only. It cannot issue a carrier credit, reverse a deduction, reopen a shipped order or buy a replacement. The maker can explicitly supply outside replacement tracking on pending and shipped orders. Confirm carrier credit and seller settlement separately before enabling issuance.

- **FIX_BEFORE_ACTIVATION** The [staged refund rehearsal](analytics-review-20261212.md#staged-refund-and-package-recovery) passed locally. Review the protected refund release path and verify the actual deployed ledger and role inventory before activation. The active build requires the exact postage guards. Require a durable staff reconciliation path for prior postage deductions before allowing refunds against reduced transfers.

- **FIX_BEFORE_ACTIVATION** Require the pending-order Case correction and verify the real predecessor ledger, owner, grants, exact functions and rollback. Test the protected path against both app versions. Keep package readers enabled when issuance pauses.
- **FIX_BEFORE_ACTIVATION** Verify carrier and payment sandbox retries, manual tracking, mixed and partial refunds, payout, staff recovery, receipts, exports, deletion and mobile fulfillment with the deployed roles. Prove old issuers drained. See [release checklist](deferred-launch-backlog.md#per-unit-shipping).
- **DEFERRED_PRODUCT_WORK** Revisit paging within one order before expanding the quantity limits. Any cursor must preserve participant scope, deterministic order and projected fields. No new data access is needed today.

[Local behavior and release evidence](analytics-review-20261212.md#december-13-per-unit-shipping)

## Voided postage and review dismissal

**Reproduced on the staged candidate.** With two voided $61 labels and $122 already deducted, the staff detail returned no reason and an actionable review version. Ordinary dismissal could clear the flag despite the seller refund hold.

**Local correction.** The staged refund migration now checks for any voided box with positive postage or a recorded reversal. The same test protects version issuance and explains the hold. A voided order or a missing shipping rate plus prior deduction activity also keeps the review open. This fallback is deliberately conservative. After shipping data removal an ordinary paid shipment can require investigation if the order is flagged for another reason. Do not infer that money is owed from this signal.

Both PostgreSQL 17 histories exercised the two-box order, direct dismissal refusal, staff detail mapping, partial void alongside a purchased sibling and removal of package records by clearing the rate. The latter reproduces the cleanup trigger, not the entire account deletion flow. No new role grant, tracking retention or payment action.

**Still blocking issuance.** The [evidence comparison](../src/lib/postageReview.ts) runs only in tests. It compares a complete snapshot for one order, matching a carrier credit by label transaction and maker repayment by original transfer, destination and individual reversal. The two equal-price boxes use real fixture rows and simulated receipts. Unknown, pending, denied and failed outcomes stay separate. Duplicate or unrelated evidence, split amounts, currency mismatches and destination changes require investigation. A match alone never clears an order.

Before activation, verify provider records independently and preserve minimal financial evidence separately from tracking. Bind each confirmed credit and reimbursement to a single deduction across orders, handle duplicates and corrections durably, and require an audited staff action tied to fresh evidence. Decide how to handle partial or denied carrier credits. Prove the remaining transfer balance before any buyer refund. Until then there is no release path for this hold through ordinary staff review.

## Disposable postage evidence rehearsal

The [draft](rls-drafts/postage-evidence.sql) runs only inside the PostgreSQL 17 [label proof](../tools/database-full-chain/prove-label-claims-draft.mjs) with `--with-refunds`. Use a fresh marked database for each history. The draft has no deployment entry. The lab owner simulates verified provider input. The application and staff logins cannot write receipts or access the table directly.

- Existing voids are copied once. Later voids are captured when the package is updated. The evidence row retains order and package keys, timestamps, amount, currency and reference digests. Tracking and address fields remain removable. Digests are linkable financial data. Define retention and order deletion handling before introducing any schema change. The draft restricts deletion of a referenced order.
- The proof removes tracking through the rate cleanup trigger and then records a late pair. Reusing either payment reference across orders fails. Exact retries succeed without creating another row. Two equal charges of $61 remain distinct after cleanup.
- The staff login with an active administrator ID previews one pair. A version binds that administrator, order revision, package and evidence. Two concurrent confirmations produce one audit entry. Rejecting the audit insert rolls back the confirmation. Acknowledgment leaves the order hold and refund restrictions in place.

- A second otherwise valid pair with different IDs challenges the original. A trusted caller can also flag a changed credit or repayment by its original reference. A challenge preserves the first reason, timestamp and any prior audit, prevents stale acknowledgment, and survives replay of the old pair. Unbound evidence and malformed inputs still fail without changing the row. The rehearsal has no path to clear a challenge.

The [transfer check](../src/lib/postageTransfers.ts) compares simulated original transfer, individual deduction and reimbursement records with expected identities. The two-box proof uses the actual responses from its simulated reversal client. Reimbursement IDs, metadata, timestamps, account and balance records are fixtures. The check assumes reimbursements are separate platform transfers with no source charge. It establishes neither available funds nor the absence of additional payments.

Outstanding work includes authenticated provider reads using independently stored IDs, reconciliation of additional transactions and carrier credits, a trusted writer with narrower privileges than the lab owner, staff session and PIN enforcement, and resolution of disputed records. Persisting a verified change requires calling the challenge routine explicitly and committing the outcome, including on conflict. A provider timeout alone cannot establish that money moved or was reversed. Never treat a recorded pair as a settlement decision. Review role provisioning, grant inventory, rollback, retention and the full account deletion path before proposing a migration.

## Read-only provider rehearsal

The [pair reader](../src/lib/postageProvider.ts) is exercised only with injected test clients. It has no route, scheduled job, credentials of its own or permission to record evidence. The [Shippo refund resource](https://docs.goshippo.com/api-reference/refunds/retrieve-a-refund) supplies identity, mode and status. Success without an independently posted billing credit returns `needs_billing`. A quoted price or even the original purchase price cannot establish the value credited. The assumed billing entry format is an internal proposal. No authenticated billing source has been connected. The reader conservatively accepts only 32-character lowercase hexadecimal Shippo IDs pending provider validation.

A complete observation uses one Shippo GET and three Stripe reads for the original transfer, the [specific reversal](https://docs.stripe.com/api/transfer_reversals/retrieve) and the reimbursement. It verifies the Stripe object references against expected IDs. Retrieval failures are inconclusive. A conflict requires review and must never trigger an automatic payment, challenge or refund. This reader checks one box only. Compare the complete order and enforce database uniqueness across orders before using results. Two equally priced boxes in the test reject swapped references and a reused billing entry.

Before production, establish authenticated billing provenance, account scope, persisted retrieval keys, correction handling and retention after tracking cleanup. A digest cannot reconstruct a provider lookup ID. Bound and deduplicate background work across an order. Avoid payment reads on checkout or page rendering. No production staff resolution or money movement is enabled.

## Late evidence after tracking cleanup

The disposable rehearsal accepts incoming label transaction and deduction references together. It matches their digests to one package and checks the original order charge and transfer against the digests captured at void time. The owner-only lookup returns order and package IDs, charge and transfer IDs, cents and currency. Both application logins are denied. A mismatched sibling or challenged pair returns no row. The writer repeats the lookup under the order lock. The Shippo refund, billing entry and reimbursement each have an independent uniqueness check. An already matched pair presented with a changed refund ID requires investigation even if the other references agree.

The partial-void fixture clears the shipping rate, verifies both tracking rows disappeared, then uses the lookup and simulated provider reader for a $7.25 credit. The simulated provider check now feeds the database writer directly. A missing billing entry, wrong order or provider outage causes no write. The writer requires the verified charge ID and compares its digest with the original under the order lock. A null or mismatched charge fails. The test drops the response after the first successful write. Repeating the same check returns replay and leaves a single receipt. A later credit challenge prevents the earlier staff preview from being confirmed. Ordinary refunds remain held.

This handles supplied references only. There is no automated discovery from stored digests. The fixture supplies trusted incoming IDs, original destination and test mode. No production ingestion, new runtime grant, tracking retention or release change. Verify the source and association of these inputs before considering rollout.

## Account deletion with package evidence

The PostgreSQL 17 rehearsal calls the real account deletion blocker and local anonymization services with separate application and account-deletion Prisma clients. A delivered order older than 180 days still blocks both participants while its shipping review is open. The transaction rechecks the blocker even when invoked directly. The refused attempt leaves both packages in place and the local job in a retryable failed state.

The disposable fixture uses the isolated staff login to void the first package, acknowledge a simulated receipt pair and close the resulting review. The owner advances only the retry schedule after the blocked deletion. Maker deletion removes tracking and package rows while keeping the buyer's address and the buyer's packages at another shop. The buyer retry clears the address and those other packages. Both identities are anonymized, unrelated users remain intact, the local job completes, and repeat deletion returns already deleted. The original void can still be matched using both incoming financial references.

This proves a narrow database path only. Unresolved or unrelated reviews can still prevent account deletion indefinitely. Keep per-unit issuance blocked. The fixture uses an in-memory lock, no linked Stripe account, no external media and no Clerk call. External deletion, distributed lock behavior, provider failures and retention policy remain separate checks.

## Closing a postage-only hold in the disposable lab

The wrapper calls the staged package void function under the same staff and order locks. It marks the resulting order version only when the review was previously clear or came from an unchanged earlier wrapped void. Historical rows have no marker. A separate active administrator confirmation binds the current order and all acknowledged receipts. Missing or challenged evidence, unrelated order updates, payment conflicts and pre-existing unmarked reviews require investigation. An additional void blocks the old preview. A failed audit insert rolls back closure. A subsequent verified challenge raises the review flag again.

Closing this review never resets deduction history. The seller refund preflight still returns LABEL_BLOCKED. The fixture exercises a delivered order older than 180 days with one void and one purchased sibling. The provider writer remains simulated. The account deletion retry succeeds after closure. This does not establish refund eligibility or prove that the remaining transfer covers a refund.

The draft uses one random review ID per order. An update while flagged invalidates it. The package void wrapper can issue a new ID after a second void under the same lock. Individual receipt previews still use xmin for short-lived concurrency checks. Before release, measure trigger overhead, handle historical and mixed holds, verify authenticated provider provenance, validate the staff interface with real sessions and review grants. No protected release files changed.

## Repayment reversals after closure

The panel shows changed carrier credit, conflicting receipt references and the highest verified cumulative amount reversed on each maker repayment. The original label price stays separate. The writer preserves all three flags independently and rejects a negative, missing, zero or excessive reversal amount. In the archived-order test, a one-cent partial reversal progresses to a full $7.25 reversal and a carrier credit discrepancy. Replaying the earlier one-cent snapshot leaves both issues intact. No raw payment references appear in the panel. These amounts describe historical reversals and cannot establish a current balance due. Keep the review open until corrections can be independently verified.

The isolated recheck takes one package and trusted payment references. It retrieves the original transfer, label deduction and repayment through simulated Stripe readers. It needs no carrier lookup, refund ID, address or tracking row. The ordinary receipt path still requires the independent carrier credit. A partial or full reversal must match the original charge, order, deduction, destination, amount, mode and repayment. Only then does the recheck submit the repayment reference for comparison with the stored receipt digest. Inconsistent evidence or provider failure cannot trigger a challenge. An uncertain write requires a retry with the same references.

The PostgreSQL fixture rechecks a one-cent reversal after closure and both account deletions. A different package ID fails. The matching receipt reopens as challenged and the previous closure cannot be reused. Replay preserves the single closure audit, leaves the other order alone and does not restore tracking or buyer data. No payment is issued. This rehearsal does not establish automatic delivery of changes. Before release verify authenticated payment event delivery, retained reference availability, retries and a staff resolution path for confirmed reversals.

## Comparing corrective repayments

The standalone reader accepts a trusted inventory of the order's voided packages and intended corrections. For each affected package it compares a single reversal of the original repayment and one replacement for exactly the reversed amount. It rechecks the original destination, charge, deduction, transfer identities, ordering, test mode and unique balance records. A one-cent reversal of a $7.25 repayment calls for evidence of a one-cent correction. Split reversals, split corrections, another reversal on the correction, reused references and mismatches remain unresolved. The proposed correction metadata is synthetic. It cannot serve as the source of the expected IDs.

The reader fetches the original once, then two reads per package and two more per correction. It refuses malformed or duplicated links before fetching, processes one package at a time, caps the inventory at 100 and allocates a shared ten-second budget with no automatic retries. A timeout discards the entire result. Keep this off checkout and page rendering. Tests use simulated payment responses only.

The reader returns package IDs and compared cents without writing anything. The disposable lab can pass the verified snapshot to an owner-only writer. The writer locks the order and compares every recorded void with the supplied package set, original payment, label deduction, repayment and latest reversed amount. A mismatch rolls back the whole operation. The lab stores the correction and repayment reversal as digests, the historical amount and the comparison time. A forced-RLS reference table reserves each deduction, repayment, corrective transfer and repayment reversal across postage records. Neither application nor staff logins can read the table or invoke the writer. This adds a draft table only. Neither the migration catalog nor production privileges changed.

Both database histories exercised a $2.50 correction among two $61 labels. An extra package rejected the snapshot after the tentative write without leaving reserved references. Two independent sessions returned one recording and one replay. A changed correction could not overwrite the record. Cross-order reuse failed for both corrective references and for a correction supplied as an ordinary repayment. The archived fixture compared one cent, then recorded a larger reversal and a separate credit issue. The original comparison remained visible, the stale request failed and the review stayed open. The panel shows historical amounts only. It cannot establish a balance owed.

Before release verify authoritative inventory, event delivery, provider account and environment, retention, cross-system ID use outside postage and access controls for any future writer. Test multiple successive corrections and reversals of corrective transfers before supporting them. The current rehearsal accepts one correction per package, never initiates a payment and cannot release a challenged review. A lost response must be checked against the same evidence before retry. A later mismatch requires investigation.

## Staff interface rehearsal

The order page and submission require both NODE_ENV=test and POSTAGE_REHEARSAL=1. Production mode makes no draft query and rejects direct submissions. The server action checks the administrator role and session PIN again, rate limits the actor, validates the decision and requires confirmation. The isolated staff connection reads a bounded projection of the voids. The panel reads at most 100 receipts per page, up to the same 4,950-package bound as the order readers. Count and selection share the order lock. Ordinals match the staff tracking list where packages remain. Archived receipts follow in parcel ID order with numbering across pages. The displayed positions can change after cleanup or a new void. Actions still use the parcel ID, evidence version and receipt digests.

The final page alone can show the close control. The existing database decision checks every receipt again under lock. An earlier or later outstanding receipt blocks closure. Missing, malformed or oversized results cannot authorize a change. The separate provider correction reader still requires a complete inventory of at most 100 labels. Do not split that comparison into pages or treat staff pagination as provider readiness.

With both test switches enabled, the package void form calls the draft wrapper. With either switch absent it still uses the existing package void function. Single-label orders retain their original path. The PostgreSQL 17 rehearsal executes the void, acknowledgement and close server actions through the staff connection. It uses a fresh signing key, the real PIN cookie verifier and simulated Clerk identity, cookie transport, rate limiter and cache invalidation. Changing the session before any of the three steps prevented that change. The original session completed the review once. Reusing a receipt preview failed. The flagged queue, order list and order detail were invalidated on closure. Staff closure still leaves seller refunds blocked.

An isolated headless Chrome check rendered the React component with synthetic data and a simulated submission handler. It checked that pending and challenged rows offered no submission, unchecked confirmations could not submit, pending saves blocked duplicate clicks and a new receipt version reset the confirmation. This check did not exercise a signed-in Next.js page or a provider.

In the disposable rehearsal, acknowledging a receipt requires entering the carrier billing credit ID and the maker repayment transfer ID from independent records. The browser trims surrounding whitespace and hashes the case-sensitive values with SHA-256 before submission. The two inputs have no form names. The database compares both hashes under the existing order and receipt locks. With two $61 packages, swapping either or both references failed, as did a version-only acknowledgement. The audit entry contains the package ID, preview version and amount. An isolated Chrome check inspected the simulated submission and found only the expected hashes and decision fields alongside the confirmation, with no raw IDs.

This comparison catches transcription and package selection errors. It cannot establish provider authenticity, prove settlement or recover missing references. Before activation, verify independent receipt access and authenticated ingestion, exercise the complete workflow in a protected test environment with real session transport, verify cache refresh and review late challenges and mixed holds. The draft wrapper is unavailable to the production form.

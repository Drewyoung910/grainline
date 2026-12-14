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

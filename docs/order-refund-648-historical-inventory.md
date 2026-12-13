# Audit #648 historical refund inventory

Version 2 is a local candidate for a restricted read-only inspection. It has not run against production. No output authorizes a refund, a retry, a stock adjustment, a ledger write or a Case closure. A successful run means the queries completed and the result passed validation.

## Reading the report

Start with `amountSummary`. It covers local orders with a payment timestamp. A payment without a local order is invisible here. Each paid order appears in exactly one of the following buckets.

| Field | Meaning |
| --- | --- |
| `missing_subtotal` | The stored item subtotal is zero or negative. This takes precedence over a missing checkout total. |
| `missing_total` | The subtotal is positive and the stored charge total is absent. This can occur on older orders. |
| `amount_conflicts` | The stored charge differs from the subtotal plus shipping, gift wrapping and tax. |
| `matching_totals` | The two stored amounts agree. This is an internal comparison only. |

Other counts overlap. Count each order once per signal even if it has multiple refunds or deliveries.

- `active_seller_claims`, `active_blocked_claims` and `active_case_claims` separate seller, ineligible checkout and staff refund work. Case counts require a linked refund claim on that order in a pending, recorded or reconciliation state.
- `active_missing_subtotal`, `active_missing_total` and `conflict_active_claims` show active work in the first three buckets. `claim_amount_conflicts` checks a separate question when there is a positive subtotal. Does the full refund scope agree with the order components, or is a Case claim outside its permitted amount? This includes unknown sources and malformed scopes.
- `confirmed_active_claims` counts open claims with a confirmed provider effect decision for the same order, claim, generation and scope. `case_recorded_unfinished` counts linked Case refunds still in the recorded state. Either can represent normal work in flight. Check again before diagnosing an interruption.
- `outstanding_blocked` uses the durable requirement and recording timestamps. `missing_review_marker` counts outstanding orders missing the flag or expected review text. Never use that text alone to decide eligibility.
- `unmatched_success_orders` counts orders with an individual success event lacking a matching local receipt. An external refund, an incomplete write, a later reversal or a multi-refund receipt may require review. A matching receipt by itself says nothing about settlement.

`claimSummary` groups current seller and blocked checkout claim records, including unexpected sources, independent of the paid-order filter. Source problems and local recording take precedence. The event window begins five minutes before provider authorization and uses local arrival time. `REVIEW_INDIVIDUAL_SUCCESS` requires a successful individual charge-refund observation with consistent identity, amount, charge, currency and cumulative total. It cannot identify the initiating claim. `REVIEW_CUMULATIVE_ONLY` means the observed peak equals the components without that corroboration. `REVIEW_EXCESS`, inconsistent amounts and missing charge totals also require inspection. Ignore the retired version 1 instruction to record an existing refund.

`lostClaimSummary` covers observations received during a refund lock on orders now lacking a seller or blocked claim. It checks each nonfailed observation against local receipts by order, individual refund ID, action, event key, amount and currency before grouping. Unidentified charge snapshots stay visible. A Case pointer here can require further inspection. Any nonzero result stops automated work.

`component_cents` sums stored components. `provider_peak_cents` sums per-order peaks within that result, including cumulative observations. Neither measures settled refunds. Never combine the result sets or use these small groups in marketplace analytics. Verify original payments, distinct refunds, status changes, reversals and local writes privately before proposing any correction.

## Operator boundary

Use only the separately authorized [protected workflow](../.github/workflows/order-refund-648-historical-inventory-production.yml) on reviewed main with its required CI and source hashes. The [runner](../scripts/order-refund-648-production-inventory.mjs) checks the owner login, unfiltered visibility and exact completed ledger entries for `20261015020000_repair_immutable_order_refund_recording` and `20261015030000_preserve_blocked_checkout_refund_witness`. The [three queries](../scripts/order-refund-648-production-inventory.sql) share a repeatable-read, read-only transaction with a 30-second timeout per statement, a five-second lock timeout and a 60-second idle timeout.

Check artifact audience before authorizing a run. Even a single-order total can be sensitive. The private workflow artifact expires in 30 days. The runner creates a new owner-readable JSON file, validates fixed labels, counts, flags and the paid partition, and prints no results. Never copy identifiers or raw payment data into logs, artifacts or the general report. Failure or a timeout means unknown coverage. No provider calls or database writes occur here.

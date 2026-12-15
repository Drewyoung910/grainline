# Refund retry guard, December 14

App-only candidate based on `545ce55c9`. No migration, permission, provider configuration or production change. Keep separate from the draft inspection protocol.

## Reproductions

- Two partial refunds on one payment covered the amount under review. The previous app treated both as irrelevant because their amounts differed from the claim. On a lost-reply retry it attempted an additional create in seller, blocked checkout and Case flows. This happened under the 470-migration schema and again under the 471-migration candidate with the draft hold already present.
- The administrator action verified the existing refund and then issued another lookup during recording. With an empty second result it attempted a create for both seller and blocked checkout and left the original ID unsaved.

The disposable PostgreSQL 17 replays used runtime connections and synthetic provider responses. They show attempted calls only. They give no evidence of actual duplicate payments. The fixed runs made zero extra create attempts across those eight cases. Both staff replays recorded the original ID after one lookup. Fifteen ordinary results including evidence digests matched the base byte for byte.

## Scope

The [shared scan](../src/lib/refundProviderScan.ts) checks all pages up to the existing limit. Conflicting, incomplete or otherwise potentially effective adjustments require review regardless of age or amount. A separate clean failed or canceled attempt may be ignored unless the existing same-amount window applies. A conflict does not mean Stripe rejected the payment. The [staff action](../src/app/admin/orders/%5Bid%5D/refundReconciliationActions.ts) uses the exact inspected evidence when recording an existing effect. Only a retry decision can enter the create path. Existing timing, identity, stock and accounting checks remain.

The original scan failed 72 of 78 initial cases. The old staff action failed four of six checks. The seller route also gave an incorrect rejection message. The corrected branch passed 498 refund and reconciliation tests plus 13 historical release checks, targeted lint and TypeScript. Three historical tests fail with every migration visible on both base and candidate. The historical checks passed in an isolated copy through the reviewed September 5 17:00 prefix, holding out the September 1 16:10 correction as in CI. No release checks were changed to bypass a failure.

## Remaining limits

This patch cannot persist a conflict across worker crashes or a later empty provider response. It cannot fence old workers, prevent a concurrent external refund or establish settlement. Before release verify the exact app build, provider test-mode receipts, eligible prior sessions, drain and rollback compatibility. Keep ambiguous payments under manual review. Do not deploy the experimental schema or assume a database hold alone protects older apps.

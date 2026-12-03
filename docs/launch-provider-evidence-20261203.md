# Launch Provider Evidence — December 3, 2026

This is a bounded evidence record for exact repository commit
`83e20c0ff13c4c88445fa274a605bb3e41de61e4`. It records only what the
provider calls proved. It is not deployment evidence, Production database
evidence, legal approval, or launch authorization.

## Completed proofs

| Surface | Result | Scope |
| --- | --- | --- |
| Shippo checkout quote | Passed | A test-mode Shipment returned 11 usable USD rates from 2 carriers. No Transaction was created, no label was purchased, and the application database was not touched. |
| Cloudflare R2 upload | Passed | Bucket access, processed-image metadata, direct-upload signature validation, public object reads, blocked public bucket listing, and cleanup all passed. Both synthetic objects were deleted. |

The sanitized artifacts are retained outside Git with owner-only permissions:

- `/Users/drewyoung/grainline-rollout-evidence/shippo-quote-test-mode-83e20c0ff13c4c88445fa274a605bb3e41de61e4.json`
  - SHA-256: `961865c9564b4fc9139d32858ef1aced3317504ac6ecea61593ac7246a6b102d`
- `/Users/drewyoung/grainline-rollout-evidence/r2-upload-smoke-83e20c0ff13c4c88445fa274a605bb3e41de61e4.json`
  - SHA-256: `d7c7f47deee257feb2f2b5c05e52ea7809967d6cda89a6fe7e169c5838551428`

## Gates that remain open

- `thegrainline.com` still resolves to Production deployment
  `dpl_D41pp3BRPSzjARNEp12V5Y8SSu6K`, created November 28. The retained launch
  snapshot identifies that deployment as commit
  `048b56a0800ca34d145e69a8b2c70a4acb2e6db4`, so the merged exact-main commit
  assessed here is not deployed. No deployment or alias change was made.
- Sentry cron and alert proof remains blocked. The configured token returned
  HTTP 403 for the read-only organization inventory, so it cannot establish
  the organization/project slugs or read monitor and alert configuration. Use
  a monitor-read credential or retain equivalent dashboard exports, then prove
  actual notification delivery separately.
- Stripe live webhook and payout-hold proofs were not run. The local secret is
  test mode, while those scripts deliberately require live read-only evidence.
- Stripe money-movement and buyer-deletion replay proofs were not run. The
  available `DATABASE_URL` is a pooled Neon database, not an independently
  attested staging/local target; the proof scripts require a non-Production
  database because they create synthetic evidence rows.
- The Shippo result is quote-only. It does not prove label purchase, label-cost
  accounting, webhook delivery, or clawback behavior.
- The R2 result does not replace dashboard evidence for CORS, custom-domain,
  access-policy, or maximum-object-size settings.
- Attorney, accountant, insurance, tax, INFORM, DMCA, provider-DPA, backup,
  MFA/recovery, and final authenticated-browser evidence remain separate gates.

## Safety boundary

No Production migration, deployment, database write, Stripe charge/refund,
Shippo label purchase, provider configuration change, or credential change
occurred. The only provider writes were one Shippo test-mode Shipment and two
synthetic R2 objects; the R2 objects were verified and deleted by the proof.

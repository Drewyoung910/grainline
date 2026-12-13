# Seller setup and delivery review · December 12, 2026

Local candidate on `codex/delivery-main-839-20261212`, based on `cb6e41ef354c18c09bf03ff4e6dab9e4e176b5aa`. Keep this work separate from the app and privacy branch. No live migration, deployment, merge or provider change occurred in this review.

## Why this branch exists

The earlier delivery candidate `cd8f2029d` expected the compatible app to descend from `a087f4e1e`. The package validation and authenticated completion patches landed as `ca12f15fd` and `168cc53bb` in [#838](https://github.com/Drewyoung910/grainline/pull/838). Their stable patch IDs match `63829e804` and `a087f4e1e` respectively. Every affected file is identical between the original compatible tip and each of the two main merges reviewed. The original commits have divergent ancestry on main.

The old gate rejected a replay with #838 as the application and #839 as the later commit. Git graph comparisons were real, while GitHub workflow status and API responses were simulated. The corrected minimum is #838's merge `650add4896defb703f8f65be22d25198b7f97bb3`. Repeating the check accepted that pair and rejected the #837 merge, the package-only commit and the original divergent branch. This proves the ancestry check only. The later commit in that test has no delivery migration. No deployment was verified.

Use this branch's delivery patch once. Do not stack the old delivery draft, the earlier #811 migration or the original intermediate commits on top. The combined review preserves main's unrelated terms-redirect and buyer-case test assertions. The delivery migration matches `cd8f2029d` byte for byte. Its SHA-256 is `1184f7b3578b8301ba06d0a6dfe55f17aa125acae3ee2e31b5faea2f6fa4284a`.

## Database and product impact

- One new runtime function reads delivery setup for the signed-in shop. The owner summary and completion functions change in place. No table grants or RLS policies change. The existing trust boundary is the application-supplied transaction identity.
- The setup summary excludes archived listings. A draft can satisfy the listing step without becoming public. Setup distinguishes pickup, a configured flat rate including zero, and calculated shipping with a usable origin and package dimensions. This cannot predict a particular carrier quote. Keep delivery setup distinct from sale eligibility in reports.
- Refreshes check the expected seller before mirroring a Stripe result. Link creation checks the account binding again. A provider request and a database write cannot be made atomic by these checks. Verify test-mode reconnects, timeouts and a second tab unlinking during setup before promotion.

## Verification

- The original workflow failed the new positive tests. The correction passed 58 focused tests. A separate linked run had 490 passes and one CI-only skip. The skipped grant test passed separately with synthetic roles on local PostgreSQL 17. The full 471-migration PostgreSQL 17 behavior suite also passed, including the owner, foreign, missing and banned actor checks, package overrides, refund states and unlisted drafts. Selections overlap.
- TypeScript, lint and the isolated optimized build passed with test-only provider values. This base still reports the cart effect dependency warning. The companion app branch has the cart fix. Do not overwrite it during reconciliation.
- A separate blank PostgreSQL 17 fixture used 466 real predecessor migrations including the refund correction. Its starting inspector found seven routines and five pending migrations. Both grant audits passed, covering 679 then 680 functions. Local Prisma applied just `20261212030000_correct_seller_delivery_readiness`. Both postflight and a fresh preflight found 467 applied migrations, eight expected routines and the same four held migrations. No additional apply ran.
- Because the Clerk migration was held, the local fixture used the preceding staff setup from `18d25e9d7` and a synthetic role marker. The inspector used the local owner and current numeric guard checksum. The two restricted logins in the fixture matched all 81 app and 25 staff function bodies and execute checks. The fixture verified its actual local database name before adapting that field for the production-only comparison. This did not test hosted identity or TLS. Keep these test substitutions out of production.
- The four held migrations cover pending-order case eligibility, featured listing eligibility, the seller payout ledger and Clerk lifecycle sync. The resulting local database had 50 tables with forced RLS out of 71. The full and staged schemas differ. Neither figure establishes production posture.

## Release sequence and outstanding checks

1. Verify the exact main revision, pending ledger and current release evidence. Finish the seller refund queue workflow first. This branch replaces that workflow and cannot safely precede its completion.
2. Verify a deployed, compatible main app with authenticated seller completion, the reviewed shipping changes and no dependency on the new functions. Verify the actual Vercel source revision against the reviewed commit independently. The public marker can fall back to a build variable. Check aliases, deployment ID and predecessor traffic drain.
3. Reconcile this patch against current main, rerun exact hosted CI and obtain independent review. The workflow requires successful push checks and a prior compatible application. Require separate explicit authorization for each merge, deployment and production database operation.
4. Only after the protected database postflight, grant audit and unchanged held set are verified can a new consumer be promoted. Retain the compatible pre-delivery app for rollback. Stop on an ambiguous ledger. Preserve applied migration bytes and use a reviewed forward correction for schema changes.

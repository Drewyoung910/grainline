# Seller setup and delivery review · December 12, 2026

## Combined local candidate · December 14

This candidate is based on `29f4e0638` with the delivery changes reviewed from `c1c45dbb1`. It supersedes the eleven-file integration hold for these two revisions only. Do not apply either delivery patch again. Prior branch evidence follows below.

- The initial combined run found a stale workflow checksum. The workflow now verifies the same `8b92b90d` migration as the inspector. SQL is byte-identical to the delivery candidate. The earlier checksum would have stopped the release before an apply.
- Connect checks the provider account and current seller, then reads the binding again immediately before requesting an onboarding link. An outage or changed seller, account or unsupported version stops issuance. This narrows the race window. The remote call and database read are separate operations.
- The dashboard and wizard read the owner projection. The wizard retains the review branch’s draft labels, status failure handling and server refresh. A missing package blocks completion while Workshop remains accessible. The build check requires the delivery functions and retains the featured listing and package checks.
- First combined tests also exposed a missing second binding read and a temporary copy without Git ancestry. The final temporary copy used the real review commit ancestry. Of 1,413 selected checks, 1,412 passed with one service-only skip. That grant check passed separately with disposable local roles. Project TypeScript and scoped lint passed. Four ignored release scripts passed Node syntax checks.
- The 471-migration PostgreSQL 17 behavior suite and separate marketplace scale proof passed locally, with the two historical role convergence retries in the chain. Owner comparison was enabled and four concurrent reads agreed. Stripe and carrier tests used fixtures.
- No hosted CI, real provider exercise, production inspection, deployment or production migration. Rehearse the exact partial ledger, grants and restart again before release. Keep the refund correction first. Confirm the prior compatible deployment from Vercel metadata independently of the HTML marker. This workflow replaces the predecessor workflow. The new app requires database postflight before promotion.

## Original delivery candidate

Local candidate on `codex/delivery-main-839-20261212`, based on `cb6e41ef354c18c09bf03ff4e6dab9e4e176b5aa`. Keep this work separate from the app and privacy branch. No live migration, deployment, merge or provider change occurred in this review.

## Why this branch exists

The earlier delivery candidate `cd8f2029d` expected the compatible app to descend from `a087f4e1e`. The package validation and authenticated completion patches landed as `ca12f15fd` and `168cc53bb` in [#838](https://github.com/Drewyoung910/grainline/pull/838). Their stable patch IDs match `63829e804` and `a087f4e1e` respectively. Every affected file is identical between the original compatible tip and each of the two main merges reviewed. The original commits have divergent ancestry on main.

The old gate rejected a replay with #838 as the application and #839 as the later commit. Git graph comparisons were real, while GitHub workflow status and API responses were simulated. The corrected minimum is #838's merge `650add4896defb703f8f65be22d25198b7f97bb3`. Repeating the check accepted that pair and rejected the #837 merge, the package-only commit and the original divergent branch. This proves the ancestry check only. The later commit in that test has no delivery migration. No deployment was verified.

Use this branch's delivery patch once. Do not stack the old delivery draft, the earlier #811 migration or the original intermediate commits on top. The combined review preserves main's unrelated terms-redirect and buyer-case test assertions. The December 14 revision aligns calculated package limits with checkout. Its SHA-256 is `8b92b90d25a399c3bfdc02e4cb3ff0b34f274a9b6bf1cb9eb7e1874360086469`. The earlier staged and build evidence below applies to `2a1fe9a50`. Repeat those gates before release. Do not replace an applied migration if a predecessor has been deployed.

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

## December 14 package limits

Checkout rejects calculated shipping for one unit weighing over 500,000 grams or measuring over 1,000 cm on any axis. The earlier draft treated every positive finite size as eligible. The revised owner check covers listing overrides and shop defaults, including the no-active-listing path. Pickup and a valid flat price remain sufficient. No table, grant, role or policy changes relative to the previous draft.

The 471-migration PostgreSQL 17 suite passed, including the owner read and onboarding completion. The separate staff report passed on the same migration set with owner comparison enabled. Nineteen focused tests passed. The local proof uses synthetic records only. The previous staged rehearsal, hosted CI, protected release checks and provider acceptance remain separate gates. Recheck the migration ledger before applying this candidate.

## December 14 combined delivery and shipping rehearsal

The delivery candidate at `3fc2fda2f` added one migration to the shipping source inventory. The package release and SQL signature tests failed on the old 470-source digest. Excluding just the reviewed delivery migration reproduced that digest exactly. The shipping gate now pins all 471 sources and requires the refund queue and delivery corrections independently before the Case step. No migration SQL changed.

The delivery inspector also checks the onboarding result columns and rejects extra direct execute grants or a runtime grant option on seller setup functions, including on restart. The disposable PostgreSQL 17 run used the earlier staff bootstrap and synthetic marker described above. The first attempt used a nonstandard loopback port, which the audit rejected. The successful rehearsal used port 5432 with the loopback audit flag, local owner and current numeric guard checksum.

- With four unrelated migrations held, the inspector saw 466 applied and seven routines. Prisma applied only the delivery correction. Postflight saw 467 applied and eight routines. Grant audits passed for 679 functions before and 680 after. The restart inspection and grant audit left the entire ledger unchanged.
- On the disposable successor the inspector rejected an extra role, runtime grant option, staff execution, missing runtime execution, zero applied steps and an unfinished ledger entry. The zero-step and unfinished checks were run consecutively, clearing the finish time after setting the step count to zero.
- In a fresh marked PostgreSQL 17 lab, `prove-label-claims-draft.mjs --held --with-refunds` passed starting from 467 applied migrations. This exercised the Case, package, refund and paid-cart sequence, concurrent label claims, interrupted purchases, mixed labels and recovery. The focused test selection passed 104/104 with no skips. Explicit lint of the changed JavaScript files and whitespace checks passed.

These local rehearsals used synthetic data. Hosted CI, production inventory, provider acceptance and the separate release authorizations above remain outstanding. The shipping gate now depends on delivery, so preserve the refund queue → delivery → Case → package → refund lifecycle → paid-cart order when reconciling the workflow stack.

## Refund predecessor and workflow review · December 14

At the last remote check, main was `545ce55c9b8765155efe29bfd6c448ba5264324a`. CI [49325601456](https://github.com/Drewyoung910/grainline/actions/runs/49325601456) and six auxiliary push checks passed there. The [waiting refund run](https://github.com/Drewyoung910/grainline/actions/runs/49056269851) is bound to `cb6e41ef354c18c09bf03ff4e6dab9e4e176b5aa`. Its apply job had no executed steps in the observed run. Approval cannot make that SHA equal the observed main. This says nothing about the live ledger or other runs.

Before replacing the refund workflow at the same path with delivery, separately authorize handling the stale run, inspect the actual ledger and confirm the refund correction on a freshly reviewed main. Recheck ancestry, deployed app provenance and predecessor traffic independently. The main CI above cannot authorize this local candidate. No run was canceled, approved or dispatched here.

Local PostgreSQL 17 rehearsal on the main archive used synthetic data, the earlier staff role provisioner from `18d25e9d7` for the held Clerk change, and local-only database settings. The refund inspector and Prisma advanced 465 applied migrations to 466, applying only `20261212020000` with four later migrations held. The grant check covered 679 functions and 71 tables before, after and on retry. Retry preserved the ledger. The combined 471-migration inventory then recognized the pending delivery step with seven predecessor routines. Twelve refund tests passed. This exercised the database sequence separately from hosted environment approvals.

The local delivery and package workflows now compare the returned CI ID to the requested ID. Delivery also checks the newest push CI ID for this commit, as packages already did. Both workflow tests rejected mismatched IDs after previously accepting them. A newer successful run also disqualifies an older selection. Keep the additional ancestry and executed shipping proof requirements in their respective workflows.

# Recent-work audit fix disposition

Updated 2026-12-08 after the area-by-area audit at reviewed tree `58640ff4c`
(the same tree merged to `main` as `2989f1e18`). This is a recovery record,
not merge or Production authority. Every change below remains an isolated draft
pull request. No pull request was merged, deployed, or applied to Production by
this audit/fix pass.

## Implemented and pushed

| Finding(s) | Draft PR | Exact reviewed head | Result |
|---|---:|---|---|
| RW-01, RW-02 | #811 | `ba24600a4` | Seller publish/onboarding now requires an effective delivery path; the database helper remains private and the stale CI guard now checks the full completion contract. **Hold:** the draft has no protected Production release path for its migration. |
| RW-03 | #813 | `0a379d83a` | A failed Guild-threshold resync cannot trigger an irreversible automatic revocation. |
| RW-05, RW-06, RW-14 | #814 | `e1aca9d4d` | Checkout rollback is awaited, BFCache history is invalidated, receipt provider reads are bounded, and the lookup endpoint is rate-limited. |
| RW-12, RW-13 | #815 | `6f2de2afb` | Embedded maps use cooperative gestures and dispose failed MapLibre instances before fallback. |
| RW-10, RW-11 | #816 | `11cbc1015` | Message length uses code points and review uploads cannot exceed the remaining photo slots. |
| RW-08 | #817 | `7e160b3ab` | Provider-pending refunds are presented as processing instead of issued. |
| RW-18, RW-19 | #818 | `930a595fb` | Blog topics no longer paint one list and swap it after first focus; successful commission posting removes the duplicate guard entry from Back history. |
| RW-07 | #819 | `aa954e878` | Variant lines share one listing-wide stock pool in cart add and anonymous-cart restore. The reviewed query frontier includes the new actor-bound aggregate. |
| RW-16 | #820 | `e5546c559` | Buy Now resume and replacement-session creation wait for established-session rollback to settle. |
| RW-15 | #821 | `29aaef832` | Text fields keep the existing one-pixel, no-halo focus style with a neutral color that clears 3:1 contrast on light site surfaces. |
| RW-17 | #822 | `371336a8c` | The duplicate, silently capped Inventory page redirects to the canonical 30-row paginated Listings stock filter; old links remain useful. |

Focused tests, TypeScript, ESLint and `git diff --check` passed for each change
before push. GitHub's PostgreSQL 17 parity job passed on #811 and #813-#820.
The PostgreSQL 16/application jobs for #811 and #819 initially found stale
source-contract assertions; those guards were corrected and passed locally at
the exact heads above. Their replacement CI runs were still pending when this
record was written.

## Combined integration verification

The ten code-only drafts (#813-#822, excluding migration-bearing #811) were
synthetically merged over current `origin/main` in the order shown in the table
above. Nine merged automatically. #814 and #820 add independent cases at the
same insertion point in `tests/checkout-client-races.test.mjs`, producing one
test-only conflict; their runtime files do not overlap. Keeping both test
blocks resolves it without changing either implementation.

On the resolved combined tree:

- all 24 directly affected test files passed: 254 tests, 0 failures;
- `npx tsc --noEmit --incremental false` passed;
- ESLint reported no errors (one pre-existing cart hook dependency warning and
  one ignored-script warning);
- `git diff --check` passed.

The conflict means #814 and #820 should not be merged independently without
rebasing the later PR and retaining both checkout race test groups. It does not
indicate a runtime incompatibility.

## Deliberately not expanded into code

### RW-09: unavailable-listing review fan-out

The order page can perform up to roughly two fixed-authority calls per
unavailable listing. A proper fix requires a new bounded batch database
authority because the existing eligibility function locks the order and checks
listing-specific state. Replacing that with application inference would weaken
the reviewed authorization contract; adding a new migration and protected
release path for this low-to-medium, maximum-order performance case is not
proportionate during this pass. Keep it visible for the next cohesive Order
authority batch rather than creating one-off RLS machinery.

### RW-20: public release marker

`src/app/layout.tsx` already emits `grainline-release-commit` when either
`VERCEL_GIT_COMMIT_SHA` or `GRAINLINE_RELEASE_COMMIT` is a 40-character SHA.
The live HTML lacked the marker because the deployment environment supplied
neither value. Vercel's current contract makes `VERCEL_GIT_COMMIT_SHA`
available when the project exposes System Environment Variables. The remaining
fix is therefore an explicitly authorized provider-setting change followed by
a new deployment and rendered-HTML verification, not a second code-level
marker implementation.

## Release boundary

### #811 database/application compatibility

The #811 migration is backward-compatible with the currently deployed app: it
adds a `deliveryReady` result column to
`grainline_seller_owner_shop_settings_state(text)`, and the old application
ignores that extra column. The #811 application is not compatible with the old
database: its row validator requires `deliveryReady` to be a boolean and will
reject the predecessor function result.

Therefore the database migration must be applied before the compatible app is
deployed. The draft currently has no workflow or catalog entry that can apply
`20261208010000_correct_seller_delivery_readiness`; it only teaches older
release paths to hold that migration as an unrelated pending source. #811 must
not merge in that state. Add a reviewed, restart-safe release path without
copying another one-off workflow, then require this order:

1. merge the exact reviewed #811 head to `main` with exact-main CI green while
   preventing its incompatible app build from becoming live;
2. apply and read back only the reviewed delivery-readiness migration;
3. deploy the exact compatible app commit and verify the seller settings and
   onboarding paths against the migrated database.

This is a release-integrity blocker, not evidence of a defect in the migration
transaction itself.

Green CI is review evidence only. Merge order must be re-evaluated against the
then-current `main`, overlapping files, and exact heads. Merging, deploying,
changing Vercel settings, or applying a Production migration each remains a
separate explicit decision.

# Recent-work audit fix disposition

Updated 2026-12-08 after the area-by-area audit at reviewed tree `58640ff4c`
(the same tree merged to `main` as `2989f1e18`). This is a recovery record,
not merge or Production authority. Every change below remains an isolated draft
pull request. No pull request was merged, deployed, or applied to Production by
this audit/fix pass.

## Implemented and pushed

| Finding(s) | Draft PR | Exact reviewed head | Result |
|---|---:|---|---|
| RW-14, RW-16 | #811 | `c6e86f240` | Seller publish/onboarding now requires an effective delivery path; the database helper remains private and the stale CI guard now checks the full completion contract. Historical grant replay isolates the correction before predecessor audits while preserving the staged migration path for its own tests. **Hold:** the draft has no protected Production release path for its migration. |
| RW-01 | #813 | `0a379d83a` | A failed Guild-threshold resync cannot trigger an irreversible automatic revocation. |
| RW-05, RW-06 | #814 | `e1aca9d4d` | Checkout rollback is awaited, BFCache history is invalidated, receipt provider reads are bounded, and the lookup endpoint is rate-limited. |
| RW-12, RW-13 | #815 | `6f2de2afb` | Embedded maps use cooperative gestures and dispose failed MapLibre instances before fallback. |
| RW-10, RW-11 | #816 | `11cbc1015` | Message length uses code points and review uploads cannot exceed the remaining photo slots. |
| RW-08 | #817 | `7e160b3ab` | Provider-pending refunds are presented as processing instead of issued. |
| RW-18, RW-19 | #818 | `930a595fb` | Blog topics no longer paint one list and swap it after first focus; successful commission posting removes the duplicate guard entry from Back history. |
| RW-07, integration follow-ups | #819 | `ad789beef` | Variant lines share one listing-wide stock pool in cart add, cart update, and anonymous-cart restore. The reviewed query frontier includes the new actor-bound aggregate, and stock-error responses preserve the matching line quantity needed by anonymous restore. |
| RW-02 | #820 | `e5546c559` | Buy Now resume and replacement-session creation wait for established-session rollback to settle. |
| RW-15 | #821 | `29aaef832` | Text fields keep the existing one-pixel, no-halo focus style with a neutral color that clears 3:1 contrast on light site surfaces. |
| RW-17 | #822 | `371336a8c` | The duplicate, silently capped Inventory page redirects to the canonical 30-row paginated Listings stock filter; old links remain useful. |

Focused tests, TypeScript, ESLint and `git diff --check` passed for each change
before push. GitHub's PostgreSQL 17 parity job passed on #811 and #813-#820.
The PostgreSQL 16/application jobs for #811 and #819 initially found stale
source-contract assertions; those guards were corrected and passed locally.
The exact-head replacement CI state is recorded below rather than inferred from
an earlier commit.

### Integration findings closed on #819

The first combined review found two gaps that the isolated cart-add tests did
not expose:

1. `CartAddError.stock.lineInCart` was calculated but omitted from the HTTP
   error response. Anonymous-cart restore therefore parsed the missing field as
   zero and could discard a valid anonymous line when the same option already
   existed in the signed-in cart. Commit `b53022404` carries the field through
   the response and pins the response contract in a guard test.
2. The listing-wide stock invariant was enforced on add but not on quantity
   update. A buyer could add two individually valid option lines and then raise
   one line so their combined quantity exceeded listing stock. Checkout still
   rejected the cart later, but the cart itself accepted an impossible state.
   Commit `ad789beef` performs the replacement projection under the existing
   cart lock and rejects an over-stock total.

Both fixes were pushed to draft PR #819. Its exact reviewed head is now
`ad789beef38fbbfc8427933f350aa5f62f4c8733`.

### Exact-head CI snapshot

At the latest read-only refresh on 2026-12-09:

- #811 and #813-#822 were fully green at the exact heads in the table;
- #811's final exact-head CI run `48246693952` passed PostgreSQL 16/application,
  PostgreSQL 17 parity, restored-source checks and the final Production build;
- #819 completed at corrected head
  `ad789beef38fbbfc8427933f350aa5f62f4c8733`;
- #811 initially failed one PostgreSQL 16 source-staging test while PostgreSQL
  17 parity passed. The failing test was
  `actual isolation and restoration scripts preserve source bytes while staging
  the follower catalog`: the new delivery-readiness migration is visible to
  `db-grant-inventory.test.mjs` during a historical predecessor replay. Commit
  `a7159fd6c` added a dedicated isolate/restore pair and an ordering assertion.
  Its next full-chain run then proved a second staging defect: the migration was
  correctly held outside `prisma/migrations`, but
  `seller-delivery-readiness.test.mjs` still read only the original path and
  failed with `ENOENT`. Commit `c6e86f240` exports the held path through the
  workflow environment, teaches the test to consume it, and pins that contract.
  The previously failing access/CI slice now passes locally with 32 passes, and
  the delivery-readiness test passes both normally (4/4) and with the migration
  physically isolated (4/4). Replacement exact-head CI then passed completely.
  Both failures were CI isolation defects on the draft branch, not Production
  database results.

#811 remains blocked independently by its absent protected migration release
path, so a green rerun alone would not make it mergeable.

The existing shared runners are not a safe shortcut for this correction. The
disabled `production-migrations.yml` candidate is bound to a fixed Order
compatible prefix, the privilege runner verifies table-grant transitions, and
the private-table runners require preparation/activation table state. Treating
this SellerProfile function-body correction as any of those release kinds
would weaken their reviewed postflight contracts. The next implementation
should extend a genuinely generic, restart-safe correction runner or add this
correction to the next cohesive SellerProfile correction batch; it should not
copy another one-off workflow merely to make this draft dispatchable.

## Combined integration verification

The ten code-only drafts (#813-#822, excluding migration-bearing #811) were
synthetically merged over current `origin/main` in the order shown in the table
above. Nine merged automatically. #814 and #820 add independent cases at the
same insertion point in `tests/checkout-client-races.test.mjs`, producing one
test-only conflict; their runtime files do not overlap. Keeping both test
blocks resolves it without changing either implementation.

The corrected synthetic integration head is `d78f521cc`. On that resolved
combined tree:

- all 24 directly affected test files passed: 254 tests, 0 failures;
- `npx tsc --noEmit --incremental false` passed;
- ESLint reported no errors (one pre-existing cart hook dependency warning and
  one ignored-script warning);
- `git diff --check` passed.

The direct security review covered every changed runtime file plus the authority
and lifecycle helpers they rely on: rate limiting, buyer checkout receipts,
history-guard release, upload file limits, MapLibre failure cleanup, and all
cart owner/stock projections. No new RLS, payment-authority, privacy, moderation
or cross-user access regression was found after the #819 corrections. The
repository scanner could not be used as corroborating evidence because its
launcher repeatedly rejected a valid non-bare worktree after its own setup
validator accepted the same checkout; no security conclusion relies on that
failed launcher.

The broad repository suite was also run on both the corrected synthetic
integration and the reviewed baseline using the same installed dependencies and
environment:

- reviewed baseline: 7,936 tests, 7,864 passes, 57 failures, 15 skips;
- corrected integration: 7,955 tests, 7,883 passes, 57 failures, 15 skips.

The integration adds 19 passing tests and does not increase the failure count.
The 57 failures reproduce on the baseline in the same historical release-test
families, including Order quote/FORCE, Order zero-direct worker and earlier
sealed-prefix verifiers. None of the ten code-only drafts changes those release
files or workflows. This does not convert the pre-existing full-suite failures
into passes; it demonstrates that they are not regressions introduced by the
reviewed fixes. The directly affected 254-test set and each completed exact-head
CI run remain the positive verification for this patch series.

The conflict means #814 and #820 should not be merged independently without
rebasing the later PR and retaining both checkout race test groups. It does not
indicate a runtime incompatibility.

### Integration-ready merge sequence

A read-only refresh on 2026-12-09 confirmed that remote `main` remains
`2989f1e18879e931bdf6e59b580ba33ea0527215`, every draft head in the table
above is unchanged, all reported checks are complete and green, and GitHub
reports each draft clean against `main`. The current file-overlap graph is
bounded:

- #814 and #819 both change `src/app/cart/page.tsx`, but in separate regions;
  the three-way result combines without conflict and the synthetic integration
  already exercised the combined runtime behavior.
- #814 and #820 both change `tests/checkout-client-races.test.mjs` at the same
  insertion point. This is the only manual conflict in #813-#822. Both groups
  are substantive regression tests and neither may be dropped.
- No other pair among #813-#822 changes the same file.

An automated blob comparison checked all 48 paths owned by exactly one draft,
including intentional deletions: every path in the synthetic integration is
byte-identical to its source draft. The overlap check also confirmed the
combined checkout test file retains all five reviewed cart-invalidation and
Buy Now rollback cases, while the combined cart page retains both the shared
stock fallback and the awaited stale-session cleanup. No draft change was
silently lost during integration.

The least-risk sequence, once merge authority is separately granted, is:

1. Merge the independent code-only drafts #813, #815, #816, #817, #818, #821
   and #822 after one final exact-head/CI refresh. Their relative order is not
   material.
2. Merge #814.
3. Refresh #819 against the new `main`; its cart-page edits should combine
   automatically, but rerun its focused cart tests on the actual combined tree
   before merging it.
4. Rebase #820 onto the resulting `main`, resolve the single test-file conflict
   by retaining both #814's cart invalidation/awaited-rollback tests and #820's
   established Buy Now rollback tests, then rerun the combined checkout slice
   before merging it.

#812 is documentation-only and can be reviewed independently. #811 is not part
of this sequence: even with green CI, its application/database compatibility
requires a database-first protected release path that has not been built or
reviewed. Creating copied per-table release machinery solely to make #811
mergeable would fail the necessity/value test; keep it held for a genuinely
generic restart-safe correction path or the next cohesive SellerProfile
correction batch.

This sequence is a readiness record, not merge authority. If `main`, any head,
or CI changes, recompute the overlap and test evidence before acting.

## Read-only live acceptance follow-up

After the source review, the public Production site was inspected at phone
width without submitting forms or changing state. The homepage, Browse,
listing detail, Commission Room, empty Blog state, maker map, Support and a
maker profile all rendered without horizontal overflow, console-visible page
failure, missing primary controls or an accessibility-tree loss of their core
actions. The mobile listing gallery retained its portrait treatment, the map
exposed both maker markers and zoom controls, and the Commission and Support
flows kept meaningful headings and field labels.

One pre-existing location-presentation inconsistency was reproduced outside
the reviewed recent-work range: Custom-DJ is visibly labeled `Austin, TX`, but
its listing's linked “Ships from” value, its maker-page “More from” section and
the resulting catalog route all target `Cedar Park, TX`. The code combines the
seller's entered city label with a coordinate-derived child-metro link. This is
not evidence of an RLS or privacy regression, and changing the location model
on inference could misstate the maker's actual ship-from locality. Keep it as a
data/taxonomy cleanup: reconcile the seller's displayed city with the assigned
metro, or make the link text explicitly name the browse destination.

## Deliberately not expanded into code

### RW-04: lifecycle status documentation

Closed in draft audit PR #812. The authoritative RLS matrix and Clerk lifecycle
convergence document now distinguish merged dormant source from the unapplied
Production preparation and the still-unwired worker/activation sequence. The
record pins the merged source to `7d18d654c3792e51c6b6a27d929c5ae7ea9b721d`
without claiming that the migration, worker or provider behavior is live.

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

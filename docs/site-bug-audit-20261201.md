# Site bug audit — 2026-12-01

## Scope and boundary

This pass reviewed account-state routing, staff moderation, seller settings,
cart and Buy Now checkout recovery, direct-message attachments, and pending
Order Case eligibility. Work was performed only in the isolated
`codex/site-bug-audit-20261130` checkout. The dirty main checkout was not
modified. No deployment, merge, Production migration, provider change, or
credential change was performed.

The new Case migration is candidate source only and remains unapplied.

## Verified findings fixed

- Deleted accounts that also retain a suspension marker were classified as
  suspended because shared user/seller helpers checked `banned` first. Deleted
  state now has precedence, including shared admin page/layout gates; deleted
  staff reach `/account/deleted`, while suspended staff reach `/banned`.
- Admin review deletion rendered for all staff even though the mutation is
  ADMIN-only. The delete control now has the same role boundary as the action.
- Invalid seller profile/social URLs redirected away from the form and lost
  entered state. Validation now returns the existing ActionForm-compatible
  error shape.
- Turning off `acceptingNewOrders` did not always expire open seller checkout
  sessions when another profile validation failed first. Checkout expiry is
  now scheduled whenever that setting closes.
- New direct-message attachment writes still crossed public upload endpoints.
  Composer, message authority, upload creation/presign/verify, and associated
  tests now reject new message attachments before object creation or object
  reads. Historical attachment reads are preserved.
- Cart rollback treated Stripe `complete` + `unpaid` as generic retry state,
  exposed Cancel, and could repeatedly attempt an impossible expiry. It now
  has a distinct non-payable, non-cancellable processing state.
- The processing race was initially fixed only in resume. Cancel, quantity
  mutation, price refresh, Back, and partial multi-seller checkout recovery now
  all preserve the processing hold and block cart mutation.
- Cart rollback sent every Session in one request although the route caps a
  request at 20. The client now deduplicates, chunks by 20, and conservatively
  aggregates malformed, failed, paid, processing, and restored batches.
- A failed Stripe expiry was treated as proof that the old Session remained
  payable. It is now retry-only because timeout can occur after expiry or race
  payment.
- Cart and Buy Now resume routed `complete` + `unpaid` to receipt-like state.
  Both now withhold client secrets and receipts until Stripe reports `paid`.
- Buy Now terminal recovery depended on later listing orderability and could
  disappear after payment when the listing closed. Paid/processing results now
  use the exact server-held Session, buyer, listing, lock, and payload binding
  before mutable listing gates; open Sessions still require every current
  listing, seller-private-state, and block gate.
- The first terminal implementation compared Stripe `sellerId` metadata to
  itself. That fake independent check was removed. Seller metadata must remain
  structurally valid, while the current authoritative seller is required for
  open (payable) resume.
- PENDING orders could open a Case before their estimated delivery date even
  though product and terms promise eligibility only after that date. The
  additive migration changes only this fence and retains active-label,
  refund, seller-deauthorization, review-needed, and 30-day fences.
- CI initially isolated the Case correction after the first historical staged
  migration deploy. It is now proved and isolated immediately after the
  complete-chain source copy, before any historical deploy, then restored only
  for the final complete-chain rebuild.
- The processed-image logging test mock drifted after upload containment and
  failed the modified suite. Its upload-rules mock now models the retained
  non-message path.
- Exact-head CI exposed a time-dependent full-chain retention fixture: its
  supposedly recent EmailOutbox row used the fixed date 2026-11-01 and became
  retention-eligible on 2026-12-01. The proof now anchors that row to the
  database clock, matching the adjacent newsletter and webhook retention
  proofs.
- Exact-head CI also caught the newly published critical cross-spawn command
  injection advisory (GHSA-ghv9-86vm-4v8m). The compatible transitive lockfile
  entry is updated from 7.0.6 to 7.1.2; no audit exception was added.
- The complete-chain postflight still pinned the predecessor Case-open body as
  the only allowed AdminAuditLog retained-function generation. The preparation
  and activation inspectors now accept only the exact predecessor and reviewed
  Case-correction SHA-256 values, normalize only that sealed body transition
  when comparing preflight to postflight, and continue to reject changes to
  ownership, grants, security mode, configuration, or any unknown body.
- The Case correction is now cataloged as source-only tail after Commission and
  every ancestral private-table activation. It remains excluded from pending
  migrations for those historical releases.
- The PostgreSQL 16 static grant-audit gate still expected eight final-chain
  audit stages after the Case correction added the ninth. It now pins all nine
  and explicitly verifies Case restore, focused proof, deploy, and final audit
  ordering instead of accepting the extra stage by count alone.
- The reusable email-service and service-reference privilege catalogs also
  stopped on the Case correction as an unknown migration tail. Both now admit
  its exact name only as reviewed source; their pending-migration sets remain
  unchanged.
- Staged PostgreSQL 16 source-package checks moved the Case correction out of
  the live migration tree before asserting current repository tails. The
  MakerVerification and reusable privilege checks now read the preserved
  complete source tree; historical deploy isolation remains unchanged.
- A broader calendar-boundary scan found fixed 2099 dates standing in for a
  future saved blog post and a recent Order refund lock. Those proofs now use
  the database clock, so their visibility and retention assertions do not
  silently reverse in 2099.
- Exact-head run `46715905402` cleared PostgreSQL 17 full-chain parity and every
  focused PostgreSQL 16 source package, then failed only six broad-suite source
  text assertions after 6,068 other tests passed. Five assertions assumed
  single-line formatting; the sixth still required the deliberately removed
  private-message attachment normalizer. The contracts are now whitespace
  tolerant, explicitly preserve the paid-versus-processing split, and defer
  attachment containment to its dedicated five-test cutover proof. No runtime
  code changed for this CI repair.

## Validation evidence

- Modified-surface suite: 199 tests passed, 0 failed.
- Focused runtime regression matrix: 64 tests passed, 0 failed.
- Post-format/admin/CI-order regression matrix: 17 tests passed, 0 failed.
- TypeScript: `npx tsc --noEmit` passed.
- ESLint: `npm run lint` passed (with the repository's existing
  `jsx-ast-utils` diagnostic).
- Workflow YAML parsed successfully; `git diff --check` passed.
- The dependency audit passed after the lockfile-only cross-spawn update, with
  no high or critical production or development vulnerabilities.
- Private-table catalog/inspector, complete-chain harness, Case correction,
  saved-blog, and refund-lock regressions passed 68 tests with 0 failures.
- Next 16 webpack production compilation and its TypeScript phase passed.
  Page-data collection then stopped because validation intentionally used
  inert build-time database configuration; no shared or Production database
  was contacted.
- A raw unstaged `npm test` diagnostic completed 7,174 tests with 7,099 passes,
  60 failures, and 15 skips. The migration failures reproduce without this
  Case migration because historical release tests require CI's staged
  migration isolation. The worker failures were local Unix-socket `EPERM`
  failures. Neither class should be weakened in source; actual CI remains the
  authoritative staged-suite/full-chain gate.
- The four repaired broad-suite source-contract files pass 56 tests with 0
  failures. The dedicated private-message attachment cutover proof passes 5
  tests with 0 failures, and targeted ESLint over all four edited test files is
  clean.

## Deliberately deferred

- Direct-message email claiming commits before provider delivery. A provider
  failure or process death can suppress retry for the claim window. Correctly
  closing that P2 requires a durable outbox rather than another in-process
  retry layer. It is deferred under the necessity/value filter; do not disguise
  it with non-durable machinery.
- The Next build still reports existing deprecations for Sentry's config import,
  the `middleware` convention, and Edge Runtime. They are not regressions from
  this pass and should be handled as a separate framework migration.

## Remaining release gates

1. Review the complete diff and run exact-head CI in its real PostgreSQL 16/17
   staged environments.
2. Require the historical staged suite, complete-chain rebuild, auxiliary
   workflows, and production build to pass at the exact candidate commit.
3. Keep the Case migration unapplied until a separately authorized Production
   migration decision.

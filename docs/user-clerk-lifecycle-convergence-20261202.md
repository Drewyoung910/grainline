# User Clerk Lifecycle Convergence

Date: 2026-12-02
Updated December 12, 2026. This branch contains the application conversion
above the separate database preparation at `008b0b26b`. Neither candidate is
authorized for merge, deployment or a Production write.

## Problem

The database is authoritative for whether a Grainline user is banned, but the
Clerk provider call runs after that database commit. Two opposing staff actions
can therefore commit in one order and finish their Clerk calls in the other
order. Retryable side effects alone do not prove that Clerk ends at the latest
committed database state.

## Prepared Source Boundary

Migration `20261202020000_prepare_user_clerk_lifecycle_sync` adds one private
`UserClerkLifecycleSync` row per user with:

- the latest desired banned state and a monotonic desired generation;
- the last provider-applied state and generation;
- the exact source `AdminAuditLog` id;
- one active claim generation, desired state and opaque token; and
- bounded retry timing and sanitized failure text.

The table is policyless `ENABLE` plus `FORCE ROW LEVEL SECURITY`. `PUBLIC`, the
ordinary runtime and the isolated staff runtime have no direct table access.
The ordinary runtime can only enqueue a state that matches the locked current
`User` row, authenticated application context and matching audit evidence for a ban, unban,
undo or repeated unban request. Identity comes from the application transaction.
The separate staff login can enqueue an existing ban for repair, claim and
finish work, and read aggregate backlog health.

The preparation commit leaves `src/lib/userClerkLifecycleSync.ts` dormant.
This worker branch imports it from staff and cron paths. It requires the
database preparation before deployment. Its build checks the exact bodies
and required execution rights for two application and five staff functions.
The protected preparation workflow and migration bytes remain unchanged.

## Ordering Invariant

An active claim is never replaced merely because time elapsed. Automatic lease
stealing would be unsafe: the old Clerk request could resume after the new
request completed and restore the obsolete state. A newer desired generation
waits for the active call; when the old token completes, the newer generation
becomes immediately claimable and is applied last.

A definite provider rejection can release the token with bounded backoff. A process that
disappears while it owns a token leaves an explicit unavailable claim. That is
a condition for operator review. Follow the
[abandoned claim runbook](user-clerk-lifecycle-abandoned-claim-runbook.md)
before any reconciliation.

## Source Evidence

Focused PGlite behavior proof covers:

- duplicate enqueue idempotency for one audit record;
- ban generation claimed before a later unban generation;
- the newer generation waiting while the old claim is active;
- superseded completion releasing the newer desired state;
- bounded failure, retry with a new token and final desired/applied equality;
- rejection of stale completion tokens; and
- refusal to steal an elapsed claim, followed by explicit token-bound release.

The global grant inventory, Prisma schema-drift guard and the real CI
isolate/restore replay include the new source package. Prisma validation,
targeted lint and TypeScript checking remain required on the exact commit.

## Protected Release Candidate

`.github/workflows/user-clerk-lifecycle-preparation-production.yml` prepares a
manual, exact-main and Production-environment-bound release for this one
dormant ledger. It deliberately does not run `prisma migrate deploy`: three
earlier source candidates remain separately pending and are outside this
release. It runs after the direct-message email repair, whose migration
(`20261201020000`) must already be applied: the two releases each pinned the
other as pending, so whichever ran second would refuse (corrected 2026-12-10).
The workflow instead:

- seals the exact migration bytes and focused proofs;
- requires the reviewed four-migration pending set, the applied direct-message
  predecessor, and a successful exact-main
  CI plus auxiliary proof set;
- inspects the clean predecessor without writing;
- applies only this transaction with `psql`, then records that committed
  transaction with `prisma migrate resolve --applied`;
- recovers safely if SQL commits before ledger recording;
- audits the installed global grants; and
- independently pins the table shape, indexes, constraints, policyless FORCE
  posture, function bodies, owners and role-separated execute grants.

The inspector emits sanitized catalog counts and release identity only. It
does not read or retain user rows. The workflow is source preparation until it
is merged to exact-main, passes exact-main CI and receives separate explicit
Production authorization.

## December 12 preparation on #839

The local candidate `codex/clerk-main-839-20261212` starts at `cb6e41ef3`. PR #828
was `800b92fe3`. Its earlier source and #825's worker revision would disagree
on bytes under one migration name. The new candidate incorporates the replay
checks from `6397952c0` and current ban evidence and lock ordering from
`6c2983ec1` before application. It keeps main's existing ReviewVote fix.
The worker must inherit this migration unchanged. No provider call was made.

- The reviewed SHA-256 is `c996412d85aba4adfee64f9593caa9f0ce6766c8aff6be5cb6b3013934bb5932`.
  Main's earlier bytes start with `d45136bca`. If any previous version was
  installed or recorded, stop and prepare a forward correction. Never rewrite a
  recorded checksum. If SQL succeeded without its ledger entry, the exact catalog
  and full peer checks must pass before recording. A changed peer or an old
  definition under a matching name must stop the run.
- The original claim check accepted a null generation with the other claim
  fields filled. This was reproduced locally. Reject incomplete claims, cap
  lock waits at three seconds and statements at fifteen seconds inside the
  protected transaction. Validate column grants, defaults, time precision,
  constraint definitions, index validity and function bodies on restart.
- Both inspection stages now compare all ledger rows and checksums against
  the checked-out sources, including the two reviewed short directory names
  from April and the numeric-guard exception. The previous postflight reported
  the expected list without checking changes to those peers. The global grant
  check originally failed after applying because it included pending payout
  objects. It now temporarily moves just the three checked peer directories
  out of the inventory and restores them even if the audit fails.
- The 470-migration behavior suite and distinct runtime/staff login tests passed
  on disposable PostgreSQL 16 and 17. The full-chain harness records one step
  per migration. A second PostgreSQL 17 exercise modeled production order. From
  466 applied and four pending, the transaction committed and the inspector
  found seven functions with no target ledger row. Prisma resolve produced
  a zero-step row. Both postflight and fresh preflight confirmed 467 applied,
  three still pending. All 72 tables and 686 functions in the staged grant
  inventory passed. Missing staff execution, unexpected app execution,
  a changed held row and a relaxed same-name constraint all failed their checks.
- The local exercise used the pre-Clerk staff script from `18d25e9d7`, a
  synthetic role marker, the historical numeric guard ledger value and
  loopback connections as `ci`. The test copy substituted that owner in
  memory. It did not prove hosted TLS, live role state or production history.
  The first local fixture needed a module resolution correction. The unadjusted
  full-chain audit also exposed the short-name and payout assumptions above.
  Of 250 selected tests, 248 passed and the two database-dependent checks
  passed separately. Scoped lint including normally ignored scripts found
  only the pre-existing unused policyless table set.

Finish the seller refund queue and, if releasing the current delivery candidate,
finish delivery before Clerk. Delivery expects Clerk to stay pending. Test the
combined current source and review the actual pending set before any release.
The four expected pending entries here are the three held peers plus Clerk.
Other than those three, every migration in source must already be recorded
before the Clerk transaction. The independent hosted CI, release, provider
testing and promotion gates remain open. Never enable the worker from a
preparation-only release.

## December 12 worker review on the same main base

The candidate `codex/clerk-worker-main-839-20261212` ports the worker from
`6c2983ec1` for draft #825, which is still based on an earlier release branch.
It preserves the preparation at `008b0b26b` and the main checkout separately.
Do not deploy the old draft or use its migration over a recorded version.

### Staff and customer impact

- A staff action commits the local change, evidence and desired generation
  together. Its outcome can only be confirmed by that generation. Legacy
  ban repair reuses the current source audit, including when a different
  administrator retries. Repeated unban records a request, not another
  account transition. No competing direct ban or unban caller remains in `src`.
- A known Clerk rejection that the database records as failed can be retried.
  Ambiguous responses and failed completion writes require verification.
  Staff no longer see an automatic retry promise for held, busy or missing
  work. The undo API accepts only the reviewed messages for these outcomes.
  The controls refresh after an uncertain request and close the original
  confirmation. The local rating refresh also runs on Clerk failure.
- A seller session listing error previously returned an empty success.
  A partial sweep or a ten-page cutoff could also generate an expiration
  event that suppressed further repair. Write that event only on a complete
  scan with zero failures. Manual repair checks the same current ban again
  before seller expiry. A busy Clerk claim can no longer mask a checkout
  failure. Historical audit events were left intact. This does not reconcile
  earlier sessions or prove a payment outcome.
- The existing half-hour job allows ten lifecycle and ten legacy attempts.
  An uncertain call stops work on that account. After one uncertain call the
  background batch may process another account. Two consecutive uncertain
  calls stop that batch to limit new holds during a provider outage. The
  hourly health job reports stale claims and overdue retries.

### Evidence and limits

- New regression cases failed on the imported worker for retry reporting,
  acknowledgement failures, unrelated account progress, checkout repair and
  stale staff controls. The preexisting audit test expected a removed error
  write. It now checks the actual worker path and a real database test proves
  the persisted message redacts an email and a URL.
- The 78-file selection covered 626 tests. 624 passed and both database checks
  passed separately. PostgreSQL 16.16 and 17.12 each passed the 470-migration
  chain and real-login proof. Prisma and the worker used the isolated staff
  and application connections. Test doubles simulated provider responses.
  A newer request overtook generation five. Six completed, seven timed out
  and eight stayed blocked. The synthetic rows were removed. The synthetic
  grant audit passed independently on PostgreSQL 17.
- TypeScript, scoped lint and repository lint passed. The existing cart
  dependency warning and JSX resolver diagnostic remain on this base.
  The first isolated build could not bind its compiler port or download
  fonts. The next lacked a database for sitemap generation. The optimized
  build passed with the restricted app login on a fresh local chain and
  placeholder provider settings. Its manifest included ban, undo, repair
  and health. Existing Sentry import and middleware deprecations remain.
- Reproduced a missing migration during the historical CI replay in a
  temporary copy. The readiness loader now accepts only the expected held
  path under the Actions runner temp directory during replay. The normal
  path and held path both enforce the reviewed digest. Eight checks passed.
  Changed held bytes were rejected and Vercel refused the held path.
- The app candidate `1144f7fa7` applied in a temporary copy. The seller
  delivery candidate `2a1fe9a50` needs reconciliation in
  `scripts/private-table-preparation-runtime-readiness.mjs` and its
  corresponding test. Retain all three seller checks and all seven Clerk
  checks. Also review the shared CI, runtime role setup and inventory.
  The first scratch setup missed two Sentry config files. After including
  them, TypeScript passed, 123 of 124 integration tests passed with one
  synthetic database test skipped, and all nine readiness tests passed
  with both migrations held. A second disposable copy passed the full
  471-migration PostgreSQL 17 test, the worker with distinct application
  and staff logins, the skipped synthetic grant test and the optimized
  build as the restricted application role. Built Privacy HTML retained
  the analytics choice without a Vercel insights script tag. This checks
  the generated HTML only. No hosted traffic or provider was exercised.
  Repeat the checks on the actual ordered release branches before shipping.
  No combined release branch was created.

## Remaining Activation Sequence

1. Review and merge the dormant source preparation and protected release
   package with exact-head CI green.
2. Under separate Production migration authorization, apply the migration and
   prove the exact policyless FORCE/table/function grant posture.
3. Reconcile the worker and seller checks on the reviewed base. Require
   hosted checks on the resulting commits and verify both database logins.
4. Verify the worker schedule, health alerts and controlled repair procedure
   without granting direct access. Confirm old deployments and already running
   cron invocations cannot issue competing unfenced Clerk changes.
5. Prove opposing concurrent actions, provider failure, process interruption,
   session revocation and final Clerk state in a non-Production environment.
6. Deploy and run Production postflight only under its separately authorized
   release gate.

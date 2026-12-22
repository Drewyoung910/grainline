# User Clerk Lifecycle Convergence

Date: 2026-12-02
Status: source preparation plus a protected Production release candidate;
application conversion, deployment and Production execution remain separate
gates. Nothing in this document authorizes a Production database write.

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

`src/lib/userClerkLifecycleSync.ts` prepares the dormant worker adapter. It
claims one generation, calls the existing Clerk ban plus session-revocation or
unban operation, then completes or fails that exact token. It is deliberately
not imported by the current ban route or cron, so merging this preparation does
not require an unapplied migration and does not change live behavior.

## Ordering Invariant

An active claim is never replaced merely because time elapsed. Automatic lease
stealing would be unsafe: the old Clerk request could resume after the new
request completed and restore the obsolete state. A newer desired generation
waits for the active call; when the old token completes, the newer generation
becomes immediately claimable and is applied last.

A definite provider rejection can release the token with bounded backoff. A process that
disappears while it owns a token leaves an explicit unavailable claim. That is
a visible repair condition, not an automatic concurrent retry. Activation must
add alerting and a controlled repair procedure that first proves the original
worker is gone before releasing or reconciling the claim.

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

- The reviewed SHA-256 is `648d39f4c2921dd663f861eaa89cd293c3b6de9a1ef60c8383da5cfede978ea2`.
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

## December 22 stacked health-alert candidate

Branch `codex/clerk-lifecycle-health-alert-20261222` prepares the missing
read-only operational connection after the migration source correction in
draft PR #913. It reads the staff-only aggregate health function from the
hourly ops-health cron and reports stale claims and overdue retries to the
existing Sentry warning. It does not release, reclaim, retry or replace a claim.

This branch is intentionally stacked and must not merge or deploy before the
`20261202020000_prepare_user_clerk_lifecycle_sync` migration is applied and
verified in Production. Doing so would make ops-health call a function that
does not exist yet. The migration correction remains independently releasable
and dormant; this later app commit supplies only the alert required before the
worker can be activated.

## Remaining Activation Sequence

1. Review and merge the dormant source preparation and protected release
   package with exact-head CI green.
2. Under separate Production migration authorization, apply the migration and
   prove the exact policyless FORCE/table/function grant posture.
3. Convert staff ban and unban workflows so their committed database and audit
   result enqueues the matching generation; remove direct competing Clerk calls.
4. Add the isolated worker schedule, stuck-claim alert and controlled repair
   procedure without granting direct table access.
5. Prove opposing concurrent actions, provider failure, process interruption,
   session revocation and final Clerk state in a non-Production environment.
6. Deploy and run Production postflight only under its separately authorized
   release gate.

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
`User` row, current signed admin context and exact `BAN_USER` or `UNBAN_USER`
audit record. The isolated staff runtime can only claim and finalize through
the fixed functions.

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

Normal provider failures release the token with bounded backoff. A process that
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

# User Clerk Lifecycle Convergence

Date: 2026-12-02
Status: source preparation merged on `main` through
`7d18d654c3792e51c6b6a27d929c5ae7ea9b721d`; Production migration application,
application conversion, worker schedule, deployment and Production execution
remain separate gates.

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

`src/lib/userClerkLifecycleSync.ts` contains the dormant worker adapter. It
claims one generation, calls the existing Clerk ban plus session-revocation or
unban operation, then completes or fails that exact token. It is deliberately
not imported by the current ban route or cron. The merged source does not by
itself require the unapplied migration and does not change live behavior.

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

## Remaining Activation Sequence

1. **Complete:** the dormant source preparation merged with exact-head CI green.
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

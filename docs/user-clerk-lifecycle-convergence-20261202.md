# User Clerk Lifecycle Convergence

Date: 2026-12-02
Status: source migration is on `main` but is not applied in Production. Separate
drafts add the real-role proof, undo and legacy-repair contract, a protected
release, and the application conversion. Deployment and Production execution
remain separate gates. Nothing in this document authorizes a Production write.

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
`User` row, current signed admin context and exact `BAN_USER`, `UNBAN_USER` or
validated `UNDO_BAN_USER` audit record. The isolated staff runtime can only
claim and finalize through the fixed functions. A separate purpose-bound repair
enqueue accepts only a still-active, modern predecessor `BAN_USER` audit and
moves that older repair path onto the same generation fence.

`src/lib/userClerkLifecycleSync.ts` contains the worker adapter. It
claims one generation, calls the existing Clerk ban plus session-revocation or
unban operation, then completes or fails that exact token. It is absent from the
deployed ban route today. The held application conversion enqueues ban, unban
and undo evidence in the same database transaction, removes the competing
provider calls, and reuses the existing half-hour ban-side-effect cron to drain
both current and predecessor repairs through this one worker.

## December 12 local integration

The local worker candidate reapplies the worker changes from c85fe9758 on
6397952c0, the replay correction for the 800b92fe3 draft. Runtime readiness
uses the reviewed lifecycle signatures, source digests and separate execution
roles. A staff retry must preserve the original ban evidence. Repeated unban
and legacy undo use the convergence request and need separate completion
evidence. A queued change must not be presented as provider success.

Keep this candidate isolated from main. Its migration bytes differ under a
shared migration name. Check deployment history and use a forward correction
if an older version ran. The local draft pins a single new SQL digest,
7368da305f3489c42cc27092b4fc1ffde96cf698681eb3736d04d5774c82cdb8.
Source checks compare the ban time and original admin with the locked user.
An ordinary enqueue aborts on a conflicting source lock. Targeted workers
finish any acquired job but credit only the requested generation, including
the already-completed response. Review concurrent undo and re-ban end to
end, exercise provider failures against a test tenant and rehearse the [abandoned claim procedure](user-clerk-lifecycle-abandoned-claim-runbook.md).
Local worker tests use a provider double.

## Ordering Invariant

An active claim is never replaced merely because time elapsed. Automatic lease
stealing would be unsafe: the old Clerk request could resume after the new
request completed and restore the obsolete state. A newer desired generation
waits for the active call; when the old token completes, the newer generation
becomes immediately claimable and is applied last.

A definite Clerk 4xx rejection releases the token with bounded backoff. A
network failure, provider 5xx, database completion failure, or process that
disappears while it owns a token leaves an explicit unavailable claim: the
provider mutation may still finish after the worker returns. That is a visible
repair condition, not an automatic concurrent retry. Activation must add
alerting and a controlled repair procedure that first proves the original
worker is gone before releasing or reconciling the claim.

## Source Evidence

Focused PGlite behavior proof covers:

- duplicate enqueue idempotency for one audit record;
- ban generation claimed before a later unban generation;
- the newer generation waiting while the old claim is active;
- superseded completion releasing the newer desired state;
- definite rejection, bounded retry with a new token and final desired/applied
  equality;
- ambiguous failure retaining the exact claim and blocking an opposing
  generation;
- rejection of stale completion tokens; and
- refusal to steal an elapsed claim, followed by explicit token-bound release.

The separate-login PostgreSQL 16/17 proof also exercises ordinary-runtime
enqueue, isolated-staff claim/finalize, purpose-bound predecessor repair
enqueue, and a second admin's `UNDO_BAN_USER` generation through the actual
runtime roles.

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

1. Finish exact-head review of the real-role, source-contract and protected
   release drafts with exact-head CI green.
2. Under separate Production migration authorization, apply the already-merged
   migration and
   prove the exact policyless FORCE/table/function grant posture.
3. Review the held application conversion that atomically enqueues ban, unban,
   undo and predecessor repair state and drains it from the existing cron.
4. Review the ops-health alert and the owner-only, exact-token break-glass
   procedure in `docs/user-clerk-lifecycle-abandoned-claim-runbook.md`.
5. Prove opposing concurrent actions, provider failure, process interruption,
   session revocation and final Clerk state in a non-Production environment.
6. Deploy and run Production postflight only under its separately authorized
   release gate.

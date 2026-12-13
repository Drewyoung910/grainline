# User Clerk Lifecycle Abandoned Claim Runbook

Status: reviewed design only. This document does not authorize a Production
query, claim release, provider call, deployment or migration.

## Why claim age is not a lease

`UserClerkLifecycleSync` deliberately never steals an active claim merely
because its clock is old. It also retains the claim after a network failure,
provider 5xx or database completion failure because the previous Clerk request
may still finish after a replacement request and restore the obsolete ban
state. The hourly ops-health check reports claims older than one hour, but the
count is an alert rather than permission to retry.

## Required evidence before release

For the exact `userId`, claim generation and token:

1. Identify the deployment and invocation that acquired the claim.
2. Prove that invocation has terminated and cannot resume, using the provider
   request log and the hosting invocation log. A timeout timestamp alone is not
   proof.
3. Read the current local `User.banned` state and the lifecycle row's desired
   state. Do not release a claim whose desired state no longer matches the
   current local state. Investigate the source audit first.
4. Record the exact row, evidence links, operator and decision in the incident
   record. A second reviewer must check them.
5. Obtain separate Production authorization for the claim release.

## Exact-token release

The Production database owner may then use one transaction that locks the row,
requires the reviewed `userId`, `claimGeneration` and `claimToken`, rechecks the
one-hour floor, clears only that exact claim, and makes the current desired
generation immediately retryable. If any predicate misses, the transaction
must affect zero rows and roll back. Do not grant a standing app or staff
function for this break-glass operation.

After commit, observe the next scheduled `ban-side-effects` run. Only use a
manual dispatch with separate authorization. Verify all of the following.

- the desired generation is applied
- the claim fields are null
- Clerk matches the current local `User.banned` value
- the lifecycle ops-health counts return to zero
- no newer desired generation or source audit was overwritten.

If the original invocation cannot be proven dead, leave the claim in place and
escalate. Never run two provider calls for the same user's opposing states at
the same time.

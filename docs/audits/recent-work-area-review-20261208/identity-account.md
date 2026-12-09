# Area 1 — Identity, Clerk lifecycle, account deletion and export

## Verdict

The merged changes do not alter the live ban/unban, Clerk webhook, account
anonymization, export, or deletion authority paths. The new
`UserClerkLifecycleSync` package is deliberately dormant: neither
`src/lib/ban.ts` nor the current ban repair cron imports it.

The source design is suitable for later activation, subject to the release
gates below. No current RLS bypass, cross-account deletion path, provider
forgery path, or irreversible behavior regression was found in this area.

## Traced paths

- New `UserClerkLifecycleSync` schema and migration.
- Runtime enqueue and isolated staff claim/complete/fail privileges.
- Generation, token, retry and supersession behavior.
- Current ban/unban and ban-side-effect repair paths.
- Clerk create/update/delete webhook behavior.
- Account deletion route, lock, Clerk-first deletion and local anonymization.
- Account export and deletion reverification UI.
- Same-document account switching and local state clearing.
- Account settings navigation into Clerk-managed security.

## Security properties that held

- The table is policyless ENABLE plus FORCE RLS.
- PUBLIC, ordinary runtime and staff runtime receive no direct table access.
- Enqueue requires ordinary runtime, the transaction-local signed actor id, an
  active ADMIN actor, a locked current target state and an exact matching
  BAN_USER/UNBAN_USER AdminAuditLog row.
- Claim/finalization require the isolated staff role.
- Provider claims are bound to a generation and opaque UUID.
- A newer desired generation cannot be overwritten by an older completion.
- Claims are not stolen automatically while an earlier provider request may
  still be in flight.
- Provider errors are sanitized and bounded before storage.
- Account deletion remains origin-checked, recently reverified, rate-limited,
  blocker-checked and lock-protected.
- A typed DELETE confirmation is cleared when the active Clerk account changes.
- Signed-out export/deletion requests now return to sign-in instead of showing a
  misleading generic failure.
- Clerk user.deleted still checks current provider state before anonymization,
  so an old signed webhook cannot delete an account that still exists at Clerk.

## Release/readiness gaps

### RW-03 — lifecycle role boundaries are asserted but not executed

Severity: LOW-MEDIUM release-readiness gap.

The PGlite behavior proof replaces both SESSION_USER checks with `IF false`.
Other tests inspect grants and source text, but no behavior test logs in as the
ordinary runtime and isolated staff roles to prove:

- runtime can enqueue but cannot claim/finalize or read the table;
- staff can claim/finalize but cannot enqueue or read the table;
- PUBLIC and unrelated roles can do neither;
- transaction-local `app.user_id` mismatch is refused.

The SQL itself appears correct, so this is not a confirmed vulnerability.
Activation should require a PostgreSQL 16/17 execution proof using the real
NOINHERIT/NOBYPASSRLS roles.

### RW-04 — authoritative RLS status documentation is stale

Severity: LOW operational risk.

`docs/rls-coverage-matrix.md` and the convergence document still describe the
package as not merged. It is present in the reviewed main tree. They should say
that source is merged but Production application, workflow conversion, worker
schedule, stuck-claim alerting and controlled abandoned-claim repair remain
pending. Stale state in the release ledger risks duplicate or misordered work.

## Activation conditions

Before the package changes live behavior:

1. Apply the preparation through a reviewed protected migration.
2. Run the real-role PostgreSQL proof above.
3. Convert ban/unban and enqueue in the same committed transaction.
4. Add the isolated worker and observable failure/stuck-claim state.
5. Add a controlled abandoned-claim repair that cannot race the original Clerk
   request.
6. Prove ban then unban, unban then ban, provider timeout, worker crash,
   account deletion and webhook deletion races.
7. Update the RLS matrix to the exact merged/applied/deployed state.

## Product/usability assessment

Splitting Account settings into Notifications, Sign-in & security, and Data &
privacy is an improvement. It explains why Clerk owns password/session controls
without making users discover a separate “Manage account” surface. Export and
deletion remain prominent without dominating ordinary notification settings.

The new account-switch reload is intentionally conservative: private
server-rendered data, message streams, drafts and in-flight requests cannot stay
mounted after switching accounts. That reload is preferable to trying to
surgically reset every account-bound client cache.

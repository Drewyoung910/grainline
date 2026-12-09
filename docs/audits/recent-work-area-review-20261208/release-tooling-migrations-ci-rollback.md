# Area 8 — Release tooling, migrations, CI, and rollback

## Scope

Reviewed every changed release-layer file in `18d25e9d7..58640ff4c`:

- `.github/workflows/ci.yml`
- `.github/workflows/direct-message-email-production.yml`
- `prisma/migrations/20261202020000_prepare_user_clerk_lifecycle_sync/migration.sql`
- `scripts/admin-audit-log-account-deletion-concurrency-proof.mjs`
- `scripts/audit-runtime-db-grants.mjs`
- `scripts/direct-message-email-production-inspect.mjs`
- `scripts/private-table-rls-activation-catalog.mjs`
- `scripts/privilege-release-catalog.mjs`
- `scripts/provision-order-staff-read-role.sql`
- `scripts/provision-runtime-db-role.sql`
- `scripts/seller-profile-public-consumer-contracts.mjs`
- the related operational guidance in `CLAUDE.md`

Supporting review included the changed workflow, catalog, grant-inventory,
full-chain isolation, opaque-query frontier, PostgreSQL behavior, and
staff-role tests.

## Verdict

**The merged release-layer changes are structurally sound.** No new
release-blocking defect was confirmed. The direct-message repair has an exact,
single-migration Production path. The Clerk lifecycle preparation is dormant,
zero-direct, and split across the intended ordinary-runtime and isolated-staff
principals.

This verdict does **not** authorize either Production action. Clerk lifecycle
activation remains blocked by RW-03 until its `SESSION_USER` boundary is run
through separate real login sessions. The status-document drift in RW-04 also
remains open.

## Direct-message repair

The workflow is manual-only, bound to current `main`, an explicitly supplied
successful exact-head push CI run, and the latest successful exact-head runs of
all required auxiliary workflows. It uses the protected Production
environment, a single migration concurrency group, a byte-pinned migration,
the existing owner URL/identity guard, and read-only preflight/postflight
inspection.

The inspector rejects:

- a changed 467-source migration set;
- any unexpected or duplicate ledger row;
- any of the four unrelated pending migrations being applied;
- an unresolved target attempt or `migrate resolve` zero-step target;
- source, owner, security-definer, volatility, search-path, overload, runtime
  execute, or ACL drift in the relevant function chain;
- a non-owner session, PostgreSQL version drift, or a non-read-only snapshot.

The workflow removes the four unrelated pending migration sources before its
single `prisma migrate deploy`, restores them even after failure, and checks the
exact successor catalog and pending set afterward. If the migration commits
and a later audit step fails, a retry observes the target as already applied,
skips the write, and repeats the audits. No manual ledger edit, blanket deploy,
credential change, provider effect, or RLS activation is hidden in this path.

The migration behavior is executed, not only source-matched: tests cover
runtime grant denial, sender/message/recipient binding, optional preference
handling, five-minute throttling, deduplication, concurrent use, and
transaction rollback removing both the email intent and throttle update.

## Clerk lifecycle preparation and roles

The new service table is policyless `ENABLE` plus `FORCE RLS` with no direct
runtime or staff table grants. Its functions use `SECURITY DEFINER` with
`search_path=pg_catalog` and split authority as follows:

- ordinary runtime: enqueue an ADMIN audit-bound desired Clerk state;
- isolated staff runtime: claim, complete, or fail provider work;
- neither principal: direct table access.

Enqueue binds `app.user_id`, an active ADMIN actor, the exact current User
state, and the matching immutable AdminAuditLog event. Claiming is generation
and token fenced. A newer desired state waits for an existing provider call and
then wins; elapsed claims are deliberately not stolen because the older Clerk
request could still finish. Completion and failure refuse stale tokens and
bound retry backoff.

Role provisioning, the global grant audit, schema inventory, and the dedicated
staff convergence script all contain the same table and function identities.
The literal `grainline_staff_read_runtime` target in the ordinary-runtime
convergence script is intentional: this repository treats that as a canonical,
separately authenticated role, and the SQL fails under `ON_ERROR_STOP` if it
does not exist. The dedicated staff script additionally validates the exact
name, restricted role attributes, lack of inherited authority, membership
posture, and exact function surface.

RW-03 remains material because the PGlite behavior suite neutralizes the
`SESSION_USER` branches. Source assertions and ACL inventory do not replace a
PostgreSQL proof that connects separately as `grainline_app_runtime` and
`grainline_staff_read_runtime`, accepts only each principal's intended
functions, and denies the opposite functions and table access.

## CI migration replay

CI first runs the complete chronological chain in a disposable localhost
database so current role convergence sees the Clerk functions. It then rewinds
only the empty chronological tail to replay historical protected predecessor
states. The rewind:

- runs only after `dropdb`/`createdb` on `localhost` as the CI owner;
- refuses an absent/incomplete Clerk tail;
- refuses any row in the lifecycle table;
- drops only the four lifecycle functions and its table;
- removes exactly one successful one-step ledger row inside the same
  transaction;
- reapplies the held tail before the final strict staff-role audit and
  Production build.

No Production URL or secret enters that job. The tail removal is unusual but
is bounded to the disposable full-chain fixture and is necessary to exercise
historical release states without making the final build omit the current
chronological migration.

The opaque-query count changes were also checked against the actual new linked
blog-comment reads and request-cached author predicate. The exact User-query
digests and SellerProfile analyzer pass on the reviewed source, so the count
update is not an unexplained allowance increase.

## Verification and limits

- The dependency-free staff provisioning tests passed (3 checks).
- The SellerProfile contract and User opaque-query analyzers passed against the
  exact reviewed tree using the existing root dependency installation.
- The direct-message source/workflow/inspector tests passed except for two
  deliberately isolated subprocess assertions whose child processes strip the
  temporary dependency loader. Their immutable CI execution had already
  passed; this local failure is an audit-worktree dependency-layout artifact,
  not a behavior failure.
- The direct-message PGlite behavior tests passed after the temporary loader
  was corrected for Node built-ins.
- The accumulated-access CI ordering assertions passed; its final nested test
  likewise cannot inherit the temporary loader in this audit worktree.
- All 133 changed test files plus their two changed helpers previously passed
  in a normal dependency-backed Git environment.
- No Production migration, provider call, role change, credential access,
  merge, or deployment occurred during this review.

## Open items carried forward

1. **RW-03:** execute the Clerk lifecycle privilege matrix using separate real
   PostgreSQL login sessions before any activation or worker enablement.
2. **RW-04:** correct operational documentation so merged source, unapplied
   Production preparation, and unwired activation are distinct states.
3. The direct-message repair remains a separately authorized Production
   operation; green source review and CI do not authorize dispatch.

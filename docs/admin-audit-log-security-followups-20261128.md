# AdminAuditLog security follow-ups — 2026-11-28

## Scope and boundary

This audit was performed in the isolated checkout `/private/tmp/grainline-commission-restack-jqquVD/repo`, initially based on `fe26386f8c0f85bf2d6beae6c561ebeecad68018`. The dirty main checkout at `/Users/drewyoung/grainline` was not changed. The audit implementation did not deploy, mutate a provider, run a Production migration, or activate RLS.

The pass covered the AdminAuditLog/account-deletion implementation, its SQL migration and rollback, activation catalogs and inspectors, runtime provisioning/grant audit, application deletion entrypoints, and the repository test/security guardrails. Dependencies were installed in the isolated checkout with `npm ci --ignore-scripts --prefer-offline`.

The final grant-audit correction was prepared from exact pushed head `3020f2db2c0af56fed6231a0fe7bb956ac014ce1` in a fresh isolated worktree after the earlier isolated checkout unexpectedly presented 47 tracked deletions. The earlier checkout was left untouched, and no unexplained deletion was incorporated into this candidate.

`npm audit fix --ignore-scripts` safely updated the compatible dependency set, including Next 16.4.6 and the vulnerable XML parser chain. Seven moderate advisories remain in transitive Sentry `glob`/`minimatch` and Tailwind Typography's exact `postcss-selector-parser` dependency; npm proposes a Sentry 11 major upgrade and a Typography version change. Those upgrades were not forced into this security-sensitive RLS candidate without compatibility evidence.

## Scan evidence and limitations

The managed deep security scan was attempted, but terminated after three discovery-worker failures because the installed Codex Exec rejected the scanner's `--cyber-access-program` argument. The exact terminal error was:

```text
error: unexpected argument '--cyber-access-program' found
```

The managed working-tree diff scanner separately validated the exact repository,
HEAD, and content digest, then rejected that same non-bare worktree twice as
lacking a resolvable HEAD. After the exact-main rebase, its setup inspector also
validated the immutable commit range `048b56a0..9fc56b17`, including
`isWorktree: true`, `hasHead: true`, and `reviewChangesSupported: true`; the
launcher nevertheless returned the same contradictory resolvable-HEAD error.
No managed diff-scan ID was created. Both scanner failures are tooling
limitations, not clean-scan evidence.

Therefore this is not a claim of a clean managed whole-repository scan. The bounded security report at `/Users/drewyoung/.codex/state/plugins/codex-security/scans/repo/unversioned_20261129T001240Z_jqr2qqju/report.md` reported zero reportable findings only for its narrower AdminAuditLog/account-deletion scope; it excluded the activation blockers and Production/provider state.

The final repository-wide `npm test` rerun completed 3,858 suites / 7,130 tests with 7,055 passing, 60 failing, and 15 skipped. The grant-inventory failure caused by the new validator is fixed, and the dependency-hygiene lock expectation is now updated and passes independently (13/13). The remaining failures are dominated by historical release guards that intentionally require an older migration to remain latest, Order zero-direct bridge/handoff checks that fail in this local environment, and one historical User-access staging fixture that restores an older provisioning/test pair. The aggregate was captured before the final one-line dependency-hygiene expectation and UI-navigation patches; their post-change suites pass separately below.

## Validated findings and fixes

1. Direct/self-service `LOCAL_ANONYMIZE` failures could leave an exact fenced claim in `PROCESSING` until the stale-claim window. The route now records the exact failed claim as `FAILED` immediately, preserving retry semantics without an hour-long false in-flight state.

2. ADMIN deletion protection was not uniformly enforced across self-service, provider deletion, and queued/retried worker paths. The guard is now shared across those entrypoints. It rechecks before Stripe, seller, and checkout mutations, and again while holding the locked User snapshot before local anonymization finalizes. The locked check serializes database finalization, but the live checks before external work cannot be linearized against a concurrent owner-only SQL role promotion. Closing that residual race requires a separate, shared database promotion/deletion protocol; this candidate does not add that cross-domain subsystem.

3. `AccountDeletionSideEffect` had a broad direct CRUD surface. Its policy and ACL contract now permits only the reviewed worker SELECT, exact pending-shape INSERTs for `LOCAL_ANONYMIZE`/`STRIPE_REJECT`, and retention-bounded DONE-row DELETEs; direct UPDATE and unrelated role access remain denied.

4. Admin-audit redaction accepted arbitrary JSON changes and the activation replacement bodies used a `patch record` identifier that could collide with a relation alias. Activation now installs a fixed-path, invoker, immutable, parallel-safe monotonic JSON transition validator; the three redaction functions are replaced with `metadata_patch` variables; rollback restores the exact preparation bodies before dropping the helper.

5. Independently generated deletion plans could redact two identities from the same JSON string leaf in partial, order-dependent steps: the first result could retain the other deleted identity, while the second legacy plan then failed the monotonic rebase and could not complete. The application planner now collapses every changed marker-bearing string leaf to the exact `[deleted account]` marker, including root-wrapper values while preserving unchanged siblings. Activation also recursively canonicalizes marker-bearing strings in legacy patch values before applying them, covering root patches, arrays, and nested objects. PGlite regressions prove both same-leaf application orders and the legacy root-wrapper path complete without retaining an identity.

6. The generic side-effect completion authority could mark a claimed `AUDIT_REDACT` row `DONE` without applying its redaction plan. Activation now replaces that authority so only the specialized redaction function can complete an active audit plan; an exact claim already completed by the specialized authority still reports `already_completed`. Rollback restores the sealed predecessor body.

7. Production build readiness accepted only preparation-generation AdminAuditLog function bodies, so a legitimate activated database would fail later builds. The private-table and account-deletion readiness gates now accept only a complete sealed preparation generation or a complete sealed activation generation and reject mixed generations.

8. Rollback used `CREATE OR REPLACE` without first proving exact activated owner, mode, configuration, source, and ACL posture, and it did not converge every predecessor ACL afterward. Rollback now fails closed on activated-function drift, explicitly restores predecessor grants, removes the activation-only helper, and verifies the exact predecessor posture before commit.

9. The hardened companion `AccountDeletionSideEffect` policy/ACL posture could pass provisioning and readiness with FORCE RLS disabled. Hardened detection now requires FORCE, the exact three policies, and exact `SELECT`/`INSERT`/`DELETE` worker authority.

10. The new private validator initially was absent from the runtime grant inventory and provisioning contract. The inventory now includes its exact identity and public-revoke count, while provisioning explicitly revokes it from PUBLIC and restricted runtime/staff/deletion roles. This caught and fixed the only failure in the focused grant-inventory suite.

11. The whole-repository lint pass found five internal navigations implemented with `window.location.href` in client components. They now use the App Router's `useRouter().push()` for in-app redirects, preserving client navigation and removing all five warnings.

12. The final Production-build grant audit treated the activation-only JSON transition helper as a runtime API because the private-function set was derived only from the preparation catalog. The audit now derives activation-only private helpers from the sealed activation catalog and applies them only after that activation is present. The helper remains direct-call denied; no migration or ACL was broadened.

13. A protected AdminAuditLog activation attempt could not pass the repository
source-tail gate after Listing and Commission had already activated. The gate
incorrectly reused the later-*pending* migration list as the complete later
source list, even though those applied migrations remain in the repository but
must not appear in the Production pending ledger. Protected run `46199817563`
failed closed at this pre-owner-access proof. The private-table activation
catalog and workflow now model those inputs independently: the exact four
Listing/Commission preparation and activation directories satisfy the
pre-owner-access source-tail proof, while AdminAuditLog still requires no later
pending migrations. Every other dispatch selection now also pins its complete
current repository suffix so its restart-safe path cannot become a knowingly
unrunnable workflow option. The defect failed closed before owner credentials
were accessed; this correction does not run or authorize the Production
activation.

## Verification after fixes

- Migration-tail correction regression: 48 activation, catalog, workflow,
  source-tail, pending-ledger, and inspector tests passed, 0 failed; every
  exposed dispatch selection accepts its exact current repository suffix,
  while AdminAuditLog reports 0 later pending migrations.
- AdminAuditLog activation/catalog/production tests: 30 passed, 0 failed.
- AdminAuditLog preparation PostgreSQL/PGlite tests: 13 passed, 0 failed.
- Focused activation/readiness/catalog/rollback/grant set: 118 tests, 117 passed,
  0 failed, 1 expected PostgreSQL-service skip.
- Final parent regression command across 23 changed-area test files: 283 passed,
  0 failed.
- Final post-replay-fix regression across 26 changed and directly related test
  files: 336 tests, 335 passed, 0 failed, 1 expected PostgreSQL-service skip.
- Account deletion/admin/runtime/side-effect/current-Clerk/grant inventory set: 75 tests, 74 passed, 0 failed, 1 expected PostgreSQL-service skip.
- Grant inventory alone: 51 tests, 50 passed, 0 failed, 1 expected PostgreSQL-service skip.
- User historical-replay plus grant-inventory regression: 74 tests, 73 passed,
  0 failed, 1 expected PostgreSQL-service skip.
- Staged AdminAuditLog/claim-fence path regression: 47 passed, 0 failed,
  including a temp-root proof with no live migration directory.
- Final staged-path affected regression across 26 changed and directly related
  test files: 255 tests, 254 passed, 0 failed, 1 expected PostgreSQL-service
  skip.
- Dependency-hygiene guardrails: 13 passed, 0 failed.
- Accessibility, UI audit, motion, favorite feedback, and navigation regression suites: 84 passed, 0 failed.
- `npx tsc --noEmit`: passed.
- ESLint on changed TypeScript/test files: passed with no errors.
- Full ESLint pass after the navigation fixes: exited successfully with 0 errors
  and 0 warnings; `jsx-ast-utils` emitted one non-failing unsupported-expression
  diagnostic.
- `node --check` on changed JavaScript scripts: passed.
- `git diff --check`: passed.
- `npm run build`: production compilation and TypeScript passed; page-data collection stopped at `/api/address/autocomplete` because the isolated environment intentionally lacks the required `UPSTASH_REDIS_REST_URL`. Existing Next warnings also identify the deprecated `middleware` convention, deprecated Edge runtime, and Sentry import path; no behavior-changing migration was attempted in this RLS candidate.
- Initial PR exact-head CI run `46215824442` correctly failed its disposable
  PostgreSQL 17 concurrency proof because the historical harness supplied the
  user ID as both the target scope and reference scope, omitting the seeded
  Clerk ID now required by the sealed exact-scope contract. The harness now
  constructs those scopes separately, and its contract suite covers the exact
  target/reference values. The next exact-head run `46216085767` progressed
  through that gate and then correctly rejected an older hand-built audit plan
  missing sealed `authorityVersion: 1`; the fixture and contract test now pin
  that activation-generation field as well. The third exact-head run
  `46216357492` passed the PostgreSQL 17 proof and all auxiliaries, then exposed
  an older audit guard that still expected resolved Next 16.4.2. The declared
  dependency, lock root, current-version documentation, and both dependency
  guard suites now consistently pin the compatible 16.4.6 upgrade. The fourth
  exact-head run `46217039282` passed PostgreSQL 17 and every auxiliary workflow,
  then exposed two current-generation grant assertions running against the
  intentionally restored historical audit/provisioning generation. Those
  assertions now select their exact contract from the staged source generation:
  current source still requires the hardened three-policy/no-UPDATE boundary,
  while historical replay continues to require its one-policy/UPDATE predecessor.
  The fifth exact-head run `46217914933` cleared that replay gate, PostgreSQL 17,
  and every auxiliary workflow, then exposed 11 full-suite `ENOENT` failures:
  CI intentionally held the AdminAuditLog candidates and AccountDeletionSideEffect
  claim-fence outside the checkout, while new readers still dereferenced live
  paths. The catalog and tests now consume the exact staged paths, still verify
  every pinned digest, clear the claim-fence override after restoration, and
  include both workflow-order assertions and a temp-root staged-source proof.
  The sixth exact-head run `46221069715` initially hit a transient PGlite WASM
  initialization failure: zero tests failed and nine were cancelled from the
  hook, while the relevant blobs were byte-identical and the focused local
  path passed. Retrying the same SHA cleared that step, the full test suite,
  lint, and 830 protected gates. Its final pre-build grant audit then exposed
  the activation-only private-helper classification gap described above. The
  correction preserves the catalog's owner-only helper posture instead of
  granting runtime execution.
  Exact-head run `46464392037` then passed PostgreSQL 17 parity and all seven
  auxiliary workflows. The primary job passed lint and reached the full suite,
  where 6,034 tests passed, ten skipped, and one older seller-analytics test
  failed because it assumed every inclusive 365-day window spans 13 calendar
  months. On 2026-11-30 the correct window begins 2025-12-01 and spans 12.
  That regression now freezes a known 13-bucket date for its duplicate-label
  proof and separately pins the 12-bucket month-boundary case, leaving the
  production range calculation unchanged. Another exact-head run is required.
- Activation SHA-256: `6e1f00ae7fb10d64ee67d65804bd8400e08b1468db6855913faddf43a27ecc6b`.
- Rollback SHA-256: `cf5e26d9ba81997239c186721d7c477a562cdbf48d663d837f281ae88727706f`.

## Remaining release gates

The AdminAuditLog source candidate merged at
`d341bf6ed25be6e703a62265b1b79e1ec8c0898e` after exact-head and exact-main CI
plus all required auxiliary workflows passed. The later-source/later-pending
workflow correction above still requires its own exact-head review, merge, and
new exact-main CI chain. Source readiness does not grant operational authority.
Any later AdminAuditLog activation still requires fresh preparation/inspection
evidence, deployment-skew closure, and the protected activation workflow's
separate Production authorization. The AdminAuditLog Production migration
boundary remains untouched by this audit.

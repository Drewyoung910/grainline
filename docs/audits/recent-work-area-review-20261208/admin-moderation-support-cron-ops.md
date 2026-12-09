# Area 7 — Admin, moderation, audit, support, cron and operations

## Scope reviewed

- Admin layout and navigation badges; order, Case, listing, review, report, blog-comment, broadcast, user, support, audit-log, and Guild-verification screens.
- Every changed admin mutation surface: server actions, admin API routes, session-bound PIN enforcement, staff/administrator role splits, rate limiting, audit writes, transactional rollback, and provider side effects.
- Support-request paging, closure evidence, registered-recipient replies, legal-request visibility, and active-account recipient validation.
- Ban undo and retry after a database-success/Clerk-failure split; label-void evidence; report resolution rationale; review deletion; verification approval, rejection, revocation, reinstatement, and featured-maker actions.
- The changed Guild Member daily cron and the operational behavior of its resynchronization, cursor paging, concurrency, notification, and email paths.

## Security and correctness results that held

- Admin pages still gate sensitive reads with the active Clerk account, staff role, and session-bound PIN. Admin API routes repeat those checks locally. Server-action POSTs under `/admin` are also PIN-gated by middleware; the blog action's smaller local helper therefore does not create a PIN bypass.
- Role boundaries remain intentional: employees can review ordinary moderation queues, while administrator-only capabilities such as user search/email, review deletion, audit-log undo, featured-maker changes, and Guild reinstatement remain administrator-only at the mutation boundary.
- Audit undo cannot be used by the original actor, remains limited to the supported action types and 24-hour window, and uses database compare-and-transition authority. The new retry path only runs after a ban undo already succeeded in the database and the latest Clerk synchronization record is explicitly failed; it rechecks that the account is currently unbanned before calling Clerk again.
- Label-void evidence and the label-status transition now commit in one staff-client transaction. A refused label transition throws through the transaction, so neither the note nor its audit row survives by itself.
- Staff email remains restricted to an active registered Grainline account. The API resolves the account from the user id or normalized email, re-reads it immediately before delivery, rejects a changed/inactive/banned/deleted recipient, honors hard delivery suppressions, requires administrator plus PIN, and records an audit row when possible.
- Support replies do not imply they are case history: the page states that replies are not saved to the request. External or inactive requesters can only open the staff member's email client; the Grainline sender is offered only where the server route can revalidate an active account.
- Report resolution continues to separate participant-visible rationale from the internal note. Both are bounded and sanitized, the API requires staff plus PIN, and the database authority performs the state transition.
- Verification approvals re-read application/account state and current eligibility. The recent UI requires an explicit checklist confirmation for Guild Member approval, makes rejection reasons mandatory, and no longer exposes administrator-only feature/reinstate controls to employees.
- Navigation badge failures now degrade to a missing count rather than taking down all Admin pages. The destination pages still perform strict reads, so the fallback does not hide the underlying queue once opened.

## Confirmed finding

### RW-01 — Guild revocation continues after threshold resynchronization fails

The daily Guild Member cron catches and logs a failed listing-threshold resynchronization, then still calls the revocation authority. A stale historical `listingsBelowThresholdSince` can therefore revoke a maker after a later drop below five listings without granting the intended fresh 30-day period. This is the only new admin/cron correctness defect confirmed in this area.

## Inherited or bounded observations

- Admin blog approval/deletion uses a local role helper that does not itself read the PIN cookie. This looked suspicious in isolation, but it predates the reviewed range and the middleware explicitly verifies the session-bound PIN for every non-GET/HEAD `/admin` request. The page read is also protected by `requireAdminPageAccess`; no PIN bypass was established.
- Several staff text fields still use JavaScript `string.length` while the database generally treats limits as Unicode characters. For example, carrier label evidence can accept fewer emoji than the stated 1,000-character limit. This is a low-impact staff-form consistency issue; it cannot bypass a database limit or corrupt the label transition.
- The support page can perform up to roughly 70 recipient lookups when 50 active and 20 recently closed requests all have distinct emails. The work is bounded and administrator-only. A batched staff-recipient authority would be cleaner if this queue becomes busy, but current behavior is not a release blocker.
- The audit-log page makes a bounded extra read for each visible, recently undone ban to decide whether to show `Retry Clerk sync`. At the 30-row page cap this is acceptable, and it avoids displaying a retry action when synchronization already succeeded.

## Test effectiveness

- A focused dependency-free run passed 37 checks across admin action guardrails, audit durability, moderation UI behavior, query/email guardrails, and custom-order staff-thread follow-ups.
- `admin-label-void-action-runtime.test.mjs` is a meaningful runtime-style test: it executes the server-action body with stubs and proves the evidence-before-transition order plus transaction rollback on refusal. It could not be rerun directly in this isolated worktree because the worktree intentionally has no dependency tree; it passed in the immutable full changed-test run already recorded in the coverage ledger.
- The strongest admin tests check transaction composition and role/recipient invariants. Some UI tests remain source assertions; those are useful regression guards but are not treated as proof of rendered behavior.

## Conclusion

The recent admin and support work improves usability without weakening staff roles, the separate PIN boundary, audit durability, or legal-request handling. The Guild resynchronization failure is the one material defect: revocation should fail closed for listing-threshold decisions until the threshold state is known current. No new moderation data leak, unaudited money mutation, arbitrary-recipient email path, or employee-to-administrator privilege escalation was found.

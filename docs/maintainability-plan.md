# Grainline Maintainability And Bug-Resistance Plan

Original assessment, May 13, 2026. Tracking guidance updated December 15, 2026.

Grainline does not need a rewrite. It needs stabilization, clear ownership boundaries, and a stricter change discipline now that the product is close to commercial launch.

## Goals

- Make the codebase maintainable by a future development team.
- Keep `main` deployable.
- Reduce regressions from AI-assisted edits.
- Preserve working product behavior while improving structure.

## Current Assessment

The stack and architecture are commercially reasonable: Next.js, Prisma, Postgres, Clerk, Stripe, R2, Resend, Sentry, and Redis are normal production choices. The codebase has meaningful tests and detailed behavioral docs.

The maintainability risks are mostly from eight months of rapid iteration:

- Some files are too large.
- Some flows have been patched many times.
- Some behavior contracts live only in long audit history.
- Similar authorization/visibility/payment patterns are repeated in multiple surfaces.
- AI-generated changes sometimes fix the local symptom while shifting behavior elsewhere.

This is a consolidation problem, not a rewrite problem.

## Stabilization Rules

- Freeze broad product churn during security hardening.
- Prefer small commits with one behavioral purpose.
- Do not deploy from non-main branches to production.
- Every high-risk fix needs a regression test.
- Every behavior-changing fix updates `CLAUDE.md` or a focused doc.
- Every security finding must be verified before it becomes a fix.
- Keep rollback possible: forward fixes over history rewrites.

## Change Review Checklist

Before merging:

- Does this change alter auth, payments, uploads, messages, listing state, order state, or account deletion?
- If yes, is the behavior documented?
- Is there a regression test for the bug or contract?
- Did the change preserve public visibility helpers?
- Did it avoid touching unrelated modules?
- Did it preserve existing user workflows?
- Did it run `npm test`, `tsc`, lint, build, audit, and `git diff --check`?
- Is the final summary specific enough that a future engineer can understand why the change exists?

## AI-Assisted Development Rules

- AI may propose findings, but code evidence decides.
- No fix should be made from a screenshot or prompt alone when code can be inspected.
- False positives should be recorded when they are likely to recur.
- AI should not "modernize" or "simplify" payment, auth, or legal flows without explicit scope.
- If a fix changes workflow semantics, stop and verify the product intent.
- When using AI for audits, require exact files, exploit shape, and a minimal patch plan.

## Refactor Priorities

Tackle only after security launch blockers are closed:

1. **Stripe webhook split**
   - Keep event-specific handlers in smaller files.
   - Preserve idempotency and event-shape tests.

2. **Email module split**
   - Separate templates, composers, direct sends, and outbox behavior.
   - Keep transactional-vs-bulk behavior explicit.

3. **Listing edit/create flow**
   - Clarify staged vs persisted edits.
   - Make photo, variant, alt text, save, and AI review boundaries obvious.

4. **Seller profile page**
   - Split query building from presentation.
   - Keep layout rhythm and sticky sidebar behavior testable.

5. **Upload/crop flow**
   - Keep endpoint rules centralized.
   - Make crop, recrop, original URL preservation, and single/multi-file behavior explicit.

6. **Authorization helpers**
   - Convert repeated owner/staff predicates into shared helpers where the pattern is stable.
   - Avoid clever abstractions until at least two real call sites match.

## Tracking a fix through release

Use the [README](../README.md#operational-docs) to find the owner document. Keep one stable finding ID across the investigation, test, PR and release. Reuse an existing ID when the symptom has already been filed. For new issues use an area and short name, adding a date if needed. Preserve old IDs when moving entries.

1. **Verify.** Keep raw reports in review notes. Once reproduced or confirmed by inspection, add one short entry in [open findings](../audit_open_findings.md). Include affected user, impact, evidence and baseline commit. Label simulated behavior explicitly.
2. **Implement.** Update that entry with the candidate commit or PR, regression test and remaining check. Keep long reproductions with the relevant feature. If deferred, link the [backlog](deferred-launch-backlog.md) decision, owner and evidence needed to finish.
3. **Integrate.** Record the main commit after CI and merge. For staged changes distinguish app deployment, database preparation, activation and rollback. A merged fix can still be inactive.
4. **Verify and close.** Record the environment, date, deployed revision and outcome against the original symptom. Include migration, flag or job evidence when applicable. Put the verified disposition in [closed findings](../audit_closed.md) and leave a pointer under the original ID. For a stale report, record the counterexample and tested revision. A source-only correction can close on main with its test when no runtime step applies.
5. **Operate.** Put recovery instructions in the [runbook](runbook.md) and durable invariants in the relevant architecture or security section. Link to evidence without pasting private messages, addresses, payment secrets or connection strings.

For handoff, use a short row with **ID · impact · state · evidence · next check and owner**. Name an owner only when assigned. Historic counters and dated reports do not measure today's remaining work. Search by ID before opening another entry. If a fix regresses, reopen the same ID and link the previous disposition.

## Documentation Plan

Keep recent historical entries in `CLOSED_AUDIT_HISTORY.md` and move older entries into `CLOSED_AUDIT_ARCHIVE.md` under the rolling archive policy.

Recommendation routing rule:

- Do not create a generic recommendations folder by default. Put source-backed fixes and guardrails in code/tests plus `audit_closed.md`; reusable future-agent rules in `CLAUDE.md`; security posture in `docs/security-hardening-plan.md`; RLS work in `docs/rls-feasibility-plan.md`; maintainability debt here; runtime/vendor/dashboard evidence in `docs/runbook.md` and `docs/launch-checklist.md`; and strategic product or market decisions in `STRATEGY.md`. Create a new focused recommendations doc only when these destinations cannot cleanly hold a cross-cutting backlog, and explain why in `audit_closed.md`.

## Team Handoff Standard

A new engineer should be able to:

1. Read `README.md`.
2. Read `docs/architecture.md`.
3. Read the relevant behavior section in `CLAUDE.md`.
4. Run the verification commands.
5. Make a scoped change.
6. Add or update tests.
7. Explain the behavioral impact in the PR.

If a future engineer cannot do that, the problem is documentation or module boundaries, not a reason to rewrite the product.

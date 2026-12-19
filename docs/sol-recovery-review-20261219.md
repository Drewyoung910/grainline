# SOL recovery review — 2026-12-19

This is the durable review record for the 255-commit recovery candidate at
`78502940c28d83a93ce43250216a7b6bbb98bee9`. The review base is merge base
`a50d8e63b516c59f97f80efdd36608b1069dfb53`; current `origin/main` was
`9cd4467c0eabdb5101d03ad3cdf8a703026b11d4` when review began.

The candidate is not a release unit. It changes 765 files with 71,581 insertions
and 14,720 deletions and diverges from four main-side commits, including the
mobile-header work in PRs #854 and #855. Changes are being reconstructed on
current main in bounded batches. The recovery branch will not be merged whole.

## Evidence standard

Every candidate claim is classified before release:

- **Fact-backed:** established by existing source/data contracts, an executable
  test that exercises the real implementation, or direct runtime/provider
  evidence.
- **Repository inference:** follows from source but still needs the relevant
  integration or environment gate.
- **Assumption-backed:** based on estimated behavior, reconstructed behavior, a
  mock that merely repeats the implementation, or an unobserved provider/UI
  outcome. It does not ship until replaced with evidence.
- **Decision:** a product, legal, privacy, or money-policy choice. Tests cannot
  make the decision true.
- **Hold:** blocked on a dependency, environment proof, rollback plan, or user
  decision.
- **Superseded:** current main already solves it or later candidate work replaces
  it more safely.

Source tests are evidence only for what they actually execute. A test that
encodes the same estimate as the implementation is not independent proof.
Database drafts do not prove Production schema state; provider fixtures do not
prove live provider behavior; rendered HTML does not prove physical Safari
behavior.

## Workspace preservation

The dirty root checkout at `/Users/drewyoung/grainline` is not used for edits.
At review start it contained tracked changes to `CLAUDE.md`, `next.config.ts`,
`package.json`, `package-lock.json`, two tests, and untracked audit material.
Other historical worktrees also contain unrelated unfinished work. None has
been reset, cleaned, stashed, or folded into these batches.

Implementation and release preparation use the isolated branch
`codex/sol-review-batches-20261219` in
`/Users/drewyoung/.codex/worktrees/review-integration-20261212/grainline`.

## Batch 1 — staff Case reply delivery and participant review path

Source candidate: `78502940c`.

Disposition by changed area:

| Candidate area | Disposition | Evidence / reason |
| --- | --- | --- |
| Staff Case recipient lookup/render | Ship, reconstructed on current main | One recipient's lookup or render failure previously surrounded both recipients in one `try`; independent recipient tasks preserve the other durable queue attempt and recipient-specific dedup key. The shared queue helper owns and reports its own queue/provider failures. |
| Buyer and maker under-review help path | Ship, reconstructed on current main | Existing participant pages pause replies but gave no actionable contact path. A dedicated component now links to support and supplies the order ID without putting it in a URL. |
| Admin reply visibility warning | Ship, reconstructed on current main | Existing staff composer is visible to both parties; warning prevents internal payment details from being sent into the shared thread. |
| Checkout draft README update | Exclude | Documentation belongs to the unreleased checkout architecture and is not needed for this behavior. |
| Candidate page/component scaffolding | Exclude | It depends on unrelated Case and checkout changes. A verbatim cherry-pick conflicted with current main and was aborted. |

Verification completed in the isolated checkout:

- 48 focused tests passed.
- The email test executes the real route four times and independently fails
  buyer/seller lookup and render stages. The existing real queue-helper test
  covers queue failure without inventing a throwing helper contract.
- Buyer and maker pages render the real under-review component and omit it
  from historical message pages.
- TypeScript passed with `--noEmit --incremental false`.
- Targeted ESLint passed.
- `git diff --check` passed.

No database, provider, email, Production, or live account operation was used.

## Adjacent candidate review

### `929c0e836` — message acknowledgement and malformed structured messages

This is a separate batch, not a dependency of Batch 1.

- Deferring an already-durable outbox attempt with Next `after()` is supported
  for Server Functions and Vercel extends the invocation with `waitUntil`.
  This remains a repository inference until the current outbox worker and
  deployment behavior are reviewed together.
- Deleted structured messages, malformed cards, untrusted attachments, and
  request-context validation are distinct correctness/security concerns and
  must not be released as one opaque UI patch.
- The commit also edits checkout draft documentation and custom-listing UI, so
  it will be split by behavior before implementation.

## Open review groups

1. Remaining messages/UI commits, including structured cards, private
   attachments, archive behavior, and post-response delivery.
2. Search parsing/ranking/UI, with facts separated from estimated relevance.
3. Metrics/privacy, with maker activity disabled until collection and policy
   decisions are explicit.
4. Checkout/refund/package code and SQL as a coordinated compatibility review;
   no candidate migration exists relative to the common base, so app-only money
   changes cannot be assumed deployable.
5. Legal text and consent changes, which remain decisions rather than code-only
   closure.
6. Remaining UI/accessibility/mobile changes against PRs #854/#855 and current
   browser behavior.


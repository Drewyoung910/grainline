# Draft PR reviews

State refreshed against GitHub on 2026-12-08. These are code-review verdicts,
not merge, deployment or Production authorization.

## PR #809 — Safari homepage paint-layer candidate

- Exact head: `0d36af624d7a0d83d4ab679a4f98d0ee5fc76c5a`.
- State: open, mergeable draft; 3 files, +14/-12.
- Exact-head checks: PostgreSQL 16/application, PostgreSQL 17, lock-order,
  review-note concurrency and TLS checks all completed successfully.
- The patch moves the dark readability fade from the fixed header paint layer
  into the scrolling hero. It does not change authentication, data, payments,
  search, messaging or provider behavior.
- No source-level regression was confirmed. The candidate preserves hero copy
  readability and keeps the fixed header's frost/navigation ownership.

### Gate

The PR base is `02e4ad878`, older than current main `2989f1e188`. GitHub says
the draft is mergeable, but its exact-head CI did not test the current-main
integration. Update it onto current main and rerun exact-head checks. Physical
iPhone Safari/installed-PWA acceptance is still required because the connected
review environment exposes only Chromium and the patch exists specifically for
Safari's native browser-chrome paint behavior.

**Verdict: code go; integration and physical-device gate remain.**

## PR #810 — gated private message images

- Current exact head: `5be3aac4884351d4491411c2fef50a7ca9baed17`.
- Base: current main `2989f1e18879e931bdf6e59b580ba33ea0527215`.
- State: open, mergeable draft; 43 files, +1,705/-65 across 8 commits.
- The attachment feature remains behind an unset server flag. Preparation does
  not authorize enabling, a private bucket mutation, legacy-object retirement
  or a Production migration.

### Security and behavior review

- The design keeps metadata in an at-birth FORCE-RLS child table and routes
  upload/send/list/read/export/deletion through fixed participant-bound
  functions. Attachment routing and metadata are derived server-side rather
  than accepted as free-form client authority.
- Upload claims, conversation participation, blocks, message creation, email
  enqueue and cleanup share the reviewed lock/transaction order. Failed sends
  do not strand attachment metadata or a message email.
- Reads are signed and participant-bound; the response projection is bounded.
  Images are capped at six files, 4 MiB input and 8 MiB processed storage. PDFs
  remain disabled instead of shipping without scan/quarantine semantics.
- The application keeps the existing Message body behavior when the feature is
  disabled. No public upload route is reopened.
- The remaining threat boundaries are stated accurately: a participant can
  share a downloaded object or live signed URL; arbitrary compromise of the
  application runtime or private-object credentials is outside database RLS;
  the runtime role can still assert an existing participant id.

### New-head delta review

The prior review covered head `093d76a9f`. The current head adds two commits and
changes only the shared grant auditor, its tests and the remediation checkpoint
(+89/-4). No migration bytes, schema, application runtime or provider behavior
changed.

- `withAppliedDirectMessageEmailOutboxAuthority` now reconstructs the exact
  cataloged enqueue function when its checksum-pinned migration is applied,
  instead of retaining it only when the held source inventory already happened
  to contain it.
- The audit now reads the checksum-pinned private-attachment ledger and expects
  that shared enqueue function when either sealed migration supplies its live
  definition. Pending and drifted ledger states remain excluded or fail closed.
- The set/array reconstruction is deterministic and the focused tests include
  pending, exact and checksum-drifted ledger states. No masking of arbitrary
  functions or grants was introduced.

No new defect was confirmed in this delta.

### Current checks and release gates

- PostgreSQL 16/application full-chain, PostgreSQL 17 production parity, both
  focused proofs, lock-order, review-note-concurrency and TLS checks are green
  on exact head.
- The separately reviewed direct-message email repair must complete first.
- The DirectUpload lifecycle/RLS work is a separate shared-table project and
  must not be silently bundled into this migration.
- Non-public bucket/credential evidence and authenticated private
  upload/send/read/export/deletion smoke remain required before enablement.

**Verdict: current code/design and exact-head CI are sound; release remains
no-go until the stated email, provider and authenticated-smoke gates are
complete.**

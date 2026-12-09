# Deep review of recent Grainline work

## Executive verdict

The recent work does **not** undo Grainline's RLS, role, payment, privacy or
moderation boundaries. Across the merged range I found no blocker, no HIGH
finding, no new charged-without-order path, no cross-user data read, no staff-
PIN bypass and no direct ORM regression against a live FORCE-RLS table.

The changes are not release-perfect. The review confirmed 20 bounded findings:

- 6 MEDIUM;
- 11 LOW-MEDIUM;
- 3 LOW.

The most important problems are product/race and usability defects around shop
readiness, onboarding, cart Back behavior, Guild threshold revocation, checkout
success provider fan-out and embedded-map scrolling. The RLS-specific remaining
gate is a real PostgreSQL runtime/staff-role proof for the dormant Clerk
lifecycle preparation. None of these findings justifies rolling back the recent
UI or security work as a whole.

The recent test work is meaningful: most added test lines execute real
components, routes, helpers or database/release harnesses. Green CI still
overstates safety in specific seams; four tests preserve incorrect behavior and
eleven findings sit just outside their fixtures. The proportional answer is a
small set of targeted behavior tests, not another large testing or release
framework.

## Exact boundary

- Merged target: tree `58640ff4c`, tree-identical to current `origin/main`
  merge `2989f1e18879e931bdf6e59b580ba33ea0527215`.
- Comparison range: `18d25e9d7..58640ff4c`.
- Merged files reviewed: 462, +24,257/-4,026.
- Draft PR #809 reviewed at
  `0d36af624d7a0d83d4ab679a4f98d0ee5fc76c5a`.
- Draft PR #810 refreshed through
  `5be3aac4884351d4491411c2fef50a7ca9baed17`.
- The dirty root checkout was preserved. No source fix, merge, deployment,
  Production migration, credential or provider change was performed.

## Findings by priority

| ID | Severity | Area | Practical impact |
| --- | --- | --- | --- |
| RW-01 | MEDIUM | Guild cron | A resync failure can let stale threshold history revoke a maker without a fresh 30-day grace period. |
| RW-05 | MEDIUM | Cart checkout | Browser Back during session creation can let the late request return the buyer to payment with the address they were replacing. |
| RW-06 | MEDIUM | Checkout success | One valid paid session permits 49 concurrent Stripe reads for attacker-supplied session IDs. |
| RW-12 | MEDIUM | Embedded maps | Fine-pointer wheel/trackpad input zooms the map instead of continuing normal page scroll. |
| RW-14 | MEDIUM | Shop readiness | A complete ship-from address can mark a shop ready even when an active listing has no package data and cannot receive a calculated rate. |
| RW-16 | MEDIUM | Onboarding | A maker can mark setup complete while delivery is explicitly incomplete. |
| RW-02 | LOW-MEDIUM | Buy Now | Immediate reopen can recover a session while close-triggered rollback invalidates it. |
| RW-03 | LOW-MEDIUM | RLS release proof | PGlite/source tests do not prove lifecycle SESSION_USER boundaries as the real runtime/staff roles. |
| RW-07 | LOW-MEDIUM | Cart stock | Different variant keys can overfill listing-wide stock in the cart; checkout refuses it, so it does not oversell. |
| RW-08 | LOW-MEDIUM | Refund UI | One seller panel says issued while the same provider-pending refund is correctly shown as processing elsewhere. |
| RW-09 | LOW-MEDIUM | Reviews/order display | A maximum order with unavailable listings can fan out dozens of locking eligibility reads on one Order. |
| RW-10 | LOW-MEDIUM | Messages | Client UTF-16 counting blocks emoji-heavy messages well below the server's 2,000-code-point limit. |
| RW-13 | LOW-MEDIUM | Map failure | `MaplibreMap` renders fallback without disposing the failed instance until later unmount/change. |
| RW-15 | LOW-MEDIUM | Accessibility | The new one-pixel neutral field-focus cue stays below 3:1 contrast. |
| RW-17 | LOW-MEDIUM | Inventory | Makers with more than 1,000 mixed-status listings can have editable stock silently omitted. |
| RW-18 | LOW-MEDIUM | Blog search | First focus paints fallback topics and then swaps them for fetched topics. |
| RW-19 | LOW-MEDIUM | Commission posting | Successful standalone posting leaves the guard's duplicate form in Back history. |
| RW-04 | LOW | RLS documentation | Coverage docs still describe merged lifecycle source as unmerged. |
| RW-11 | LOW | Review uploads | The picker can upload more files than the review's remaining photo slots and discard the extras. |
| RW-20 | LOW | Release observability | The live public HTML lacks the intended release-commit marker, so rendered acceptance cannot be tied to an exact SHA. |

Full trigger/evidence/fix descriptions are in `COVERAGE.md` and the domain files.

## What held

### Identity, RLS and privacy

- The dormant Clerk lifecycle preparation keeps runtime/staff boundaries and
  does not change live behavior. No changed direct Prisma access reaches a live
  FORCE-RLS table.
- Account deletion/export, private attachments, message participants, blocked
  actors and staff-only paths retain their reviewed authorities.
- Production activation is still separated from green CI. The one missing proof
  is RW-03; it is a release gate, not evidence of a live bypass.

### Payments, checkout and order recovery

- No charged-without-order, double-refund, price-trust or oversell path was
  confirmed. Checkout remains authoritative for listing-wide stock and provider
  totals.
- Refund, shipping, Case, label and staff evidence transitions retain their
  actor checks, transaction boundaries and recovery semantics.
- RW-05/RW-06 should be fixed before marketplace launch or meaningful traffic;
  they do not imply an existing unauthorized charge.

### Messaging, email and uploads

- The direct-message email repair, stale unsubscribe recheck and participant-
  bound message reads retain privacy and lock ordering.
- Upload ownership and private-object planning do not reopen a public message
  upload route. Draft PR #810 remains disabled and release-gated.

### UI and product behavior

- Search/filter request ownership, navigation retirement, listing-card travel,
  listing gallery, review redesign, Messages layout, buyer/Workshop/Admin shells
  and legal/support surfaces were traced and behavior-tested.
- Available Chromium checks at 360, 390, 768, 1024 and 1440 px found no
  horizontal overflow or browser-console errors on the sampled public routes.
- The homepage top plane, mobile 4:5 listing gallery, desktop full-photo
  composition, compact Commission controls and Support/legal forms render
  coherently.
- Safari, installed PWA and signed-in/payment browser acceptance remain outside
  the available environment and are not silently claimed.

## Draft verdicts

- **PR #809:** code go; update its older base onto current main, rerun exact-head
  checks and perform physical Safari/PWA acceptance before merge.
- **PR #810:** current code/design and exact-head CI are sound, including its
  latest audit-only delta. Release remains no-go until the email repair,
  private bucket and authenticated private-object smoke gates are complete.

See `draft-pr-reviews.md` for the exact-head evidence and limitations.

## Necessary, useful and worth it: next sequence

1. Fix the six MEDIUM findings in cohesive domain changes:
   - Guild fail-closed threshold evaluation;
   - cart/checkout race and provider-read bound;
   - delivery readiness plus onboarding completion;
   - embedded-map activation behavior.
2. Fix the low-medium issues while touching their owning components, grouping
   them by domain. Do not open a separate release project for each UI defect.
3. Add the targeted behavior tests listed in `test-effectiveness.md`. Keep the
   useful structural wiring tests; correct the four that currently lock bad
   behavior.
4. Run the real-role lifecycle proof and correct the RLS status docs before any
   lifecycle activation. This is the only new RLS/release machinery justified
   by this audit.
5. Update PR #809 and perform the physical-device check. Let PR #810 finish its
   existing gates; do not combine DirectUpload activation or legacy-object
   retirement into it.
6. Restore exact live release provenance through the shared deployment
   contract. Do not create another table- or release-specific workflow.

This sequence moves the product forward without revisiting already-proved RLS
areas or turning bounded application defects into another months-long security
framework.

## Evidence files

- `COVERAGE.md` — scope, state and full finding descriptions.
- `identity-account.md`
- `rls-database-boundary.md`
- `checkout-cart-stripe.md`
- `orders-refunds-cases.md`
- `messaging-notifications-email-uploads.md`
- `listings-seller-catalog-reviews-blog-commissions.md`
- `admin-moderation-support-cron-ops.md`
- `release-tooling-migrations-ci-rollback.md`
- `ui-motion-accessibility-responsive.md`
- `test-effectiveness.md`
- `draft-pr-reviews.md`

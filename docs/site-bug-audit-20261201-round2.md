# Site bug audit — 2026-12-01, round 2

## Scope and boundary

This pass reviewed buyer checkout, seller sales, uploads, account deletion,
notifications, staff moderation, public legal access, admin navigation, support,
and report/block interactions. Work was performed only in the isolated
`codex/site-bug-audit-20261201-round2` checkout from remote main
`a1539a0effa8b5e5054e47cd147ea05c6e97d97e`. The dirty main checkout was not
modified.

The completed RLS release was not reopened. No merge, deployment, Production
migration, provider change, credential change, or database mutation was
performed.

## Verified findings fixed

- Lost connectivity could leave admin review deletion permanently disabled,
  leave admin email stuck on `Sending...`, or reject moderation/review actions
  without any user-visible explanation. The affected review delete, listing
  review, ban, undo, and email controls now recover their pending state and
  surface a network failure.
- A post-Clerk account anonymization failure redirected to a page that always
  claimed deletion was complete. The terminal page now distinguishes the
  support-required state and explains that Grainline anonymization is still
  unfinished.
- A sign-out failure after the irreversible account-deletion response fell
  into the generic deletion error path and invited a destructive retry. That
  post-deletion transition now falls back to the correct terminal URL without
  relabeling the deletion as failed.
- A transient notification mark-read failure prevented the notification's
  primary navigation. The optimistic read state is still restored on failure,
  but the validated target now opens regardless.
- Geo blocking made the public Privacy Policy, Terms, and Accessibility
  Statement unavailable outside the US. Those exact disclosure paths now
  bypass the marketplace geo block; browse and cart remain blocked.
- EMPLOYEE staff saw ADMIN-only Users and Audit links that redirected them out
  of the admin workspace. Desktop and mobile navigation now omit those links
  unless the staff role is ADMIN.
- When a later file in a multi-file upload failed, files already uploaded and
  verified were discarded from form state. Partial successes now reach the
  consumer before the error and remain visible in their original order.
- Listing, gallery, and commission uploaders accepted more files than their
  remaining form slots, uploaded all of them, then silently truncated the
  saved list. The shared uploader now rejects excess selection before any
  upload and each consumer supplies its remaining capacity.
- Gift note and wrapping controls stayed editable while a held Stripe checkout
  retained older gift metadata. Held and processing checkouts now disable all
  gift controls and explain the required cancel/status action.
- Pending Stripe refunds were simultaneously labelled `Refund processing` and
  `Refund issued`, including a claim that money had already been deducted.
  Seller list and detail views now reserve issued, negative, and deducted copy
  for finalized refunds.
- Successful support and privacy requests replaced the focused form without
  announcing the receipt. The receipt is now a polite atomic status and its
  heading receives focus.
- The report/block portal opened without moving or containing focus, lost focus
  when switching to the report form, and did not announce success. It now
  reuses the existing dialog focus trap, handles Escape and restoration,
  focuses each view, cleans up its close timer, and announces completion.

## Validation evidence

- Consolidated changed-surface matrix: 196 tests passed, 0 failed.
- TypeScript: `npx tsc --noEmit` passed.
- ESLint over every changed TypeScript/TSX/test file passed.
- `git diff --check` passed.
- No database-backed, deployment, provider, or Production command was run.

The first exact-head CI run failed closed at the legacy reviewed-production
middleware fingerprint after the three legal disclosure paths were added to
the geo bypass. The complete middleware diff was reviewed: the only change was
adding `/privacy`, `/terms`, and `/accessibility` to `isGeoAllowedPagePath`;
the temporary RLS context-gate route and exemption remain absent. The reviewed
fingerprint was therefore repinned from
`d5d1e798613f56e5ed5844ea5a221aabc899ebec36f9b9251db71c8c29bcbe85`
to the exact current middleware bytes,
`a4149e903c397aa873b8a189448ab7035b73856b665a3f6a5a1658bd54915775`.
The 342-case targeted deploy-guard suite passed before the candidate was
updated. The checkout-receipt release verifier advanced past the middleware
fingerprint and then stopped at its expected local-tree boundary because the
isolated CI migration inventory is not reproduced in the full development
checkout. The full chain was not restarted locally.

## Verified follow-up queue

These findings were reproduced from source but intentionally kept out of this
patch because each needs its own stateful or authority-focused change:

- Messages arriving in an already-open visible thread remain unread until a
  later navigation. The fix needs visibility-aware, debounced read updates and
  notification-count synchronization.
- Notification rows on the full notifications page neither mark one item read
  nor use valid `ul > li > link` structure. This needs a small client row with
  failure-tolerant navigation.
- Browse accepts the contradictory `MADE_TO_ORDER` plus `ships within` filter,
  while catalog authority can never match both. Server normalization and both
  filter UIs must agree on one transition rule.
- Local commission scope is offered to buyers without the seller-profile
  coordinates required by the API. The UI needs a truthful eligibility path
  or a supported buyer-location authority.
- Archived ACTIVE listings can occupy a featured-listing slot even though the
  public profile excludes them. Both the editor query and atomic toggle
  authority need the same public-eligibility fence.
- The workshop gallery alt-text dialog still lacks the repository's existing
  dialog focus management and a programmatic textarea label.
- Buyer delivery confirmation uses a native POST whose refusal responses are
  JSON, so a stale-state rejection navigates away from the order page. It needs
  the existing fetch-and-inline-error form pattern.

## Remaining release gates

1. Review the complete isolated diff.
2. Commit and run exact-head CI for the candidate branch.
3. Keep merge, deployment, and all Production actions separate from this
   preparation checkpoint.

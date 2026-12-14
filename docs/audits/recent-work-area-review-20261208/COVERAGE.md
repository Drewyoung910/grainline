# Recent Work Area Review — 2026-12-08

## Authority and boundaries

- Review target: merged tree `58640ff4c`, which is tree-identical to current `origin/main` merge `2989f1e18879e931bdf6e59b580ba33ea0527215`.
- Merged comparison range: `18d25e9d7..58640ff4c`.
- Drafts reviewed separately: PR #809 at `0d36af624d7a0d83d4ab679a4f98d0ee5fc76c5a`; PR #810 refreshed through `5be3aac4884351d4491411c2fef50a7ca9baed17`.
- This is a review branch only. No merge, deployment, Production migration, provider change, or root-checkout cleanup is authorized or performed.
- Existing dirty root checkout is preserved.

## Review method

For every domain:
1. Inventory every changed file and commit in the range.
2. Trace entry points through shared libraries, database functions, grants/RLS policies, and external-provider calls.
3. Compare new behavior with predecessor behavior and documented product promises.
4. Inspect negative paths, retries, races, partial failures, idempotency, and rollback/recovery.
5. Evaluate tests for actual execution rather than source-text assertions.
6. Check usability, accessibility, privacy, and operational consequences.
7. Record confirmed findings with exact trigger, impact, evidence, and a proportional fix.

## Coverage ledger

| Area | Status | Scope/results |
| --- | --- | --- |
| 0. Scope, provenance, recent branches | COMPLETE | 462 merged files; recent Claude/UI commits are ancestors of merged head; draft PRs #809/#810 isolated; superseded message-email patch accounted for. |
| 1. Identity, Clerk lifecycle, account deletion/export | COMPLETE | Dormant preparation is structurally sound; no live behavior change. Real-role execution proof and exact status-doc correction required before activation. See identity-account.md. |
| 2. RLS, grants, direct database access | COMPLETE | No changed direct Prisma dependency on a live FORCE-RLS table; lifecycle authority is consistently split across runtime/staff roles and audited. Real-role execution remains RW-03. See rls-database-boundary.md. |
| 3. Checkout, Stripe, cart, reservations | COMPLETE | No new charged-without-order or oversell path. Four bounded findings: Buy Now rollback/reopen, browser-Back creation race, receipt Stripe fan-out, and inherited shared-stock add mismatch. See checkout-cart-stripe.md. |
| 4. Orders, refunds, shipping, cases | COMPLETE | Security and money boundaries hold. Two bounded composition/scalability findings: pending seller-refund panel contradiction and locking review fan-out. See orders-refunds-cases.md. |
| 5. Messaging, notifications, email, uploads | COMPLETE | Actor and privacy boundaries hold; direct-message release and unsubscribe locking are sound. Two bounded findings: Unicode message length mismatch and residual over-upload of review photos. See messaging-notifications-email-uploads.md. |
| 6. Listings, seller, catalog, reviews, blog, commissions | COMPLETE | Listing/seller/catalog/review/blog/commission boundaries held. Four confirmed findings: Guild stale-threshold revocation, embedded-map wheel hijack, failed-style MapLibre instance leak, and a shop-readiness false positive when package data is absent. See listings-seller-catalog-reviews-blog-commissions.md. |
| 7. Admin, moderation, audit, support, cron/ops | COMPLETE | Staff/PIN/role boundaries, undo recovery, support/email recipient checks, moderation writes, label evidence, Guild actions, and the changed cron were traced. Only RW-01 is material. See admin-moderation-support-cron-ops.md. |
| 8. Release tooling, migrations, CI, rollback | COMPLETE | The single-migration message repair, exact inspector, CI tail replay, role convergence, lifecycle migration, grant catalogs, query-frontier pins, and recovery behavior were reviewed. No new release blocker; RW-03/RW-04 remain gates. See release-tooling-migrations-ci-rollback.md. |
| 9. UI, motion, accessibility, responsive behavior | COMPLETE WITH DEVICE LIMIT | All source/domain subareas and the available Chromium rendered pass are complete: 360, 390, 768, 1024 and 1440 px public layouts showed no horizontal overflow or browser-console errors; listing phone/desktop composition, header/hero, support/legal, browse and commission states were inspected. No Safari/WebKit or physical PWA surface was available. See ui-motion-accessibility-responsive.md. |
| 10. Test effectiveness and missing behavior tests | COMPLETE | 135 changed test/support files: most added lines execute real components, routes, helpers or database/release harnesses; 65 small structural guard files remain limited to wiring contracts. Four tests preserve wrong behavior and the confirmed gaps are mapped to proportional behavior tests. See test-effectiveness.md. |
| 11. Draft PR #809 | CODE GO / DEVICE GATE | Exact-head CI green and patch sound; base predates current main, so update/rerun, then perform physical Safari/PWA acceptance. See draft-pr-reviews.md. |
| 12. Draft PR #810 | CODE GO / RELEASE NO-GO | Current 5be3 delta is audit-only and sound; all exact-head checks are green, and the feature must remain disabled through email repair, private-bucket and authenticated smoke gates. See draft-pr-reviews.md. |

## Confirmed findings

### RW-01 — Guild revocation continues after threshold resynchronization fails

- Severity: MEDIUM
- File: `src/app/api/cron/guild-member-check/route.ts`
- The cron catches a failed threshold resync and still calls revocation. A stale historical `listingsBelowThresholdSince` can therefore cause immediate revocation after a later drop below five listings instead of a fresh 30-day grace period.
- Proportional fix: fail closed for listing-threshold revocation on resync failure, or atomically refresh and evaluate in one database operation.

### RW-02 — Buy Now reopen can race established-session rollback

- Severity: LOW-MEDIUM
- File: `src/components/BuyNowCheckoutModal.tsx`
- Closing an established checkout fires rollback asynchronously and clears state. Immediate reopen can recover the still-open session before rollback expires it, leaving the payment UI with a session that is invalidated underneath it.
- No charge-without-order path was found.
- Proportional fix: track established-session rollback and block recovery until it settles.

## Verification already complete

- All 133 changed test files (plus two changed test helpers) passed in an appropriate Git-backed or archive-backed environment.
- Focused checkout, unsubscribe, transaction-gate, Clerk lifecycle, Guild runtime, and private-attachment tests passed.
- Merged tree and current main tree are identical.
- Diff whitespace checks are clean.
- Read-only Production inspection found no immediate public-page regression in the sampled homepage, browse/filter, and listing states.
- The canonical security-diff scanner failed internally to recognize valid worktrees, so exact manual diff review, source tracing, and executable tests are the primary evidence.

### RW-03 — Clerk lifecycle role boundaries lack an executed real-role proof

- Severity: LOW-MEDIUM release-readiness gap
- PGlite neutralizes the SESSION_USER checks and the remaining tests inspect source/grants. Activation needs PostgreSQL execution as the real runtime and staff roles.

### RW-04 — RLS coverage documents still say the merged lifecycle source is not merged

- Severity: LOW operational risk
- Correct the authoritative matrix to distinguish merged source from unapplied Production preparation and unwired activation.

### RW-05 — browser Back does not invalidate cart session creation

- Severity: MEDIUM correctness/usability
- While seller sessions are being created, browser Back can move to the address step without bumping `checkoutAttemptRef`. The old request later navigates back to payment and can use the address the buyer was trying to replace.

### RW-06 — checkout success accepts a 49-call Stripe fan-out from the URL

- Severity: MEDIUM availability/security
- A signed-in buyer with one paid session can repeatedly supply 49 arbitrary valid-looking session IDs, causing concurrent Stripe retrievals before ownership/group rejection.

### RW-07 — cart add computes stock per option line while stock is per listing

- Severity: LOW-MEDIUM product correctness; inherited gap
- The cart display now detects shared-stock overflow, but add and anonymous merge can still overfill the cart across different variant keys. Checkout refuses it, so no oversell occurs.

### RW-08 — seller refund panel can contradict provider-pending state

- Severity: LOW-MEDIUM usability/recovery clarity
- A provider-pending refund correctly reads as processing in the header and receipt, but the same seller page passes raw `RECORDED` state to the panel and renders green “Refund issued” copy.

### RW-09 — hidden-listing review display performs many locking reads on one order

- Severity: LOW-MEDIUM availability/scalability
- A maximum-size delivered order whose listings later become unavailable can cause dozens of concurrent eligibility calls that all acquire a lock on the same Order row. The display path needs a batched non-locking authority; the write transaction should retain the lock.

### RW-10 — message composer counts UTF-16 units while the server counts characters

- Severity: LOW-MEDIUM usability/internationalization
- Emoji-heavy messages can be blocked around half the server's documented 2,000-character limit. Use the shared code-point counter and keep the server authoritative.

### RW-11 — review photo picker uploads beyond the remaining attachment slots

- Severity: LOW resource/UX residual
- Multi-file review uploads now preserve the common case, but the picker still accepts the endpoint-wide maximum instead of the number of remaining review slots. Extra files are uploaded and then discarded from the review.

### RW-12 — embedded desktop maps once again capture ordinary page scrolling

- Severity: MEDIUM usability/accessibility regression
- Files: `src/lib/mapWheelGuard.ts`, `src/components/MapCard.tsx`, `src/components/AllSellersMap.tsx`
- The earlier change in this same range installed a guard so a vertical wheel or two-finger trackpad gesture continued scrolling the page until the visitor deliberately activated the map. The final implementation replaces that guard with `map.scrollZoom.enable()` for every fine pointer. Moving the pointer over an embedded map therefore makes ordinary wheel/trackpad scrolling zoom the map and strand the page at that section.
- Proportional fix: restore deliberate activation for embedded maps (click/focus, with a clear hint) or require the platform cooperative gesture. Full-page maps can retain immediate wheel zoom.

### RW-13 — `MaplibreMap` leaves a failed map instance running behind its fallback

- Severity: LOW-MEDIUM resource and recovery correctness
- Files: `src/components/MaplibreMap.tsx`, `src/lib/mapSupport.ts`
- The new initial-style watcher switches the rendered element to `MapFallback` when the remote style fails, but `MaplibreMap` ignores the watcher's cleanup and does not remove the MapLibre instance in the failure callback. A state-only rerender does not run the effect cleanup, so the detached map can keep listeners/network work until the component later unmounts or its coordinates change. `MapCard` handles this same lifecycle correctly with an idempotent `dispose()`.
- Proportional fix: use the same single idempotent disposer in `MaplibreMap`, calling it from both the style-failure callback and the effect cleanup; stop the watcher as part of disposal.

### RW-14 — shop readiness can say buyers can check out when no shippable rate exists

- Severity: MEDIUM product correctness/usability
- Files: `src/lib/sellerDeliveryReadiness.ts`, `src/app/dashboard/page.tsx`, `src/app/dashboard/onboarding/page.tsx`, `src/app/api/shipping/quote/route.ts`
- `sellerDeliveryReady()` returns true from a complete ship-from address alone. Listing package dimensions are optional, however, and the dashboard/onboarding call does not inspect the shop's active listings. A shop whose active listing and shop defaults both lack package weight or any dimension is therefore labeled "Shop open" / "Your shop is ready," while the shipping quote exits with `rates: []` before contacting Shippo.
- The focused test explicitly locks in the false assumption that a listing package *can* supply the missing data without proving that every purchasable listing actually does.
- Proportional fix: compute readiness from the effective delivery path. Flat rate or pickup is shop-scoped; calculated shipping requires a complete address plus either complete shop defaults or proof that every currently purchasable listing has complete package data. Keep checkout authoritative and add an executed quote test for the address-only/no-package shop.

### RW-15 — quiet text-field focus is too subtle to remain reliably visible

- Severity: LOW-MEDIUM accessibility regression
- File: `src/app/globals.css`
- The new sitewide text-entry focus rule removes the former halo and leaves a one-pixel `#a8a29e` border. It measures 2.52:1 against white, 2.32:1 against the cream canvas, and only 2.04:1 against the ordinary neutral border, below the 3:1 visible-focus contrast threshold.
- Proportional fix: keep the neutral, non-brown design but strengthen the border/cue enough to reach 3:1 without changing field geometry.

### RW-16 — onboarding can be completed while its new delivery requirement is still missing

- Severity: MEDIUM product correctness/usability
- Files: `src/app/dashboard/onboarding/OnboardingWizard.tsx`, `src/app/dashboard/onboarding/actions.ts`
- The revised final step correctly shows delivery as incomplete and says buyers cannot check out, but its **Go to My Dashboard** button is disabled only for Stripe or a missing listing. The server completion action enforces the same two conditions and never checks delivery. A maker can therefore dismiss onboarding permanently while the first live listing has no usable delivery path.
- This is distinct from RW-14: it reproduces even when `deliveryReady` is correctly `false`; RW-14 separately makes some address-only shops incorrectly appear ready.
- Proportional fix: include authoritative delivery readiness in `completeOnboarding()` and the button state. Keep the dashboard reachable through an explicit non-completion path if the product intentionally allows makers to leave setup early, rather than marking the checklist complete.

### RW-17 — Workshop inventory still silently truncates a large maker's editable stock

- Severity: LOW-MEDIUM growth correctness/usability
- File: `src/app/dashboard/inventory/page.tsx`
- The recent fix raises the owner-summary cap from 100 to 1,000 so sold history is less likely to hide live pieces, but the page still fetches a mixed-status slice, filters sold rows afterward, and presents the remaining counts as complete. A maker with more than 1,000 non-archived in-stock-type records can still have active or sold-out pieces disappear from Inventory with no pagination or truncation notice.
- The stock mutation path itself remains safe; the missing rows are an operability problem, not an authorization or oversell path.
- Proportional fix: page active and sold-out inventory explicitly (or add a database status exclusion before the limit) and keep watcher counts batched per visible page. Do not raise the cap again.

### RW-18 — blog search replaces its first visible topic set after focus

- Severity: LOW-MEDIUM usability; inherited defect left open by the recent search work
- File: `src/components/BlogSearchBar.tsx`
- With an empty cold search, focus starts the popular-tags request and opens the
  dropdown immediately. `visiblePopularTags` therefore renders the four local
  fallback topics. A successful response then replaces those rows while the
  visitor is looking at or moving toward them. Later openings are stable, which
  matches the previously reported first-open-only result swap.
- Proportional fix: use the same stable first-load ownership as global search:
  show a loading presentation until the first owned response, using the fallback
  only on failure or after an intentional timeout. Add a rendered first-focus
  test; the current search tests cover typed requests but not this transition.

### RW-19 — a successful standalone commission post leaves a duplicate form in Back history

- Severity: LOW-MEDIUM navigation regression
- Files: `src/app/commission/new/CommissionRequestPageForm.tsx`,
  `src/hooks/useUnsavedChangesGuard.ts`
- Dirtying the standalone form pushes a duplicate `/commission/new` history
  entry. Success marks the form clean and calls `router.push("/commission")`
  without releasing that entry, even though the shared hook documents that the
  caller must release and replace when leaving. Pressing Back from the board
  therefore returns to a cleared request form rather than the page that preceded
  request creation.
- Proportional fix: call `releaseHistoryGuard()` and use `router.replace()` when
  success sits on the guard entry, matching the dialog's cleanup semantics. Add
  a browser-history test for dirty -> successful post -> Back; the current test
  only checks that the hook is imported.

### RW-20 — the live public surface does not expose its release commit marker

- Severity: LOW release-observability gap
- Files: `src/app/layout.tsx`, deployment environment/release proof
- The layout emits `grainline-release-commit` only when one of the two release
  environment variables contains a full SHA. The current public site exposes no
  such meta element, so rendered acceptance cannot be bound to the reviewed
  source commit even though the page visibly contains the recent redesign.
- The existing test proves the source contains the mechanism and exercises a
  mocked live surface. It does not prove that the deployed environment actually
  supplies the marker.
- Proportional fix: make the build fail when a Production deployment lacks a
  valid commit SHA, or add an exact post-deploy proof against the real public
  alias. Do not add another per-release workflow; this belongs in the shared
  deployment contract.

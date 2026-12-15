# Deferred Launch Backlog

This tracker turns the audit ledger's deferred count into executable launch
work. As of audit_closed Entry 517, the ledger has 87 deferred
product/design/ops/legal findings and 0 unvetted raw allegations. That count is
historical per-finding accounting from Entry 517; the table below is current and
groups the work into the cohesive sections we should finish one at a time.

`docs/launch-checklist.md` remains the canonical master checklist for official
launch readiness. This file owns the audit-deferred backlog only; launch legal,
vendor, deploy, smoke-test, SEO, and business gates still live in the launch
checklist unless a row below explicitly links to them.

Deferred does not mean ignored. A deferred item must have a closure artifact:
source fix plus tests, runtime evidence, dashboard screenshots, legal/product
decision, or a written non-launch acceptance decision. If a deferred item proves
to be a source defect during execution, fix it and add focused tests instead of
leaving it in this file.

## Working Rules

September 7 broad-review additions and the resumed Order sequence are indexed in
[Order audit resume triage](order-audit-resume-triage-20260907.md). The older
per-finding totals above do not include these new packets. Their findings remain
open unless individually verified and closed; financial/security release blockers
must not be silently treated as post-launch deferrals. Full evidence is preserved
outside the temporary candidate at the explicit paths in that record.

Stock consistency implementation and its browser-recovery/retention limitations
are recorded in [the F02/F03 runbook](listing-stock-consistency-correction.md).
These defects remain activation blockers until release acceptance, not post-launch
deferrals. Future support receipt lookup and retention need explicit designs that
preserve in-window receipts and reconcile lost identities without fresh-ID retries.

CASE-04/05 implementation, remaining proof gates and deadline boundaries are in
[the Case lifecycle runbook](case-lifecycle-correction.md). A committed objection
must escape auto-close; silence still follows the existing seven-day policy.
Separate deadline/terms/legal alignment remains a launch decision, not a waived
finding or an implicit change to automatic dismissal behavior.

- Finish one cohesive section before opening a broad new security/audit slice,
  unless CI is red, Drew redirects the work, or a blocker in that section needs
  external evidence.
- Do not add a new deferred category without adding or updating a row here with
  closure criteria.
- Keep launch blockers separate from post-launch hardening. If we intentionally
  launch with a non-blocker open, record the decision and the reason.
- Claude/Fable/agents may propose evidence gaps, but Codex must verify the
  current repo state and own any source changes or closure claims.
- Before calling the launch evidence backlog complete, run the launch evidence inventory
  (`npm run audit:launch-evidence`) against the retained artifact bundle and
  manual evidence manifest.

## Status Labels

- `Launch blocker`: close before accepting live marketplace transactions.
- `Conditional blocker`: close before enabling the named feature, provider
  mode, or RLS table policy.
- `Decision required`: Drew, legal, accounting, or ops must choose and record a
  posture before closure.
- `Post-launch hardening`: not a current launch blocker under existing caps and
  disabled features, but should stay tracked.

## Current Grouped Backlog

| Section | Status | What is deferred | Closure criteria |
| --- | --- | --- | --- |
| Dev-only lint dependency advisory | Closed in source candidate | The two bounded high-severity build/lint exceptions expired in November 2026. The current dependency audit reports no high or critical advisory, so the stale exception code has been removed rather than extended. | `npm run audit:dependencies` passes with zero high or critical findings, and synthetic high/critical reports remain fail-closed with no allowlist. |
| Stripe refund runtime reconciliation | Launch blocker | Runtime/backfill proof beyond first-party orphan ledgers and local transfer-reversal evidence. | Test-mode refund scenarios produce matching Stripe refund, transfer reversal, `OrderPaymentEvent`, admin detail, and Sentry/audit evidence; any drift has a backfill or written reconciliation plan. |
| Stripe partial-refund reconciliation | Launch blocker | Live proof that partial connected-seller refunds reverse seller transfers correctly under the manual `transfer_data.amount` checkout model. | Stripe test-mode partial refund artifacts confirm buyer refund amount, transfer reversal amount/id, platform-funded remainder when relevant, and local ledger metadata. |
| Shipping label clawback reconciliation | Launch blocker | Runtime proof/dashboard reconciliation for Shippo label purchase plus Stripe transfer reversal retry/manual-review paths. | Test-mode label purchase covers successful reversal, missing transfer, reversal failure/retry, exhausted retry/manual review, and admin flagged-order visibility. |
| Stripe webhook subscriptions | Launch blocker | Provider evidence for the platform snapshot, Connect v2 account and separately signed classic Connect payout surfaces, exact event subscriptions, source scope and secret matching. The 2026-08-08 test-mode read-only artifact failed: classic is missing 11 handled events and has four extras; v2 has three unused `account_person` events. The original classic expectation also mixed platform-account and connected-account sources. | Implement and prove the three-surface contract in `docs/stripe-webhook-provider-topology-audit.md`; correct the provider event sets in a separate reviewed boundary; require `npm run audit:stripe-webhooks` to pass for all exact URLs, modes and event families; and retain sanitized provider/deploy evidence for distinct `STRIPE_WEBHOOK_SECRET`, `STRIPE_V2_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET` bindings because Stripe does not return endpoint secrets after creation. |
| Stripe Connect v2 loss-liability | Decision required | Ops/legal/accounting posture for Accounts v2 responsibility allocation and marketplace loss liability. | Counsel/accounting decision recorded in the legal risk register or launch records; any required product copy or operational control is implemented. |
| Marketplace fee and negative-balance recovery | Launch blocker | Drew selected transparent maker liability for refunds, disputes, labels and other maker-caused negative balances, with recovery from future earnings and Stripe-supported methods. The exact customer-facing fee formula, accounting treatment, debt cap, suspension thresholds and recovery authorization are not implemented. A Stripe payout debit card is not assumed chargeable; any backup card needs a separately authorized SetupIntent/PaymentMethod flow. | Accounting/legal approve one disclosed deterministic fee method or a reviewed post-charge reconciliation design; the app records exact components; negative balances retain payouts and permit sales only while fulfillment is healthy and debt declines; fraud, no progress or the approved cap suspends sales; tests and operator evidence cover recovery without claiming Grainline has zero residual loss risk. |
| Delivery-based seller payout holds | Launch blocker | Drew selected holding seller earnings until carrier delivery or the approved pickup/receipt equivalent. `docs/launch-money-lifecycle-design-20261202.md` selects the smaller destination-charge plus connected-balance manual-payout design and adds a read-only schedule verifier. No payout mutation or release ledger is implemented yet, and a manual schedule remains bypassable unless Express seller-initiated manual/instant payouts are disabled. | Implement the fixed-authority payout-attempt ledger and oldest-first release worker; bind delivery/pickup, case/dispute/refund/label/deauthorization holds; expand signed payout lifecycle reconciliation; require `npm run audit:stripe-payout-holds` plus retained Stripe Dashboard evidence that sellers cannot self-payout; then prove held, paid, failed, retry and negative-balance scenarios in test mode. |
| Fulfillment closure and high-value order rules | Decision required | Carrier-delivery authority, unsupported-carrier/manual tracking, pickup-code confirmation, automatic completion timing, insurance/signature thresholds, maximum processing time and high-value order limits remain partly undecided. | Drew records the remaining thresholds and exceptions; Terms/help copy and fixed authorities agree; behavior tests cover shipped, pickup, late, disputed, lost and never-confirmed orders before marketplace launch. |
| Address verification and public geocoding | Closed in source candidate | Buyer shipping and seller ship-from addresses now use validated manual entry; the private-address autocomplete route and component are removed. The remaining Nominatim integration accepts only a broad workshop city/state or ZIP query. | Focused source tests prove private-address forms have no autocomplete/provider path, the public private-address route is absent, and Privacy copy matches the bounded workshop-location behavior. Reconfirm those facts on the deployed launch commit. |
| Exact seller-map pin legal activation | Conditional blocker | Source preparation now defaults old map opt-ins to approximation and requires separate versioned exact-pin consent in `SellerProfilePrivate`. The live Terms/Privacy text still promises approximate-only display, so the exact option cannot be activated from this source candidate alone. | Attorney-reviewed Terms/Privacy/help copy names every public surface and withdrawal behavior; the consent UI is released with the database migration; no old opt-in is grandfathered; coordinate/radius/map changes revoke consent; production proof shows direct consent writes denied and exact output only for the current version. |
| Transactional email preference cleanup | Conditional blocker | Drew selected that operational messages are always attempted independently of marketing preferences, but delivery cannot be guaranteed and current preference/copy behavior still needs reconciliation. | Classify each template as transactional or marketing; unsubscribe/preferences affect only allowed categories; copy says “attempted” rather than guaranteed; retry, suppression and provider-failure behavior is proved. |
| Deleted-seller email redaction claim binding | Post-launch hardening | `grainline_email_outbox_redact_deleted_seller` verifies that the transaction-local actor owns the seller profile, so ordinary app bugs cannot target another maker. It is not bound to an active account-deletion side-effect claim, and therefore adds no protection if the ordinary runtime credential is stolen and used to impersonate that owner. | Replace the owner-only call with the active deletion side-effect id, generation, and token, or complete the broader signed database identity boundary; prove an owner cannot invoke redaction outside deletion while the claimed deletion path still redacts every seller-source outbox row. |
| Stale remote branches | Post-launch hardening | Explicit review/prune of stale remote branches, especially old feature branches that should not be merged as-is. | Branch list reviewed; stale branches deleted or documented; any reusable diff is rebased/cherry-picked onto current `main` and re-audited. |
| Round 10 cache/state-machine designs | Decision required | Product designs that require behavior choices rather than more source guardrails. | Each remaining design is accepted, rejected, or converted into a concrete implementation issue with tests. |
| Runtime query plans | Post-launch hardening | EXPLAIN-dependent validation beyond current source indexes and query-shape guardrails. | Production-like seed/cardinality run records EXPLAIN plans for public discovery, seller pages, search suggestions, admin queues, and other high-traffic queries; indexes or query changes added if needed. |
| Account-closure checkout sweep scale | Conditional blocker | The isolated ORD-A24 closure adapter scans at most ten pages/1,000 Sessions from two hours and throws on unfinished pagination. Large expiry/restoration batches may exceed the v2 route's 30-second limit; repeated inline scans are not a high-volume work queue. | Before sustained volume approaches that bound or route latency threatens the deadline, move exact account-bound session work to a durable cursor/job with generation fencing; prove progress across deadlines, provider ambiguity, replacement accounts and stock-repair handoff. The prelaunch route smoke must exercise the bounded adapter and report timeouts honestly. This is not a new table-grant requirement for core Order activation. |
| Provider-side privacy erasure | Launch blocker | Clerk/Stripe/Resend/R2/provider-held copy handling for account deletion and legal requests. | Live or staging privacy-request runbook evidence shows what is deleted, retained, retried, or manually requested from providers; legal retention exceptions are recorded. |
| Cross-seller AI duplicate detection | Decision required | Product/privacy design for AI duplicate-detection across sellers. | Decide whether to ship, defer, or remove the feature; if shipped, document data scope, retention, abuse handling, and owner-visible effects. |
| Durable checkout-group semantics | Decision required | Product semantics beyond current grouped ready-lock/reservation resume and completed-session filtering. | Decide whether one buyer-facing cart checkout should remain per-seller orders/receipts or gain a durable checkout-group model; implement before changing receipt/refund semantics. |
| High-scale BigInt and counters | Post-launch hardening | BigInt modeling for individual order/item cents fields and high-volume listing analytics counters beyond existing caps. | Traffic/revenue threshold chosen; migration plan or explicit deferral recorded; current caps remain tested. |
| Historical shipping-rate currency drift | Conditional blocker | Live-data reconciliation for historical seller shipping-rate currency drift. | `npm run audit:shipping-currency` passes against production data with a retained sanitized artifact, or written not-applicable evidence is retained if no historical seller/listing/order data exists before launch. |
| Continuous production RLS posture canary | Launch blocker | Ops health continuously checks SavedSearch only; other accepted RLS tables have release-time postflights but no recurring production posture/grant drift signal. | One sanitized aggregate canary verifies every matrix row marked live still has expected ENABLE/FORCE posture and ordinary-runtime authority class, without retaining row contents or identifiers; alerting and failure evidence are proved. |
| Clerk staff/security controls | Launch blocker | Staff/admin MFA, breached-password, multi-account/spam dashboard evidence. | Active Clerk plan settings captured; unavailable controls get documented exceptions; staff/admin MFA or enforcement plan is retained. |
| Ban/unban Clerk desired-state convergence | Launch blocker; source preparation ready | `20261202020000_prepare_user_clerk_lifecycle_sync` now prepares a private per-user desired generation, exact admin-audit correlation, isolated claim/finalize operations, and a dormant Clerk worker. The ordering proof shows a newer opposite state waits for the active provider call and then wins; elapsed claims are intentionally not stolen because a late old Clerk request could otherwise overwrite the newer result. Nothing is wired or migrated yet. | Apply the preparation under the separate Production gate; convert ban/unban commits to enqueue in the same reviewed workflow; schedule the isolated worker; define alerting plus controlled repair for abandoned claims; prove session revocation, retries/process interruption, exact audit correlation, and final Clerk state matching the latest committed database state. See `docs/user-clerk-lifecycle-convergence-20261202.md`. Keep this separate from Order RLS activation. |
| Imported authority-audit follow-ups | Conditional blocker | The 2026-09-07 independent triage confirmed separately scoped standing-authority and correctness debt: retire the unbound two-argument Stripe webhook lease, include cross-prefix DirectUpload writers in dependency/source attestation, add deterministic SavedSearch tie-breaking, add missing report-admin context links, require `kind = file` for Conversation file payloads, and replace the Order deauthorization free-text sentinel with a typed clearable hold when its lifecycle is designed. | Each item gets its own component audit, additive migration when an applied function changes, focused regression proof, and release record. Do not bundle these unrelated live-table changes into Order activation. The CheckoutStockReservation null-outcome repair defect is not deferred here; it is a separately activated integrity correction tracked in the Order pre-RLS audit. |
| Buyer-deletion Stripe replay proof | Launch blocker | Live Stripe replay proof after source-side buyer deletion/minimization hardening. | `npm run audit:buyer-deletion-replay` passes after a real Stripe test-mode checkout completion/replay whose source buyer was deleted, suspended, or missing before webhook processing; the retained sanitized artifact verifies blocked review state, purged buyer PII fields, exact Stripe-bound event through the rollback-only fixed lease, automatic refund ledger, and audit evidence without direct webhook-table SELECT. |
| Founding Maker concurrency | Conditional blocker | Live DB concurrency proof for Founding Maker permanence and cap behavior. | `npm run audit:founding-maker` passes against a staging/local database with production migrations applied and a retained sanitized artifact covers concurrent approvals, durable grant-ledger non-reuse after synthetic hard delete, cap fail-closed behavior, and cleanup. Do not run this proof against production because it creates and deletes synthetic rows. |
| Sentry cron alerting | Launch blocker | Provider/runtime evidence for Sentry cron monitors and alert routing. | `npm run audit:sentry-crons` passes with live read-only Sentry credentials and a retained sanitized artifact showing every `vercel.json` cron has a matching monitor plus alert-routing configuration for `cron_ops_health`, `AccountDeletionSideEffect`, direct-upload cleanup, webhook failure spikes, and CSP; dashboard screenshots or exported evidence show actual notification delivery/routing. |
| Cloudflare R2 posture and smoke | Launch blocker | ListBucket/public bucket posture plus production upload smoke/public-availability proof. | Dashboard/CLI evidence shows no public listing/ListBucket exposure; `npm run audit:r2-upload` passes with production-like credentials and a retained sanitized evidence artifact. |
| HSTS preload | Decision required | Actual preload submission/status, not just source-configured header. | Decide whether to submit `thegrainline.com`; if yes, record hstspreload.org pending/preloaded status; if no, record the legal/ops reason. |
| Vercel Analytics and Speed Insights | Web Analytics off pending [provider checks](analytics-review-20261212.md). Main includes Speed Insights through [#843](analytics-review-20261212.md#december-14--optional-measurement-and-843). | Verify deployed scripts, previous collection and the disclosure with counsel. | Limit page counts to explicit opt-in on reviewed public pages. Keep performance monitoring separate pending a verified data boundary. Reconcile main with this candidate before a release. |
| Homepage browser a11y/runtime proof | Launch blocker | Browser proof beyond static source guardrails. | Playwright or manual browser evidence covers desktop/mobile first viewport, reduced motion, keyboard nav, skip link, and no incoherent overlap. |
| Deployed security headers | Launch blocker | Runtime proof beyond `next.config.ts` and static tests. | `npm run audit:deployed-headers` passes against `https://thegrainline.com` with a retained sanitized artifact, and securityheaders.com, SSL Labs, and hstspreload.org evidence are retained separately. |

## Closed

These were finished and are kept here so old references still resolve. Evidence is linked. `docs/rls-coverage-matrix.md` holds the per-table detail.

| Section | Status | Evidence |
| --- | --- | --- |
| RLS staging and first table policy | Closed | `SavedSearch` and `Notification` are live under FORCE (`docs/rls-coverage-matrix.md` rows marked `RLS_LIVE_PHASE_B`, `docs/runtime-db-credential-separation.md`). The two provider context-gate passes are recorded in `docs/launch-checklist.md` under Database And Deploy. |
| Clerk webhook event service ledger | Closed | Policyless FORCE accepted from exact main `311fc18835ccdfac87b64b5c60584b2de3f85b49`, CI `38379489904`, inspection `38387534568`, guarded run `38387919313`. See `docs/clerk-webhook-event-rls-audit.md` and the matrix row. |
| Account-deletion side-effect service ledger | Closed | ENABLE run `38317962552`, then FORCE from exact main `7510a371adfb02a82727f4acb00ee36d8ce11386`, CI `38334674654`, inspection `38337628141`, guarded run `38338019810`. See the matrix row. |
| Cross-domain Case correctness corrections | Closed | Run `33588992199` applied `20260901160000_correct_case_order_invariants` from exact main `e0c17bc31d8da57b2418004ec451cdeb2b776854`, CI `33588063084`, and finished `state=case-corrected`. See `docs/order-compatible-production-release-20260901.md` and `docs/case-order-correctness-corrections-20260901.md`. |
| Exact charged Order total and refunded UI state | Closed | `Order.chargedTotalCents` exists (`prisma/schema.prisma`, migration `20260901150000_prepare_order_charged_total`), was applied in the Order prefix recorded in `docs/order-compatible-production-release-20260901.md`, and is read by `src/lib/orderTotals.ts`. Refunded orders show "no fulfillment is required" (`src/app/dashboard/orders/[id]/page.tsx`). Core `Order` has since gone FORCE. |
| SellerProfile projection guard | Closed | `tests/rls-feasibility-plan.test.mjs` has the recursive broad-read guard (`broadSellerProfileReads`), and `SellerProfile` went policyless FORCE with zero direct runtime authority (protected run `39898441606`, exact main `b42cb4993e215bcc7ebaaa9816f4e27e1a50723c`); sensitive fields moved to `SellerProfilePrivate`. |

## Recommended Closure Order

1. Launch evidence and provider controls: Stripe webhooks, Clerk staff controls,
   Sentry cron alerts, R2 posture/smoke, deployed headers, homepage browser
   proof.
2. Money-movement runtime proof: refunds, partial refunds, label clawbacks,
   Connect v2 loss-liability, buyer-deletion Stripe replay.
3. Legal/product decisions: provider privacy erasure, HSTS preload, checkout
   grouping, cross-seller AI, Vercel telemetry.
4. Data/performance hardening: EXPLAIN plans, BigInt/counter modeling,
   historical shipping-rate currency scan, stale branch pruning.
5. RLS execution path: continue one table at a time with route tests and rollback
   evidence; `docs/rls-coverage-matrix.md` tracks status.

## December 12 inbox follow-up

The desktop list repeated its current page when older conversations existed.
The local correction keeps the open thread, filters and workspace while paging.
Recheck with signed-in buyers and makers on desktop and phone, with at least
51 conversations and an empty filtered first page, before closing the live issue.
See the [review record](analytics-review-20261212.md).

## December 13 checkout recovery acceptance

Before releasing the [receipt and Buy Now changes](analytics-review-20261212.md#december-13-receipt-and-session-recovery),
verify two real browser tabs with the same test buyer. Test closing the original
tab and the resumed tab separately, opening the listing again after a full
reload, returning through browser history, completing a payment while the
other tab is suspended and losing a provider response. Confirm one paid order,
one inventory change and the same buyer receipt. Verify delayed settlement,
actual browser restoration on iOS, expired stock and a second sign-in. An
empty session lookup alone cannot establish whether an old payment settled.
Do not treat this work as durable cross-device deduplication.

## December 12 refund and checkout acceptance

On the isolated #839 review, all 14 new behavior cases failed against the
`cb6e41ef3` implementations and passed with the correction. These cover
stale confirmations, replay intent, response uncertainty, duplicate taps,
pre-event holds and seller / blocked-checkout buyer notices. The focused
selection passed 213 checks. Full-chain PostgreSQL 17 exercised the real
Prisma transaction with a runtime login, including rejection and rollback
for currency, amount and intent mismatch and reuse of the same claim.
No real provider was called. See [refund states](https://docs.stripe.com/api/refunds/object).

Older tabs must reload before starting or retrying a refund. Confirm routing
during version skew and that a superseded application cannot still process
a new request as the old format. Never reuse the historical seller canary
unchanged. It sends the unqualified body and expects provider IDs omitted
from today's public response. See the [Case notice and refund recovery checks](analytics-review-20261212.md#december-13-refund-recovery-and-case-notices).
Require independent payments review and provider test-mode verification on the
combined candidate. Check completed source webhooks, partial refunds, currency
mismatch, actual reversal response shapes and delivery to both parties.
Verify that [late refund events](https://docs.stripe.com/refunds#refund-events)
including `refund.failed` and `refund.updated` are subscribed to, handled after
claim closure and reconciled without duplicate effects. [Local evidence](analytics-review-20261212.md#december-13-late-refund-updates)
covers receipt and review only. Settlement and provider acceptance remain open.
Summary rows have no pre-event claim field. Check summary/detail parity during
a provider outage, terminal failures filtered by the outcome queries, and
late settlement before clearing this gate. Staff should handle ambiguous
claims through existing reconciliation. Never infer a successful refund
from the absence of an event.

Before release, prove the seller queue correction and buyer and maker refund
states together in staging. Check a pending refund, completion and a failed
or reversed payment against provider test events. Check pickup privacy, an
incomplete mixed parcel, a missing amount and an explicitly free rate in both
checkout paths. Verify private file cleanup with real staging identities.
See the [integration evidence](analytics-review-20261212.md#integration-after-838-and-839).

On the reviewed app, verify retries from older tabs, item and wrap price changes
after review, and a second shop failing after the first has reserved stock.
Test failed sends and cross-account navigation without stale sidebar details.
Repeat map pagination on iPhone and verify mixed city results in the browser after the [database checks](#december-13-city-catalog-acceptance). On a staging map with real tiles, test an initial style failure after
a resize and another after changing location. The full list must remain usable
without a working map. Retry, pan to an empty area, then restore the shops.
Check both scroll fades, Show more and keyboard focus on device. Require the staged CI run and refreshed dependency audit before release.

## December 8 Production UI regression acceptance

[The correction queue](ui-regressions-20261208.md) records the 38 user reports,
verified causes, locally tested candidate and remaining boundaries. Do not treat
the original PR #804 implementation inventory as closure of those reports.

- Discovery follow-through: draft PR807 now corrects Blog stale-selection and
  Browse mixed chip/sidebar query ownership (site audit P27/P39). Its final
  shared-query batch passes 226 focused checks with bounded local native Next
  acceptance. This is candidate closure only: reconcile the stack and require
  the final exact-head CI/application release before live closure. See the queue
  for exact proof scope; it does not certify all discovery/performance issues.
  Its later map follow-through corrects the existing P34 maker-map failure
  lifecycle, truthful fallback copy and deliberate Retry, with 23 actual-source
  controls in a 250-check focused batch. Live style-provider/GPU/device behavior
  and this draft's own final-head release acceptance remain distinct.
  The subsequent maker-card/discovery-media follow-through retires closed-card
  cache writes and supplies the existing P21 item 9 surfaces with failure-aware
  media/initials. Its 185-check focused batch and current-main negative are in
  the queue; these are candidate corrections, not fresh served-CDN acceptance.
  Its later P50/cover follow-through makes same-article comment notifications
  request their bounded target and resets failed/open covers on URL replacement,
  including cached/early thumbnail failure. A 133-check batch plus bounded native
  Next acceptance passes. Actual comment policy, competing overlays and final
  release/device gates are not claimed by that fixture.
  Its saved-search follow-through retires responses on navigation/unmount,
  including A → B → A races and abandoned 401 redirects. Eighteen actual-source
  controls and real local Next acceptance support the fix in an 88-check batch;
  no saved-search API/database/payload or automatic-write-retry change.
  P21 item4 now has a scoped submission correction: desktop/mobile price bounds
  and ordering plus explicit saved-search compatibility feedback, verified by a
  146-check focused batch. The later server follow-through closes misleading
  linked-price execution: invalid prices retain their address/fields and render
  an adjustment state without a clamped/broadened query. Its actual-page controls
  and 183-check batch are in the queue. Valid decimal catalog criteria remain
  exact and unsupported saved criteria get explicit feedback, not rounding or a
  schema expansion. This candidate capability boundary is not live release,
  database persistence, physical Safari or full-site acceptance.
  The subsequent P20 cover/author-page follow-through preserves a working inline
  cover when only expansion fails and aligns author metadata/redirects with the
  real page count. Its 147-check batch is recorded in the queue. Existing public
  eligibility/block rules are unchanged; native viewer/focus, real server-cache
  integration and this draft's own final-head release gates remain distinct.
  Its next Blog follow-through preserves saved YouTube timing in the actual
  iframe and makes the existing six-featured-listing cap explicit in the form,
  both actions and authority instead of silently dropping the seventh choice.
  The 76-check batch and main-identical source negatives are recorded in the
  queue. Existing owner/public eligibility is unchanged; provider seek behavior,
  real writes and the separate rejected-submission quota issue are not closed.
  The subsequent allowance correction closes the recorded deterministic-refusal
  quota sequence: a short-term attempts budget protects validation while the
  unchanged daily publish/draft admissions follow validation. Its84-check batch
  and actual-action negatives are in the queue. Failed/ambiguous post writes can
  still consume admission; exact committed-post accounting, live Redis/DB and
  final release acceptance remain separate, not silently treated as solved.
  The next missing-photo correction gives photo-less detail/card surfaces a
  truthful shared empty state and preserves dimensions/favorite placement,
  replacing stretched favicon media. Its62-check batch and bounded native
  artificial-data acceptance are in the queue. P33's exact late crop-read/Alt
  overlap was independently accepted as already fixed on main; no overlay
  rewrite was added and broader/native-focus acceptance is not implied.
  The subsequent Analytics follow-through corrects keyboard/touch/mouse
  ownership and small-sales axis-label rounding (P32 items1–2). Its54-check
  batch and local native keyboard/label acceptance are recorded in the queue.
  Queries, financial calculations, tick positions and touch pinning are
  unchanged; physical touch/hover and this draft's release gates remain distinct.
  The next FAQ/feed follow-through corrects P32 items3–4: over-limit normalized
  FAQ text is refused with preserved draft/visible limits rather than silently
  shortened, and an empty linked feed retains its unavailable-update context.
  Its47-check batch and exact-main negative controls are recorded in the queue.
  Owner authority, visibility and90-day retention are unchanged; real DB/form/
  device acceptance and the draft's final-head release gates remain separate.
  The following staff/Blog pass closes the scoped P30/P47 pending-explanation
  callers and false stale-Unarchive assurance in candidate source. Its59-check
  batch/exact-main controls are recorded in the queue. Listing version witnesses,
  report-note privacy, guarded Blog transitions and authority are unchanged;
  actual staff/provider/DB acceptance and draft release gates remain distinct.
  The subsequent navigation-destination pass corrects Shop section fragment/
  history consistency and labels the offline root link Go home. Its50-check
  batch/exact-main controls and bounded native section acceptance are recorded
  in the queue. No new navigation/offline framework or cache policy; N49's
  offline-install/access prerequisite, physical Safari and release gates remain.
  The next menu-exit pass corrects P45 keyboard pill-choice focus and P18/P45's
  stale desktop Avatar popup across lg. Its65-check batch, exact-main controls
  and native PillSelect keyboard/quick-Tab acceptance are in the queue. Reuses
  the breakpoint helper and existing exit animation; Avatar physical resize,
  provider/account/device acceptance and the draft's release gates stay separate.
  The next P49 presentation pass aligns buyer/seller detail and timeline estimate
  wording using one captured-day decision per parent, and reuses LocalDate for
  purchased-label minute precision. Its102-check batch and exact-main controls
  are in the queue. Stored dates, Case windows, shipment/label/payment authority
  and provider actions are unchanged. Broader raw timeline formatting, overnight
  refresh, native/device acceptance and draft release gates remain separate.
  P26's quiet thread divider now consumes the existing inbox midnight clock;
  no duplicate timer or formatter. Main's calendar-day repair is retained,
  not patched again. The101-check batch and exact-main controls are recorded
  in the queue. This is controlled lifecycle acceptance, not physical overnight/
  suspended-browser proof, message delivery or an operational release.
  P43's related customer/workshop/reference viewers now follow stable photo
  identity, fall back within refreshed collections, release empty-viewer guards
  and discriminate horizontal swipes. The existing motion hook ignores retired
  close completions. Its158-check batch, exact-main controls and bounded native
  reorder/shrink/cleanup proof are in the queue. No viewer redesign; physical
  touch/zoom, broader overlay cases and draft release gates remain separate.
  P22 item6 / P48 feedback now retains errors, actions and keyboard-focused
  notices through ordinary capacity churn, bounds overflow within the viewport,
  and releases focus on programmatic toast or explicit banner dismissal. The
  existing lifetimes/storage/styling remain; no queue/framework. Its148-check
  batch, exact-main negatives and local keyboard/desktop/mobile-size proof are
  recorded in the queue. Caller markup is AST-guarded, not authenticated-page
  acceptance. Physical Safari/assistive-technology and draft release gates remain.
  P16 item5 / P41 favorites now roll failed optimistic attempts back to the
  latest observed same-listing confirmation, with synchronous admission and
  honest 401 presentation. P10/P32 / P41 Saved/Following markers reset on fresh
  server arrays even when IDs match, not on ordinary local rerenders. The queue
  records91 passing focused checks and exact-main controls. No API/authority,
  visual or synchronization framework change; native/RSC/cross-account and
  concurrent successful-write ordering are not certified. Draft gates remain.
  N144's Helpful state now exposes the existing authoritative selection and
  pending status. N145's four persistent description/Reject/Ban/Undo triggers
  expose expanded state and stable instance-controlled targets without visual
  or action changes. The queue records117 passing focused checks and exact-main
  negatives. Remaining replacement-editor/partial-refund disclosures, focus
  recovery, row-specific names and native AT acceptance are not closed.
  N145's replacement Remove/Resolve/Support Reply editors now focus on explicit
  open and return focus on close only while still owning it. N119's local email
  pending/sent window is serialized/locked and old close timers cannot erase a
  reopened draft. The queue records117 focused passes, exact-main controls and
  no-action native keyboard proof. Durable email deduplication/uncertain-response
  reconciliation, recipient retargeting, remaining focus/ARIA work and release
  gates stay separate; no real staff or email operation was executed.

- Message delivery: read-only reconciliation is complete. The message-email
  outbox migration has zero ledger attempts and is one of five pending sources;
  no unreviewed checksum drift or unresolved failed migration was found. Prepare
  and release the scoped correction only through an authorized protected database
  workflow, then verify transactional delivery without bypassing the outbox. The
  queue records the exact pending list; do not repeat inventory or blanket-apply
  unrelated pending sources.
- Checkout: Drew authorized opening the gate with Stripe test mode retained on
  December 8. Deployment `dpl_E4n31RsrM7caFqGyHckmWKijAtmW` now serves the enabled
  gate; server/publishable test keys are unchanged and live health/header checks
  pass. Live-money launch and an actual test purchase are not claimed. Test-mode
  orders still have application database/inventory/email effects. See the queue.
  The subsequent client correction candidate prevents duplicate creation,
  close/reopen cleanup races and stale quote/error navigation; its 157-test
  local batch passes. It still requires exact-head CI and deployment, not a
  live-payment claim.
  The subsequent cart-loader await-boundary follow-up passes 168 related checks;
  it suppresses obsolete body/restore/departure writes without changing server
  money or stock authority. This is also a candidate, not a live closure.
  The later cohesive Workshop/address UI-state batch passes 198 related checks:
  stale analytics ranges cannot win, pending forms serialize/lock edits, and
  shop updates require the existing broadcast receipt before clearing a draft.
  This still requires exact-head CI and deployment; it does not close durable
  broadcast fanout, private attachments or the message database release gate.
- Guest-cart restoration ambiguity (site audit P25 item 2). Local candidate
  restores only missing options and preserves matching account quantities under
  the cart lock. Six concurrent restores against PostgreSQL 17 created one line.
  Lost replies, variant stock, stale browser storage and removal have regression
  tests. Ship client and server together and verify the signed-in transition.
  Old clients still send additive requests. There is no durable receipt after a
  line is deleted, so an already dispatched restore racing a deletion in a
  different tab can still recreate the line. Keep that risk open for review.
- Private message attachments: require conversation-bound private storage,
  download authority and deletion/retention acceptance; never restore public-file
  upload as a shortcut.
- Archive/block feedback: confirmed archive Undo and honest Unblock are implemented
  in the reviewed local candidate and covered by behavior controls. Release still
  requires exact-head CI and application deployment. Unblock intentionally does
  not promise to restore removed follows/alerts or expired checkout sessions.
- Safari native browser chrome: the lower browser surround/overscroll should
  match the body color, not become transparent; preserve the previously glassy
  top appearance (user clarification2026-12-08). Verify on an actual iPhone after
  deployment; desktop responsive emulation is not acceptance for browser chrome.
- Broader Admin shop links/data: use a bounded authorized projection for missing
  shop IDs in Users/case queues. Verification, orders, flagged orders and listing
  review links use existing IDs in the correction candidate. Establish purpose,
  staff audience, retention and privacy-notice coverage before expanding personal
  data collection.

## December 13 late refund release hold

The [balance evidence rehearsal](analytics-review-20261212.md#december-14-refund-balance-evidence-and-handoff) adds failed and canceled refunds with an original debit, conflicting reads and interrupted hold replies to the release checks. Keep the predecessor drain requirement. The app-only correction cannot persist a hold through restart.

The [interrupted review experiment](analytics-review-20261212.md#december-14-interrupted-refund-review-and-mixed-deployments) now covers the same-ID repeat case in a disposable lab. Production recovery and mixed-worker safety remain release blockers. The old app attempted a create despite the database hold. Require an app correction and verified drain before relying on the hold.

The [repeat lookup rehearsal](analytics-review-20261212.md#december-14-interrupted-repeat-refund-checks) supersedes the earlier repeat ticket. A predecessor worker can leave an unresolved hold even when it refuses the new response. Before activation, drain older workers and rollback targets, test both actual app versions against the intended migration and verify a controlled escalation path for an expired recheck. Never clear it solely because a receipt exists. The late-report test for manual acknowledgment uses a separate lab-only column.

The [December 14 inspection changes](analytics-review-20261212.md#december-14-refund-inspection-and-receipt-ordering) change the private table and the repeat inspection reply. Verify the new database and both login checks before deploying consumers. Drain incompatible workers. Test delayed evidence against the staging predecessor, including receipt-first, two failed writes, interrupted lookups and an already acknowledged review. Reconcile conflicting IDs independently. Keep manual matching unavailable outside the disposable lab.

Before promoting the [seller handoff correction](analytics-review-20261212.md#december-14-seller-handoff-and-refund-review), verify stale tabs against the deployed predecessor and candidate in staging. Exercise matching partial evidence, contradictory or missing evidence, multiple updates for one refund, a provider response lost after purchase, replacement tracking, pickup and separate buyer receipt. Confirm the correct held order can resume only after verified resolution, existing shipping history remains usable and unrelated payouts continue. Reconcile already issued label access and carrier credits separately. The UI lock is local to one screen.

The [notification and status rehearsal](analytics-review-20261212.md#december-13-refund-updates-and-buyer-notifications) changes the owner-only notification core in the lab. Reconcile competing definitions before release. Verify delayed delivery, historical notices and the signed-in order links. A pending-to-success observation still needs a separate, audited resolution and must stay out of financial reporting.

**Do not ship the candidate app or webhook independently.** Both the [webhook](analytics-review-20261212.md#december-13-late-refund-updates) and [refund recovery](analytics-review-20261212.md#december-13-active-refund-recovery) require functions present only in the disposable SQL draft. Even the read-only replay clock query needs PostgreSQL to resolve `grainline_refund_create_allowed`. Check role setup, function grants, pre-deploy checks and mixed-version compatibility before rollout. No deployable migration, subscription change or production inventory has been made.

The [stale staff review correction](analytics-review-20261212.md#december-13-stale-staff-review) covers ordinary acknowledgment only. Keep the entire candidate held. Before release, reconcile staff role setup and global audits for the review version, replacement action, comparison snapshot and retired action, exercise mixed application versions and verify the reviewer can see the reason for every blocked order even when notes are full.

1. Finish the restricted resolution path. The [December 13 decision rehearsal](analytics-review-20261212.md#december-13-refund-decisions-and-review-notes) covers only matching multiple successful external USD refunds with test fixtures. An audited match permits a separate version-bound review decision for the same admin for ten minutes in the disposable database. It is never a settlement or a payment command. Include the review reason and test decision routines in the role review. Keep live decisions disabled. Verify actual provider evidence for the entire charge, partial refunds, failure balance transactions, tax and transfer reversals, disputes and legacy totals. The [active claim rehearsal](analytics-review-20261212.md#december-13-active-refund-recovery) covers a notice arriving during provider inspection and recording a discovered refund. Keep creation on hold for unresolved evidence. The [two-admin and in-flight rehearsal](analytics-review-20261212.md#december-13-concurrent-refund-recovery) now covers overlapping decisions, discovery and a late failure during a simulated request. The [delayed retry rehearsal](analytics-review-20261212.md#december-13-delayed-refund-retries) covers expiry, stale ambiguity writes and a changed webhook lease. The [interrupted worker rehearsal](analytics-review-20261212.md#december-13-restart-with-partial-refunds) exercised both versions of the refund code. All three older retry paths still attempted creation after partial refunds. Verify older code has drained across servers and queues, including rollback targets, before allowing retries. Still test full process restarts and contradictory provider histories that disappear on later inspection. Provide an audited way to resolve external partials and disputed no-effect claims without another refund. Verify signed-in buyer Case access end to end and check all notifications against actual payment status. A review flag is not a universal shipping block.
2. Review both private tables (`RefundObservation` and `RefundInspection`) and the app-only inspection routines against role provisioning, global grants and schema audits, exports, deletion, retention, support access and privacy notices. Test queue visibility and clearing at scale. Verify the existing owner can execute the functions under FORCE and that service logins cannot access raw observations. Prepare a reviewed migration, compatibility gate and database-first rollback. Preserve all existing payment evidence.
3. With separate authorization, verify provider test-mode payloads, retries, Connect scope, payment references and mode. Sequence the database first, drain older application versions, then arrange the platform subscriptions and verify the exact set using the read-only launch audit. Reconcile older unrecorded events separately because a previously completed receipt suppresses redelivery. Revisit the historical ten-event incident inventory and cutover tooling before reuse. Never run the predecessor cutover to configure this change.
4. The [interruption proof](analytics-review-20261212.md#december-13-interrupted-refund-inspections) and [staff recovery proof](analytics-review-20261212.md#december-13-staff-recovery-after-interruption) cover holding an unfinished check and acknowledging a single, recorded full platform refund on a closed seller or blocked-checkout claim. Keep the rehearsal isolated. Verify manual transfer review and require independent evidence for known conflicts, no-effect or active claims, Cases, Connect transfers, additional notices and partials. Exercise new evidence between admin actions and validate final audit integrity, retention, queue volume and worker drain before release. Closing review cannot recall a provider request already in flight.
5. Keep settled refund, net revenue and margin measures disabled until an independent payment review, signed-in UI checks, provider reconciliation, role proofs, CI and release gates pass. Keep exceptions in restricted operations views. Report only reviewed aggregate metrics.

## December 13 account reporting

Keep `ADMIN_MARKETPLACE_COHORT_ENABLED` unset. The weekly draft now returns sixteen columns. Recheck the [shop sales periods](marketplace-measurement-20261212.md#shops-selling-again), buyer and shop thresholds, disclosure across repeated reads, UTC rollover, staff PIN gate, load and privacy notice with the release reviewers before activation. Check the target signature first. Any earlier return shape requires a reviewed return-type transition and compatible application rollout. No migration ships here.

Before enabling, review the notice and historical use with counsel, verify separate database grants and signed-in staff and PIN checks, compare repeated reports for small-group disclosure and measure cost against realistic account history. Include [new shop opens](marketplace-measurement-20261212.md#listing-opens-at-new-shops) in this review. Check the additional daily listing read, small differences between windows, historical coverage and the cost for high-volume sellers. The schema has no dedicated `User.createdAt` index. Check query plans before adding one. This report needs no provider changes.

Check [order preparation](marketplace-measurement-20261212.md#order-preparation) with realistic order history and active cases. Verify the maximum lead time, lookback cost, late edits, label timing, partial refund exclusions and method-specific thresholds. In a signed-in test shop check long tab labels at phone widths, old tab links, deadline time zones, pending pickup, paused orders and active shipment details. The shared list projection cannot identify the method or all fulfillment holds. Preserve neutral list wording and keep actual fulfillment decisions on the detail path.

## December 13 search result counts

Leave `SEARCH_COVERAGE_ENABLED` off. Review the [candidate definition](marketplace-measurement-20261212.md#first-page-search-results) and the independent [quote counter checks](#december-13-buyer-quote-measurement) before activation.

- Have counsel review this purpose, the notice and effective version, privacy choices, provider terms, log retention and expiry. Verify the hosted path preserves Global Privacy Control and excludes query values from counter requests and diagnostics. Test anonymous and signed-in sessions, including denial of access without a current ADMIN session and PIN.
- On an authorized production-like build, compare direct entry, search submission, filter edits, history navigation, redirects and speculative loads against synthetic observations. Next can hide internal prefetch headers. Leave disabled if background renders make comparisons unreliable. Verify all seven days across UTC rollover. Do not infer a loss of demand from a partial week.
- Check the isolated store’s command budget, expiry and access controls with both series running. Measure latency, function usage and throttling under peak and bot traffic. Prove counters can fail without interrupting Browse, quote responses, checkout locks or rate limits. Turn off the search flag independently on drift or overload. Let its keys expire, preserving unrelated data.
- Revisit coarse product grouping only if these totals plus public supply and commission coverage leave an actionable gap. Do not collect terms to classify later. Verifying stock, shipping and local availability requires separate evidence. Avoid speculative catalog reruns on each search.

## December 13 buyer quote measurement

Keep `QUOTE_RELIABILITY_ENABLED` off. The [candidate counter](marketplace-measurement-20261212.md#delivery-options-per-request) measures requests independently of [reservation outcomes](analytics-review-20261212.md#december-13-checkout-reservation-outcomes). Local [lab results](analytics-review-20261212.md#december-13-delivery-option-counts) cover behavior with synthetic data.

- Review the notice, purpose, processing terms, provider logs and backups, expiry, applicable choices and GPC handling with privacy counsel before activation. Check that the header reaches the route. Do not infer permission from page-count settings.
- In an approved test environment verify the [dedicated counter database](marketplace-measurement-20261212.md#cost-and-customer-impact), separate credentials, database identity including aliases, data access, transaction and expiry permissions and command budget. Confirm independent capacity, including account-wide limits. Rehearse missing configuration and a counter outage while checkout locks and rate limits keep working. Budget two write commands per eligible request plus transaction overhead and seven reads per report. Measure function duration, errors and quota headroom at peak traffic, including retries and degraded Redis. Leave disabled if the experiment could crowd out rate limiting or locks. Recheck expiry after a failure.
- Validate the real administration gate, response timing and records for signed-in test checkouts. Compare expected and observed v2 totals across a full UTC week. Exclude partial weeks and never add older v1 records to v2. Verify that a seven-size cart makes no carrier calls and that pickup or a permitted fallback counts once instead of recording a no-option reason. Confirm that a single rare failure group hides the breakdown. Disable the flag if quotes, shared infrastructure or privacy choices are affected. Do not flush shared Redis.

Before releasing the [quote validation changes](analytics-review-20261212.md#december-13-provider-quote-validation), verify signed-in cart, Buy Now and seller label selection with approved test-mode responses. Confirm handling of missing currency, conflicting rate IDs, an unavailable provider, valid empty rates and pickup-only retry guidance. Replay a [mixed carrier response](analytics-review-20261212.md#december-13-mixed-carrier-rates) with a missing preferred price, a valid excluded price and each of pickup, flat fallback and neither. Only permitted pickup should be selectable. In Cart and Buy Now, start with pickup only, then separately refresh shipping into pickup only. Payment must wait for an explicit selection. Check that selected pickup renews, its disappearance clears the choice, and one shop cannot satisfy another shop’s selection. Verify [reselection](analytics-review-20261212.md#december-13-delivery-reselection) after price and service changes, including a second automatic refresh, a failed reload and a reply during payment preparation. Check the actual payment button, totals, focus and announcement in each checkout. Verify a selected shipment remains bound to the order through label confirmation. No production purchase or label is needed for these checks. Full project checks and independent release review remain outstanding.

Check [carrier response handling](analytics-review-20261212.md#december-13-conflicting-carrier-quotes) with the approved test-mode integration before release. Verify the actual transaction rate reference, metadata echo, carrier, mode and price against the claim. Repeat purchase, download and recovery with synthetic conflicts and verify no success record, label redirect or transfer reversal on a mismatch. Do not replay a purchase to diagnose an uncertain result.

For [buyer quote recovery](analytics-review-20261212.md#december-13-buyer-quote-recovery), check a suspended phone, an older server, stale rates at a second maker and a failed stock release before rollout. Verify one package per physical unit through payment, order creation, labels, tracking, delivery and reconciliation before replacing single-parcel checkout. Keep old orders readable and fulfillable.

Before releasing [seller label price review](analytics-review-20261212.md#december-13-label-price-and-package-review), ship the picker, purchase route and operator check together. Verify old clients receive a reload prompt on the new route and that older servers which ignore the price field have drained. With separately authorized test-mode credentials, verify a quote, a stale selection and a fresh purchase. Reconcile uncertain outcomes before another purchase. See [per-unit shipping](#per-unit-shipping) for the staged candidate.

Before releasing [paid shipping and label retries](analytics-review-20261212.md#december-13-paid-shipping-and-label-retries), rehearse old signed choices, completed sessions, pickup, missing display names, duplicated webhooks, a rejected purchase with a different buyer price, and an uncertain label outcome in an approved test environment. Verify explicit selection, the recorded charge, downloaded label, notification and transfer reversal. Keep old server versions out of the retry path. Review the manual tracking race (#21) before launch.

For [manual tracking and label claims](analytics-review-20261212.md#december-13-manual-tracking-and-label-claims), package a separately reviewed forward migration only after the explicit picker and conflict handler reach all serving versions. Check for pre-existing pending, ambiguous or recorded purchases conflicting with manual tracking and reconcile them individually. Repeat the real two-session rehearsal on the exact release chain. Verify signatures, owner, role setup, grants, RLS, rollback and postflight. A rollback to the old routines reopens the race and the null-rate claim. Do not run the disposable draft against a hosted database.

Check [guest variant quantities](analytics-review-20261212.md#december-13-guest-variant-quantities) in two tabs. Fill remaining stock in another option, try a stale increase, then remove and undo. Exercise the 100-line limit. Sign in with changed live stock and verify which quantities remain and what the buyer is told.

Check [cart shipping and checkout](analytics-review-20261212.md#december-13-cart-shipping-and-checkout) with two signed-in tabs. Swap equal-price options before and after a quote. Verify a return to review refreshes lines and retains the address. Reduce a shared overstock line without accepting a price change. Test the current UI with the matching API and a cached client. Keep the one-parcel limitation visible when testing large pieces.

Before shipping [cart quantity changes](analytics-review-20261212.md#december-13-cart-quantities-and-shipping-choices), test the cart client and update route together, including old tabs, both stock and made-to-order lines, a held checkout and stale price confirmations. Confirm single and double quantities for the same service and packing assumptions through seller label preview. Never promise the price of two separate labels with the one-parcel fulfillment flow.

## December 13 reservation repair

Before releasing the [repair and cancellation candidate](analytics-review-20261212.md#december-13-reservation-repair-and-cancellation), verify approved provider test-mode retrieval and expiry replies for Buy Now and cart sessions, including metadata, old sessions, retry after a lost response and payment winning cancellation. Exercise signed-in cancellation and account cleanup through the scrub guard. Verify the operations alert reaches the existing restricted review process, including how responders locate an affected payment without exposing IDs in telemetry. Check any external reader of the former `errors` array. Keep the broader payment and refund release holds in force.

Check [payment form recovery](analytics-review-20261212.md#december-15-payment-form-recovery) in approved Stripe test mode with Cart and Buy Now. Block and unblock Stripe.js, delay both the script and frame, try a bank challenge, and pay from another tab while rechecking. Include Safari back/forward cache, keyboard focus and a screen reader. Confirm one session, no automatic cancellation or duplicate payment and no card data retained. Check open, expired, processing and paid Buy Now links after the original hold disappears.

Check [interrupted Buy Now](analytics-review-20261212.md#december-15-interrupted-buy-now-checkout) with real back/forward cache restores on iPhone Safari and desktop staging. Record whether the browser actually cached the page. Leave during creation and while a hosted form is open. Pay in another tab, let the hold expire, try pickup, sign out, and try ordinary reload separately. Require the original payment status or a fresh matching form. Verify an already-paid reply redirects only after return and that Back still releases an unpaid local checkout.

Test [interrupted cart checkout](analytics-review-20261212.md#december-15-interrupted-cart-checkout) on a real phone and desktop in staging. Leave during the first maker’s session creation, during a status check and between payments. Return through browser history. Verify that a delayed response cannot start the next maker, revive an old form or cancel a fresh one. Drop the first create reply with an older order from the same maker present. Confirm the old order stays separate, including across mixed client and server versions. Verify that a subset of makers shows a warning through receipt and the other cart items remain available.

Repeat the [two-shop rehearsal](analytics-review-20261212.md#december-15-two-shops-in-one-cart) with a single parcel from one shop and three parcels from another. Verify the status and tracking action for each order independently. Check [refund and shipment history](analytics-review-20261212.md#december-15-refunds-and-shipment-history) with both accounts. Confirm that a shipment stays visible after a full refund, a completed pickup stays completed during payment review and neither order shows the other’s refund. Include a long buyer name and a large total on a narrow phone.

Rehearse [payment form publication](analytics-review-20261212.md#december-15-payment-form-publication) in signed-in staging using test payments. Check cart and Buy Now with shipping, pickup and optional gift wrap. Confirm the provider returns the requested expiry, currency, nonempty metadata and matching pre-tax amounts when available. Interrupt a response after the ready lock commits, reopen from another tab and confirm one payment, one reservation and no automatic cancellation. Include a pre-upgrade hold, a missing ready write through repair and a changed second shop that can only be cancelled. Keep secrets and addresses out of evidence.

Test [separate payment checks](analytics-review-20261212.md#december-15-separate-payment-checks) with two independent checkout attempts in signed-in staging. Reload while one shop processes. Settle it with its lock still present and check twice. Verify the other shop stays unpaid until explicitly continued, its receipt stands alone, and a cancellation retry touches only its own session. Repeat with both payments pending, with reversed completion order, and with the first lock removed before recheck. A missing payment must not authorize a new form. Follow [View original payment](analytics-review-20261212.md#december-15-original-payment-after-lock-removal) after the webhook retires the lock. Verify only the known processing shop appears, including after a failed cancellation at another shop. Confirm an account change cannot display its receipt. Verify the remaining maker by name, no cart-wide subtotal while paid items may remain, and focus on the answer unless the buyer moved to the header. Pay the last shop in a second tab before continuing in the first. Expect Orders without another payment form.

Test [mixed cart cancellations](analytics-review-20261212.md#december-15-mixed-cart-cancellations) in signed-in staging. Use two shops. Delay the first payment and interrupt cancellation of the second. Try both Cancel checkout and Back to shipping. After the first settles, verify that checking status shows the confirmed payment and the remaining cancellation option, never a form. Retry and check that only the unpaid session expires. Confirm the first order, unchanged paid stock, released unpaid stock, receipt, keyboard focus and mobile layout. Repeat with a separate checkout opened in another tab and verify that it remains untouched.

Test [incomplete payment checks](analytics-review-20261212.md#december-15-incomplete-cart-payment-checks) on signed-in staging. Delay the last shop’s lookup both before and after paying the first shop. Reload the cart and retry, including a rate-limited response. Leave during a retry and use Back in Safari. Verify that orders remain accessible, no payment or cancellation is offered until verification succeeds, and only the remaining shop can be paid. Repeat with an older discovery response that includes completed session IDs.

Test [cart recovery before payment](analytics-review-20261212.md#december-15-cart-recovery-group-checks) in staging. Pay the first maker, let a third form expire and resume the second. Repeat with a delayed webhook and a fresh tab. In isolated fixtures, collide the open shop or reservation with the paid one. Confirm that the response contains no address or payment credential, that orders remain reachable, and that cancellation targets only the open session.

Check [receipt grouping](analytics-review-20261212.md#december-15-receipt-group-verification) with three shops, including a return from the middle form. Use test fixtures for missing reservation details and conflicting times. Confirm that the buyer sees only verified orders, no invitation to pay again, and readable prices alongside long names, options and delivery labels. Include one older group-only link and a Buy Now order.

Verify [checkout account changes](analytics-review-20261212.md#december-15-checkout-account-preconditions) in staging with two real test sessions. Switch during a multi-line guest restore, Undo, price acceptance, address save, rate renewal, recovery, cancellation and the second maker’s checkout. Confirm unresolved guest items remain, cancellation does not report success, and only the intended buyer’s cart changes. Check the proxy passes the viewer header including an empty guest value. Verify no wrong-account address or payment appears, then return to the first buyer and recover the original hold. Check that request logging excludes the viewer header.

Test [cart gift ownership](analytics-review-20261212.md#december-15-cart-gift-ownership) with two test buyers shopping from the same maker. After a switch in a second tab, reload the first tab and verify the previous note and wrap charge are absent. Test guest sign-in and a switch between two maker payments. Verify both buyers’ orders and stock holds independently. Confirm older clients have drained before relying on the new account check.

Check [terms and receipt recovery](analytics-review-20261212.md#december-15-terms-and-receipt-recovery) in signed-in staging. Expire the session or switch accounts in a second tab after ticking both boxes. Confirm neither action writes acceptance. Verify a fresh sign-in retains the partial receipt for the original buyer, another buyer sees no order information, and a lost acknowledgement after commit reloads without a second acceptance. Include a tab opened on the previous app version.

Test [manual receipt recovery](analytics-review-20261212.md#december-15-receipt-retry-after-a-lookup-error) on signed-in staging after a provider timeout and a failed order read. Check again should read the same receipt without another minute of automatic requests or a second payment. Confirm the account and support links still work with a slow connection. An amount mismatch must not offer a retry or present the conflicting amount.

Verify [pending last maker receipts](analytics-review-20261212.md#december-15-pending-last-maker-receipts) on signed-in staging with approved test payments at phone and desktop widths. Pay two shops, refund one and delay the third confirmation. Check the two earlier orders, original charges and refund labels. Confirm the third contributes nothing until verified, the buyer sees no prompt to pay twice and the page stops automatic checks after about a minute. Repeat with a delayed order, another cart, a lost reply and a [direct provider return](analytics-review-20261212.md#december-15-direct-cart-receipts) carrying only the last payment ID. Check a return before the last order is recorded and one after the history window closes. Also interrupt the second maker’s status lookup after the first payment. Use [View original payment](analytics-review-20261212.md#december-15-original-cart-payment-status) before and after expiry. Verify that only the first order appears and no checkout starts or cancels. Reconcile each charge to exactly one order and measure lookup counts and latency.

Rehearse [cart delivery recovery](analytics-review-20261212.md#december-15-cart-delivery-recovery) with pickup at one shop and shipping at another. Lose a create reply, leave the first payment processing and open a separate checkout in a second tab. Verify that repeated checks and a cached browser return preserve the original delivery choice. With a controlled conflicting reply the buyer must see an explanation, orders and a retry, with no payment form or cancellation. Restore the matching reply and finish each payment once. Confirm delivery and charge totals on each order. Check that a normal page load does not start another lookup.

Exercise [checkout after sign-in or reload](analytics-review-20261212.md#december-15-checkout-after-sign-in-or-reload) with Clerk and Stripe in staging. Expire authentication during a multi-maker return, require terms and switch accounts. Check that redirects keep the primary session and partial warning without provider credentials or precise location. Verify a cleared payment link offers order lookup, and a sold-out choice requires a fresh click at the replacement price. Reload after closing Buy Now on iPhone and desktop.

Repeat the [cart navigation and receipt checks](analytics-review-20261212.md#december-15-cart-navigation-and-receipts) with the full staging header, real provider test frames and a screen reader on desktop and iPhone. Delay receipt navigation and use Back after the last payment, then reopen the same receipt. Verify keyboard focus, maker identity, partial history, mixed pickup and delivery, and order totals after delayed recording. For [Buy Now](analytics-review-20261212.md#december-15-buy-now-receipt-recovery), test from a scrolled listing. Interrupt payment confirmation with Back, close and reopen, switch accounts and verify the status link only survives in the original account. Confirm that the receipt opens at the top, the dialog releases its focus and scroll guards, and delayed payments stay unconfirmed. Test old and new clients against the staged endpoints. Verify the separate repeat-purchase path from a fresh listing after checking orders.

Verify [payments between makers](analytics-review-20261212.md#december-15-payment-between-makers) in two signed-in staging tabs using approved test accounts. Mix pickup and delivery, switch accounts, restore Buy Now via browser history and try Back while the cart checks status. Delay the webhook, pay or expire the next shop in another tab, reconnect its payout account and retry after throttling. Include a cached older client. Confirm that each form, order, gift note and receipt belongs to the intended buyer and shop. Check the orders link and partial receipt when a shop drops out. Record request counts and time to the next form for two and ten makers without retaining secrets or buyer details. Compare [repeat payment lookups](analytics-review-20261212.md#december-15-repeat-payment-lookups) on fresh and warm workers, with immediate and late webhooks, at both sides of two minutes and during concurrent status checks. Verify manual retry always uses fresh data, check the browser receives no credential on a superseded handoff and confirm unchanged receipt membership. Keep the existing read limit and plan capacity for cold workers.

Verify [checkout retries](analytics-review-20261212.md#december-15-checkout-retry-verification) in two signed-in staging tabs with approved test credentials. Drop the first reply, reserve the last unit, then close and reopen the second tab during a retry. Race expiry, payment completion, a shop reconnect and a failed provider read. Repeat with an older ready lock and mixed app versions. For two shops, pay one and interrupt the other. Confirm one order per paid shop, no shared-session cancellation on a late reply, no duplicate reservation, and no new form while status is uncertain. Verify intentional cancellation still releases only unpaid stock.

Exercise [checkout payment destinations](analytics-review-20261212.md#december-15-checkout-payment-destinations) on signed-in staging with approved test credentials. In two tabs, reconnect a shop before the form is sent and again after it reaches the browser. Try Cart and Buy Now, a retry from an older build, an expired form, the last unit, a 50-line cart and two shops with one already paid. Check that a stale open payment can only be cancelled, that a processing or paid one cannot release inventory and that the paid shop stays on the receipt. Measure provider and database timing. Reconcile the destination, order count, stock and any required refund or transfer reversal against test provider records. Do not log client secrets or private account details.

Exercise [checkout cleanup after account and listing changes](analytics-review-20261212.md#december-15-checkout-cleanup-after-account-and-listing-changes) with signed-in test accounts. Reconnect a maker while the old account event is delayed. A new payment must survive. Try disconnect before a ban, undo during sign-out, an older session without a destination, and a provider reply lost after expiry. Confirm that paid orders retain stock and each confirmed expiry returns stock once. Confirm staff can find partial runs and reconcile older work beyond 100 bans or 1,000 recent sessions. Measure actual provider and database latency. The time limits bound new work and cannot interrupt a pending Clerk call or database wait.

Verify [cancellation and stock recovery](analytics-review-20261212.md#december-15-cancellation-and-stock-recovery) with test credentials and the deployment runtime. Try two tabs, switching accounts, slow requests, payment during cancellation, disconnect after expiry, and a 20-shop batch with one lost reply. Confirm only unresolved shops need attention. For a 50-hold job, measure actual provider and connection pool pressure, confirm a delayed run reports incomplete checks in Admin and verify the next eligible run can take over safely. Older runs must keep their payment alerts. Also exercise buyer and seller account deletion during repair. Confirm unresolved holds still prevent scrubbing. Use approved tooling for reconciliation and keep raw provider data out of reports.

For the [paid checkout verification warning](analytics-review-20261212.md#december-14-paid-checkout-verification), use approved test sessions to exercise payment during expiry and a lost local finalizer response. Confirm the restricted alert reaches staff even if the job later times out. Check that a lock release error after order confirmation stays a technical failure. Reconcile using the provider session and local order in approved tooling. A time window alone cannot identify an affected buyer.

The [checkout creation and cleanup candidate](analytics-review-20261212.md#december-13-checkout-creation-and-cleanup) covers both routes and five cleanup paths locally. Before release, test actual embedded Session and secret shapes, duplicate attempts after a Redis timeout, and checkout resumption across tabs after failed cancellation. The [local claim and recovery proof](analytics-review-20261212.md#december-13-checkout-recovery-and-deletion) covers unbound attempts, both claim orders and reuse. Test provider timeouts across two signed-in tabs, the real Clerk deletion queue through retry, a two-maker cart after partial payment, older embedded sessions and a browser restoring a cached cart. Confirm checkout never offers to charge again when only the order lookup failed. Check the slowest supported cart against request deadlines. A missing session ID alone cannot establish payment state. Verify incomplete ban sweeps are retried within the scan window and check historical completion markers with failures. No retroactive audit changes. Require independent provider reconciliation before reporting unmatched payment totals. No restoration or refund based solely on these counters.

The [account change and retry checks](analytics-review-20261212.md#december-13-checkout-account-changes) now cover late responses, a failed receipt lookup with zero or one line, and duplicate payment callbacks locally. Repeat in two real signed-in test tabs with storage blocked and enabled, including a cached page restored after sign-out, a Clerk switch, an outstanding gift or saved-address change, a lost cancellation reply, and a delayed payment receipt. Verify outstanding holds remain recoverable by the original buyer. No live provider was exercised.

For [bounded cart recovery](analytics-review-20261212.md#december-13-bounded-cart-recovery), use a signed-in test cart with two shops and one delayed lookup. Confirm the buyer sees a status retry before any partial cancellation, then can recover both shops. Check the largest supported cart on the hosted runtime with slow locks and provider retrieval, including a dropped connection and older paid sessions. Measure total latency and concurrent provider traffic across requests. The local scheduling tests do not establish hosted capacity.

## December 13 support deadline release hold

C-1421 reproduced on the local main migration chain. The [provider task draft](rls-drafts/support-provider-deletion-deadline.sql) is outside the migration sequence. Before release, review the actual function version, reserved topic inventory, legacy deadline discrepancies, deploy order, grant verification and failure recovery. Decide how staff should reconcile possible duplicates with prior provider events. Do not rewrite historical messages, infer origin from free text, silently restart deadlines or restore the old overwriting function as rollback.

Rehearse the approved migration against both app versions and verify the new staff labels, closure evidence, owner export, retention and deletion with signed-in test accounts. Check the separate internal record and the customer record remain visible with the right deadlines after account deferral. Confirm counts against a known fixture and the existing operations alert. Review the Privacy copy and workflow with counsel before publication. See the [local evidence](analytics-review-20261212.md#december-13-support-deadlines).

## December 13 operations reporting acceptance

Before publishing the [hourly report](marketplace-measurement-20261212.md#hourly-operations-check), compare a newly completed check with the authorized monitoring view. Verify signed-in admin, employee, expired PIN and signed-out flows, including direct page requests. Confirm a missed check and a failed check are distinguishable. Do not infer that interrupted jobs had zero failures. Exercise the updated partial scan before relying on the next scheduled snapshot. Previously stored checks retain the old counts.

Review the privacy notice and confirm the production query plan and timing under normal load. Recheck the allowlist, limits and timing against any change to `ops-health`, its schedule or `CronRun` privileges. Keep existing monitoring and alert delivery. No dashboard action grants recovery or payment authority.

## December 13 city catalog acceptance

The [local proof](analytics-review-20261212.md#december-13-city-discovery) exercises synthetic listings. No production change is authorized. Leave `CITY_CATALOG_UNION_ENABLED` off. The existing function rejects the new filter.

1. Reconcile the shared directory changes from #840–841 with the review branch. Check Browse, orphan suburbs, footer ordering and city/category pages on phone and desktop. Test cold and warm caches, expiration after inventory changes and simultaneous requests. A failed radius batch leaves tagged cities available. A failed primary query can omit the directory. Verify a representative geographic distribution and worst-case candidate count fit the two-second batch limit.
2. Review the [draft](rls-drafts/city-catalog.sql) as a separate forward migration with a checked reversal, current predecessor fingerprint, effective grants, provisioning rerun, PostgreSQL 17 proof and the protected release gates. Confirm existing callers, blocks, approximate locations and RLS before and after. Do not execute the draft manually on a hosted database.
3. After separate database release authorization and successful postflight, verify both application versions against the new function before enabling the flag. Check tied sort keys, page links, metadata, category counts and blocked shops. No shopper location collection is needed.
4. To revert behavior, disable the flag first and verify the previous query. Drain all builds that can still send `includeMetroId` before considering a separately authorized database reversal. Do not change applied migration history or broaden grants.

## December 13 map coverage acceptance

Before publishing [map coverage](marketplace-measurement-20261212.md#map-coverage), compare both signed-out map feeds with the report on the same snapshot. Verify the default metrics route avoids both on-demand reads, and test signed-out, employee, expired PIN and authorized administrator sessions. Check narrow layouts, timeouts and concurrent reads on representative data. Recheck seller ordering and limits if either map changes. Review the updated Privacy text before publication. Visitor outcomes require a separate decision and evidence.

## December 13 category coverage acceptance

Before publishing [category coverage](marketplace-measurement-20261212.md#category-coverage), compare the named rows with signed-out Browse and Commission Room at the same time. Exercise the direct URL with a signed-out visitor, employee, expired PIN and authorized admin. Check the default page makes no category read. Compare using a blocked account and confirm the board link preserves its normal filtering. Measure database time and temporary disk use on representative data and concurrent use. Review the notice before publication. If cost is high, keep the report off pending a grouped count design. No new standing data access is required.

## December 13 commission reporting acceptance

Keep [Commission Room interest](marketplace-measurement-20261212.md#commission-room-interest) disabled alongside the weekly draft. Require an explicit review of its additional reads of CommissionRequest and CommissionInterest before the staff function migration. Verify denied direct reads for both logins, active ADMIN and PIN enforcement, grant reconciliation after provisioning and rollback, and query cost with long-lived request history and high maker participation. Confirm deletion, moderation, repeat requests, close and expiration behavior with signed-in fixtures. Review whether repeated reads can reveal small changes and have counsel review notice language and reporting thresholds. No release of this draft through the ordinary migration chain.

## December 13 scheduled email reporting acceptance

Before release, compare the [scheduled batch report](marketplace-measurement-20261212.md#scheduled-email-batches) with authorized scheduler summaries in a test environment, including a skipped slot and repeated deferrals. Confirm signed-out, employee and expired-PIN denial and a successful admin read. Check the five-minute schedule, UTC key format, one-minute duration, 50-claim limit and stored result fields whenever the worker changes. Keep provider and scheduler alerts independent. Review the notice and verify actual email-provider tracking configuration separately. No provider changes or email sends are part of this report.

## December 13 delivered order case reporting acceptance

Keep [buyer case reporting](marketplace-measurement-20261212.md#buyer-cases-on-delivered-orders) behind the disabled weekly report. Before promoting its SQL, review the additional CaseOpenApplication read and confirm both runtime logins still lack direct access. Recheck the 30-day boundary against the deployed buyer case authority, historical application coverage and representative delivery volumes on an authorized test copy. Verify that an automatic dispute alone never counts, that deletion and purge suppress small outcomes and that no identifiers or case text reach the page. Include the conditional privacy wording in counsel review. No production authorization follows from the disposable proof.

## December 13 daily case follow-up acceptance

Check [daily case follow-up](marketplace-measurement-20261212.md#daily-case-follow-up) in an authorized test environment with a real session, expired PIN and employee role. Confirm that any external consumer of the scheduled response understands the corrected `closed` total. Compare seven actual scheduled summaries to the three separate outcomes. Recheck timing and limits if the schedule, hour bucket or batch size changes. Verify that the review link retains the filter and the active queue still sorts by creation time descending. Do not use case age as time spent waiting for staff. If any status approaches 25,000 cases, replace capped page numbers with a reviewed cursor or oldest-first queue before it exceeds the bound. A global oldest-case figure or staff response time needs a separate bounded source and a defined event.

## December 13 checkout safeguards acceptance

Before release, compare [checkout safeguards](marketplace-measurement-20261212.md#operational-checks-on-held-stock) against known scheduled runs in an authorized test environment. Verify the administrator session and PIN boundary, the mixed first day of older and newer summaries, repeated warnings for a single hold, and a late order after the last flagged check. Confirm that the on-call team can reconcile the underlying records separately. No automatic financial action follows from these counts. Review the factual Privacy example before publishing. Keep the separate reconciliation and finance gates in place.

## December 13 staff order evidence acceptance

Before releasing the [staff presentation](analytics-review-20261212.md#december-13-staff-order-evidence), verify staff and expired PIN sessions, older orders, a delayed partial refund, pending and failed states and a case refund against authorized test records. Check long references at phone width. Keep actual settlement, fees and margin out of reporting until separate provider reconciliation establishes the amounts and coverage.

## December 13 Case refund amount acceptance

Hold the [Case change](analytics-review-20261212.md#december-13-case-refund-totals) with the refund lifecycle release. Its SQL is restricted to disposable databases. Before promotion, inventory inconsistent, zero-subtotal and missing-total orders and active claims through an approved read-only path. Include provider-recorded claims and historic orders with no total. Verify the original payment and any refunds independently. Define who can resolve a mismatch and how to record corrections or remaining amounts with an audit trail. The fixture's update is never an operator procedure. An unresolved claim can keep the Case open.

Recheck fingerprints, grants, RLS, lock order, rollback, mixed versions and final creation guards against the reviewed release chain. Verify old workers cannot create refunds on replay before permitting any retries. Require failure on unknown inspection commands on older servers. Confirm in an isolated signed-in environment with test-mode payments that a party, an expired PIN and a wrong amount cannot authorize recovery. Exercise both original and replacement staff members, pending, missing and terminal outcomes, exact partial stock decisions, dismissal, delivery of resolution notices only once, and no provider creation on inspection. Review the gap between the final authorization read and the provider call. Require separate release approval. No new unconditional provider access or financial reporting.

## December 13 seller and checkout refund acceptance

Keep [amount checks and late receipts](analytics-review-20261212.md#december-13-seller-and-blocked-checkout-refund-amounts) with the existing refund lifecycle hold. The app by itself cannot compare participant data with the recorded charge. The SQL is lab-only.

- The [version 2 read-only inventory](order-refund-648-historical-inventory.md) now covers all three refund paths locally. Check the artifact audience, deployment compatibility, query cost and both migration fingerprints. Obtain separate approval for the protected inspection. Treat a failed read as unknown. Inspect current provider state independently, including external refunds and payments with no local order. Keep exceptions on hold.
- Rehearse the [two-step staff flow](analytics-review-20261212.md#december-13-staff-refund-decisions) with a real test-mode charge, different sessions, expired PIN, slow network, active dispute, stale tab and a changed provider result. Verify both queue warnings and the exact action, amount and status before confirming. Check accessibility and errors after a page refresh. Prevent access to older one-step actions across deployment skew and rollback. A flagged order on a database missing the review reason cannot be retried or released through the new form. Keep the database and compatible app rollout together. Confirm independent holds survive a recorded match.
- Verify original charge, item components, provider evidence, transfer reversals and stock before resolving an exception. Test audited resolution of conflicting and partial amounts without editing an immutable receipt or issuing another refund. Confirm the responsible staff member can find the case after a lost response, a full review note or a later delivery generation. Never copy fixture resets into production.
- Verify signed seller and webhook routes together with the real database roles and test-mode provider. Include delayed success, refund failure, stale authority, lost review writes and replay after a restart. Check old workers, mixed app versions, access, rollback and release order before promotion. Confirm no second create, incorrect stock restoration, shipment, notice or financial report during review. Require separate authorization before release.

## December 13 refund workload

Keep `ADMIN_REFUND_WORKLOAD_ENABLED` unset or false. The [operational count](marketplace-measurement-20261212.md#refund-work-in-progress) uses an isolated SQL draft. No production migration or authority is included.

- Before enabling, review the exact small-count audience and notice with counsel. Check signed-in ADMIN, employee, expired PIN and revoked access, including partial page requests. Verify these counts and identifiers stay out of analytics, logs and caches.
- Recheck function ownership, effective and inherited privileges, role provisioning and the grant audit. Require separate staff execution, no direct reads and unchanged RLS. Confirm old versions can still serve and disabling the flag removes the dependency before rollback.
- Test the two-connection staff pool under concurrent dashboard and staff work, with realistic open claims, old locks and long histories. Verify timeouts and access failures cannot show zero. Reconcile against current orders and the restricted inventory, including a release with no payment, missing review flags and pending Case closure. Confirm staff can locate exceptions through authorized operations. Keep settlement reporting blocked.
- Require separate approval for any migration, production read, deployment or switch. The [local proof](analytics-review-20261212.md#december-13-refund-workload) does not satisfy those gates.

### Per-unit shipping

[Local evidence](analytics-review-20261212.md#december-13-per-unit-shipping). The candidate requires a protected release. The [release stage](analytics-review-20261212.md#multi-package-upgrade-and-pause) is compiled into the build.

Verify [checkout addresses and payment recovery](analytics-review-20261212.md#december-15-checkout-addresses-and-payment-recovery) in two signed-in staging tabs and on mobile Safari. Test sign-out during an address save, a delayed response, one pickup and one free delivery, reload during processing and a pre-update tab receiving a handle-only result. Recheck status before another payment attempt. Verify that an address read retry never opts the buyer into saving. Do not guess a correction for historical state codes or capture addresses or secrets in evidence.

Before shipping the [carrier response changes](analytics-review-20261212.md#december-15-carrier-quotes-and-label-receipts), check a real test-mode quote and a separately authorized sandbox label purchase. Confirm completed shipments, matching shipment references for all usable rates, mode flags, and an exact claim metadata echo on the purchase and recovery reads. The quote smoke check cannot prove transaction behavior. Hold release if normal successful purchases would enter manual review. Keep only redacted outcomes. Test two identical units and two different boxes, including reprint of the first label while the second needs review.

Exercise a [seller reload during a label purchase](analytics-review-20261212.md#december-15-seller-reload-during-a-label-purchase) with two signed-in tabs. Check Workshop, Sales, order detail, a confirmed rejection, an ambiguous second label and separate staff review clearance. Confirm that authorized earlier tracking survives and refund or Case restrictions still take priority. Include a legacy order in the rehearsal.

Check [buyer order history](analytics-review-20261212.md#december-14-buyer-order-history) against receipts and detail in staging. Include a pending claim without a provider event, ambiguous results, a partial refund, and shipped packages. Time both cursor directions and the 50-order overview with realistic snapshots. Confirm that legacy rows over the 100-line detail limit have a support path. Exercise [maker refund handoffs](analytics-review-20261212.md#december-14-maker-refund-handoffs) in staging. Compare grouped Sales, ungrouped history, Workshop and detail for held orders and for a single voided label in a partially shipped order. Check the [maker preparation queue](analytics-review-20261212.md#december-15-maker-preparation-queue) during concurrent Case changes and on a large shop with older paid orders. Include both pickup and purged shipping information. Verify history tabs include held rows without prompting preparation, time counts separately from page reads and compare buyer history with detail during an open Case.

Verify [buyer receipts](analytics-review-20261212.md#december-14-buyer-receipts) in staging with real test-mode session amounts. Check ordinary, held, refunded, unavailable and mismatched receipts, including a missing maker in the middle. Confirm that owner-only status survives, no other buyer can view the order and no incomplete or held payment prompts a second charge. Measure a 20-session group with the runtime login and recheck the payment source inventory.

Review [legacy gift wrapping and payment replay](analytics-review-20261212.md#december-14--gift-wrapping-and-payment-replay) before releasing or reversing the paid cart change. Check for paid sessions without an order across the entire predecessor window. The [paid checkout comparison](order-refund-648-historical-inventory.md#paid-checkout-comparison) has synthetic evidence only. Before closure, confirm complete account and time coverage, reconcile each missing, conflicting or incomplete payment privately and recheck late events. The historical refund report alone cannot meet this requirement.

Before deploying this candidate, verify the [paid cart repair](analytics-review-20261212.md#december-14--integration-and-checkout-release-checks) after the refund lifecycle release. Both production build logins must pass [package, refund and repaired cart checks](analytics-review-20261212.md#december-14--shipping-readiness-and-staff-evidence) even in legacy mode. Exercise paused package voids, sibling downloads and refund holds in the provider sandbox. Check support and data-request validation with synthetic records in staging. Keep the draft-only staff tools disabled. A local build or the legacy shipping stage alone cannot establish database compatibility.

Before release check [delivery methods and label claims](analytics-review-20261212.md#december-15-delivery-methods-and-label-claims). Verify the new staged checksum against an unapplied package migration. Count pending orders without either a method or a street and pickup-ready orders without an explicit pickup method using authorized aggregate reads. Plan staff review for any matches. Test stale postage tabs, explicit pickup and legacy shipment confirmation in staging.

1. Verify [the pending-order Case prerequisite](analytics-review-20261212.md#december-13-shipping-release-order) and its ledger entry first. Review the [staged forward migration](../prisma/staged/20261213010000_prepare_order_unit_packages/migration.sql) and [access review](order-package-access-review.md). Keep it outside the automatic migration directory until the protected release is ready. Repeat the [combined rollback and retry rehearsal](analytics-review-20261212.md#december-13-label-deduction-recovery) and [interrupted release recovery](analytics-review-20261212.md#december-13-package-release-interruption) against the final reviewed migration. Prefer the rehearsed one-step Prisma deploy. Use [separate protected targets](analytics-review-20261212.md#ordered-refund-release) for Case, packages and refunds. Plan for older staff sessions to lose dismissal access until the compatible app is serving. Run the [shipping release inspection](analytics-review-20261212.md#december-13-shipping-release-inspection) before and after deployment. Manual recovery would require separate review and a checksum pin. Include the private table, trigger, function and grant inventories in upgrade, retention and rollback proofs. Exercise existing orders, pending claims and pending paid sessions against both app versions with the actual runtime login. Keep paid package records and working readers on rollback.
2. Verify the [staff order and case package views](analytics-review-20261212.md#staff-tracking-and-mixed-labels) with the deployed staff role and PIN gate in staging. Repeat the [package permission rehearsal](analytics-review-20261212.md#package-permission-rehearsal) against the final migration and deployed role configuration. Check operational recovery, accounting, partial refunds, disputes, label costs, exports, retention and delivery across multiple boxes. Confirm manual and paid labels mixed on one order. Repeat the [receipt checks](order-package-access-review.md#closing-a-postage-only-hold-in-the-disposable-lab) after tracking cleanup and across staff sessions. Require fresh independent review for historical receipts without proof of the acknowledged amount. Verify [late carrier credit changes](order-package-access-review.md#late-carrier-credits) and repayment reversals against authenticated sources, including incomplete responses and delivery after closure. Keep order-level alerts quiet until final shipment.
3. Exercise full buyer and seller screens with approved test-mode carriers and payments. Include different sizes and variants, multiple shops, unavailable rates, receipt downloads, price changes, lost responses, retry of a deduction and interruption after the first box. Verify only one charge per intended transaction and no second label for the same unit. Rehearse [interrupted carrier purchases](order-package-access-review.md#interrupted-carrier-purchases) and escalation. Check that a stopped worker reaches the hourly report, that the PIN-protected label queue identifies the order and that recovery clears the live list and the next hourly count. Verify the [protected inspection and recovery handoff](order-package-access-review.md#from-the-queue-to-one-purchase) separately, including a stale review after a retry and an interrupted carrier response. Verify both review reasons, return navigation and the seller hold on older orders without package rows. Confirm a previous eligible label stays downloadable and no second purchase is offered. Rehearse [label download holds](order-package-access-review.md#label-download-holds) with a bookmarked link and a delayed carrier reply in both app versions. Verify the carrier link lifetime and address purge independently.
4. After database preparation is verified, run the [shipping build checks](analytics-review-20261212.md#december-13-shipping-build-checks) with both deployed roles and roll out package readers and fulfillment first. Drain incompatible workers and check old tabs. Before releasing per-unit quote issuance, verify the [postage refund holds](analytics-review-20261212.md#joint-package-and-refund-rehearsal), [staff reconciliation](order-package-access-review.md#disposable-postage-evidence-rehearsal), full grant audit and rollback with retained paid orders. Rehearse a protected change from `active` to `paused` including deployment skew, sessions already created, package downloads and settlement. Verify no old quote issuers remain. Never apply the disposable lab scripts to a shared database.
5. Before enabling corrective repayments, verify the [grouped payment reader](order-package-access-review.md#comparing-corrective-repayments) against an approved test-mode writer. Confirm independent stored IDs, group assignment, freshness across page changes and settlement for 200 units. Check legacy ungrouped records and duplicate payments outside the group. Keep the order under review on gaps or failed reads. Never accept caller-supplied payment records as proof.

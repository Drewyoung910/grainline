# Production UI regression correction queue — 2026-12-08

Baseline: deployed PR #804 / `08bab89f7075d98d45a2690ce1cc317d43fa7eb3`.
Correction branch: `codex/ui-regressions-20261208`, isolated production-804 checkout.
Dirty root and Claude preview checkout are protected. This queue records user
reports, not verified closure. Preserve existing working behavior; no wholesale
messaging redesign. Initial correction authority excluded live account/provider
changes. Drew subsequently explicitly authorized opening checkout with Stripe
test mode retained; the bounded configuration release is recorded below. No
payment/message/account mutation, credential rotation, migration or RLS change
was performed.

## User-reported acceptance checklist

- [ ] R01 Search results loading is blank/slow: show immediate animated skeleton and investigate latency.
- [ ] R02 Listing keyboard arrows work outside the lightbox.
- [ ] R03 Closing lightbox does not paint an unwanted black gallery outline; keep keyboard focus accessible.
- [ ] R04 Checkout flow is broken: establish exact error/cause before changing money behavior.
- [ ] R05 Variant press depth is consistent regardless of label width.
- [ ] R06 Header press feels inward, not downward.
- [ ] R07 Favorite frosted background is actually visible; agree coherent heart/background hover.
- [ ] R08 Header navigation/icon spacing is even.
- [ ] R09 Shop updates has a sensible dedicated Workshop location, not a duplicate external settings shortcut.
- [ ] R10 Workshop notifications do not eject the user into a different workspace.
- [ ] R11 Workshop overview offers View profile.
- [ ] R12 Public shop banner reaches screen edges and meets header on desktop/mobile.
- [ ] R13 Public shop section navigation spans the header width and is not clipped.
- [ ] R14 View-more/chevron links use consistent styling; underline only on hover where appropriate.
- [ ] R15 Analytics offers 7 days, 30 days, 3 months and All time.
- [ ] R16 Slider-looking segmented controls support drag selection as well as click/keyboard.
- [ ] R17 Shop/account segmented backgrounds fit their actual controls, without excess right-side width.
- [ ] R18 Map popup has no pointer-triggered black outline; modernize espresso action styling.
- [ ] R19 Desktop map wheel zoom works without clicking first; retain phone page-scroll protection.
- [ ] R20 Restore concise Added to cart toast (without selected-option dump).
- [ ] R21 Reviews use coherent rating colors, accurate distribution bars and better formatting.
- [ ] R22 Messages preserve the preferred open/dashed visual language, not solid enclosing boxes.
- [ ] R23 Message/inbox/thread loading has visible skeletons.
- [ ] R24 Messages launched in Workshop/Account retain that workspace navigation.
- [ ] R25 Thread-list items have subtle separators.
- [ ] R26 Sending a message hits Something splintered: establish exact error/cause and fix safely.
- [ ] R27 Thread date labels have no colored pill background.
- [ ] R28 Custom-order/Commission thread cards retain appropriate character/color.
- [ ] R29 Thread three-dot menu animates in and its trigger stays active while open.
- [ ] R30 Archive/block feedback supports useful toast/undo where the operation permits it.
- [ ] R31 Restore visible message file attachment option without weakening upload authority.
- [ ] R32 Safari bottom browser surround should match the body color; preserve the previously glassy top appearance. Investigate the actual canvas/footer/browser-theme behavior, not composer transparency. (User clarification 2026-12-08.)
- [ ] R33 Home overscroll matches intended body/header rather than dark canvas.
- [ ] R34 Composer focus/press styling is coherent and has appropriate subtle depth.
- [ ] R35 Admin verification/shop-name occurrences link to the relevant shop profile.
- [ ] R36 Recommend legally proportionate admin user data; no collection expansion without a defined purpose/policy.
- [ ] R37 Search suggestions show readable labels, not slugs/dashes in the query.
- [ ] R38 Remove standalone Sign-in & security from hamburger; retain Sign out and settings access.

## Evidence and work log

Initial source baseline and dirty-root fingerprint verified. Five supplied screenshots
show missing favorite surfaces, gallery/map focus outlines, clipped public-shop
navigation and overwide segmented controls. Next 16.4.6 local loading, error and
mutation guidance read before code changes. Existing Production readiness and CI
do not certify these interaction reports. First runtime-log read encountered an
automatic permission-review timeout, not a provider error; one safe retry remains.

Verification is batched at the end of a cohesive correction pass. Code written is
not a closed checkbox until its relevant behavior/visual control passes.

### Verified runtime causes (not inferred from CI)

- R26: two Production request errors report PostgreSQL `42883` for missing
  `public.grainline_conversation_enqueue_message_email(text,text,text,text,text,text)`.
  Error digest `3566880400`; no message body or participant data is recorded here.
  The source Message and email intent share a transaction, so this failure rolls
  the Message back. The function belongs to existing migration
  `20261201020000_enqueue_direct_message_email_outbox`. That migration predates
  PR #804 and is not added by its source diff. **Blocked on a separately authorized
  protected Production database release.** The read-only pending-migration
  inventory is now complete; its results are recorded below.
  The code correction returns honest failure feedback rather than crashing, but
  is not represented as restoring delivery. Do not bypass the atomic outbox,
  silently drop email delivery, change grants, or run an unbounded migration deploy.
- R04: the existing signed-in Safari cart displays the explicit launch-disabled
  notice and disabled Checkout opens soon button. Public listing shows the same
  notice. Bounded checkout logs contain successful resume reads, not an observed
  payment creation failure. `MARKETPLACE_TRANSACTIONS_ENABLED` remains unchanged.
  Opening purchases is a separate launch/provider decision, not a cosmetic fix.
- R07/R23/R01: the actual deployed browser computes `.favorite-glass` as fully
  transparent with a valid 32px box. Its loaded stylesheet rules contain neither
  `.favorite-glass` nor `.search-skeleton`, despite the committed source containing
  both. This is verified served-CSS absence; its precise build/cache origin is not
  proved. Add base utility fallbacks and require a fresh build plus served-asset
  inspection before any future promotion. Do not claim a cache cause as fact.
- R21: scroll-timeline animation scales a correctly calculated percentage bar
  according to viewport position. Remove that animation so a 100% row always
  looks full; use the same amber as the stars.
- R31: source and public upload routes explicitly reject ordinary-message
  attachments, including on the pre-#804 base. This is not a removed working
  upload button in PR #804. Restoring functional files needs reviewed private
  storage, conversation-bound upload/download authority and deletion/retention
  support; never point private messages at public listing-photo upload storage.

### R36 — Proportionate admin user information

Recommend expanding the useful view of already-held operational records, not
starting broad surveillance: account creation/role/status, verified-contact
status, linked public shop, onboarding status, listings/orders/refund totals,
cases/support history, consent versions/preferences and email-delivery failures.
Use role-based, need-to-know access and record sensitive staff access. City/state
can be useful; do not expose exact private coordinates to general staff.
Do not collect card numbers, passwords, SSNs/identity documents, raw auth tokens,
indefinite full-IP histories or third-party enrichment just to fill an admin page.
Define each purpose, retention period, staff audience and privacy-notice coverage
before adding collection. Legal applicability and state-specific requirements
need counsel review; no claim of universal legal safety is made.

Sources checked: [FTC business privacy/security guide](https://www.ftc.gov/business-guidance/resources/protecting-personal-information-guide-business),
[Texas Attorney General TDPSA overview](https://www.texasattorneygeneral.gov/consumer-protection/file-consumer-complaint/consumer-privacy-rights/texas-data-privacy-and-security-act).
No new personal data was collected or admin access expanded by this pass.

## First correction candidate — implemented, not deployed

The finite batch repairs visible search/inbox/thread skeleton fallbacks, moves
the cold footer-city request beneath its own Suspense boundary, restores listing
arrow keys and quiet focus return, gives favorite glass a base surface, removes
label-width-dependent variant scaling, restores inward header press feedback,
normalizes tool spacing, and removes the hamburger's separate security shortcut.
Settings controls are content-width and support pointer dragging (commit on
release), keyboard selection, vertical-scroll cancellation and link navigation.
Workshop/Analytics now offer a rolling 90-day “3 months” range.

Shop updates has its own `/dashboard/updates` page, using the unchanged owner
projections and broadcast eligibility checks. Old updates-section URLs redirect.
Workshop's cross-workspace notification shortcut is removed; Account keeps it.
Overview adds View profile. Message links carry validated Account/Workshop
context through inbox filtering, thread navigation and archive/unarchive return.
The public profile now has an actual full-width banner/navigation structure,
with centered inner content, rather than viewport-width breakout/shadow tricks.
Eleven plain-chevron links now underline on hover only. Cart confirmation is
concise again; review-bar width no longer depends on scroll animation.

Messaging returns toward the requested open/dashed presentation: no enclosing
solid frame, subtle list separators, plain date labels, warmer request cards and
a search-like composer focus shadow. Three-dot triggers stay active while open;
their fixed menu fades opacity without overriding its positioning transform.
Admin verification's featured, pending, active and revoked shop names link to the
profile. The general Users directory has no seller ID in its existing projection;
that broader link enhancement was not faked by adding a guessed property/query.

### Verification and audit corrections

- All eight new behavior controls fail against the unchanged pre-release source
  at `26bf2fc6cdd16019f2aa787af7019ccd38a7ca33` (tree equal to deployed merge),
  and pass on the candidate. Explicit no-network ports exercise real component
  drag handlers, readable recommendations, bounded return-path normalization,
  navigation, deferred root rendering and desktop map activation behavior.
- The focused batch passes 55/55. An affected-source selection subsequently
  passes 1,028/1,028 checks across 147 files, excluding PostgreSQL proof files.
  Those runs overlap; do not add their totals as unique coverage. Full pristine
  CI/production-build/PG17 acceptance remains a release gate, not claimed here.
- TypeScript passes. Changed-area lint passes; an existing jsx-ast-utils
  TSNonNullExpression diagnostic is retained, not suppressed.
- Actual Next 16.4.6/React component browser controls pass: page arrows change
  1/2 ↔ 2/2; Escape closes the lightbox and returns focus without the black frame;
  favorite surface computes to white alpha 0.66 with 10px blur and a 32px box;
  compact track width is 304.16px with only its 4px right padding; real pointer
  dragging selects the third option; map-dialog focus has no outline; its
  espresso action is rounded; delayed search renders measured colored skeletons;
  three-dot menu stays active and uses opacity-only animation. At 390px, page
  scroll width is exactly 390px and the canvas is rgb(247,245,240).
- End audit caught and corrected a new pending-search dismissal mistake (a
  skeleton could remain after Escape), and rejected viewport-width breakout
  navigation that risked horizontal overflow. Neighboring source assertions were
  reviewed/updated for the actual changed design and moved routes, not disabled.
- Fixture data/photos are artificial and its form does not submit. The fixture
  used webpack development compilation after Turbopack rejected the borrowed
  dependencies' real path outside its root. This setup error is not counted as a
  product defect or a Production build pass. No dependencies were installed.
  Owned IAB/Safari test tabs are closed, original Safari account tab retained,
  viewport override reset, and the owned loopback server is stopped.

### Explicit remaining acceptance / authority boundaries

- R04: the initial inspection found checkout launch-disabled. Drew subsequently
  authorized opening it in test mode; that exact configuration release is below.
  This is not authorization to switch Stripe to live mode or run a test purchase.
- R26: friendly failure feedback prevents the error page, but message delivery
  still needs the missing Production function reconciled/released. No migration
  was run and no message/email was sent in this pass.
- R31: private attachment capability is still blocked; restoring a public-upload
  button is not a safe substitute. Requires reviewed private storage authority.
- R30: archive Undo and honest Unblock feedback are now implemented and verified
  in the follow-up candidate below, but are not yet live.
- R32/R33: canvas/footer source changes are present, but actual iPhone Safari
  browser-chrome transparency/overscroll acceptance still requires that device.
- R35: verification, order list/detail, flagged orders and listing review links
  are implemented. Users-directory and case-queue shop links still need an
  approved bounded projection that supplies the missing shop ID.
- R36: legal/data recommendations only. No new collection or legal certification.
- Remaining visual/in-context authenticated acceptance must check the actual
  pages; artificial component checks are not blanket signed-in end-to-end proof.

Dirty root still has its original `1217b732118241804d3985e2b10a76379f9a4892`
HEAD/status and identical hashes for its six modified tracked files. Claude's
preview override and audit-lab setup are untouched. No merge, deployment,
migration/RLS activation, provider setting or live account mutation occurred.

## Follow-up correction candidate — confirmed feedback and workspace sizing

- R30: Archive/unarchive now return an honest confirmed result from the existing
  authenticated, account-checked, rate-limited actor-bound actions. A shared
  compact/desktop button shows the correct toast and one-use Undo, then preserves
  the bounded inbox destination. Failed or ambiguous responses never announce
  success or expose Undo. Undo refreshes the current route rather than forcing
  someone back after later navigation. No database function or grant changed.
- Blocking offers **Unblock**, not a misleading full Undo. The existing block
  operation also removes reciprocal follows/stock alerts and can expire checkout
  sessions; DELETE cannot restore those side effects. Feedback validates the
  exact `{ok:true, blocked:<requested state>}` response, prevents duplicate
  dispatch and resets request status on errors. An Unblock response does not
  claim to restore follows, alerts or checkouts. Both operations use the unchanged
  server endpoint and authority; no live block/report was sent.
- R35: Admin order list/detail, flagged orders and listing review shop names now
  link with IDs already returned by their existing bounded projections. Legacy
  orders without an ID remain plain labels, not fabricated/broken profile links.
  No extra query, staff role, collected personal data or database authority added.
- R23: The second inbox Suspense fallback now has the same base color/pulse
  fallback as the other loaders and matches the restored open list, not a white
  enclosing card. Updated its source guardrail for the reviewed appearance.
- R24: A real composed-frame check found a remaining mobile regression: retaining
  workspace navigation above a separately full-height thread put the composer at
  y=892–928 in an 844px window. Contextual Messages now shares one viewport-height
  grid between identity, phone navigation and a shrinkable thread row. Columns
  are explicitly minmax(0,1fr); normal Account/Workshop pages do not opt into the
  constrained frame. No JS resize observer or separate positioning system added.

### Follow-up acceptance

The affected application batch passes **433/433 checks across 58 files**, plus
TypeScript, changed-area lint and diff whitespace verification. The ten new
feedback/frame controls execute the real components or server actions with
explicit no-network ports: confirmation, duplicate clicks, lost response,
inverse failure, current authenticated/rate/unavailable denial, legacy shop-ID
absence and message-only frame opt-in. Three applicable controls fail on the
unchanged deployed source: missing Unblock action, false success on a malformed
block response and unlinked Admin order shops. New-feature files absent from the
predecessor are not counted as regression reproductions.

An initial broad selector also picked a historical refund migration packaging
test outside its required staged migration layout. Its immutable successor
allowlist correctly rejected a later source migration. CI explicitly holds that
migration out before this proof (`ci.yml` packaging stage), then restores it
later. No allowlist, migration, test or CI gate was weakened. That unchanged
package remains an existing full-chain CI proof, not a claimed standalone pass.
The only application failure was the stale skeleton-card source assertion;
it was updated for the intended open-list design and visible utility fallback.

Supplementary local browser checks used actual workspace, rail, feedback and
composer components with artificial thread rows and loopback-only mock responses.
Archive → toast → Undo and block → Unblock both completed. Workshop/Account
context and thread changes retained navigation. At 390×844, the composer is now
y=782–818, fully on screen, and document width is exactly 390px. At 390×500 its
bottom is 474px; desktop bottom is 664px in a 720px viewport. These are layout
proofs, not physical iPhone Safari chrome or live message-delivery acceptance.
The viewport override is reset and owned fixture tab/server are closed.

## Authorized test-only checkout opening — live

Drew explicitly directed: **“open checkout. Test mode remains on.”** This
supersedes only the earlier transaction-flag restriction; it does not authorize
live Stripe credentials, migrations/RLS activation or real payments.

- Set only `MARKETPLACE_TRANSACTIONS_ENABLED=true` at the Grainline project's
  Production target; record ID `OjWossqcaOQHVyCF`. It was previously absent,
  which the code treats as false. No credential value was changed or printed.
- Verified both effective server/publishable Stripe keys are test keys and a
  read-only Stripe balance response has `livemode=false`. No charge, checkout
  session, refund or provider configuration was created/changed.
- Redeployed only accepted/live source
  `08bab89f7075d98d45a2690ce1cc317d43fa7eb3` from immutable deployment
  `dpl_DWxavARpL38dGgbS1DAM4fQaNrjW`. The dirty correction tree was not uploaded;
  no redundant GitHub chain or source commit was needed for a flag-only release.
- New deployment `dpl_E4n31RsrM7caFqGyHckmWKijAtmW`,
  `https://grainline-9udyiwome-drew-youngs-projects.vercel.app`, reached READY/STAGED
  with automatic domain assignment disabled. Staged health and the actual
  server-rendered `newCheckoutEnabled=true` passed before normal promotion.
- Postflight independently resolves `thegrainline.com`, `www.thegrainline.com`
  and `grainline.vercel.app` to this deployment; live listing GET reports the
  enabled gate and the deployed security-header/health proof passes.
- One pre-deployment all-environment comparison stopped because a read-generated
  `VERCEL_OIDC_TOKEN` changed. A timed read reproduced that exact generated-token
  difference; Stripe keys were equal before/after and metadata records only the
  requested flag as recently changed. No blind environment overwrite occurred.

Sanitized ignored evidence: `.local-proofs/test-checkout-release-20261208.json`
and `.local-proofs/test-checkout-security-headers-20261208.json`. Previous
deployment remains available as a checkout-closed rollback target; reverting the
project flag would also be needed to keep later deployments closed. Stripe test
mode prevents live charges, **not application database, inventory or email side
effects**. No end-to-end test purchase was performed in Production.

The UI follow-up source remains separate from this live configuration release.

## Code-first message interaction follow-through

The custom-order dialog and report dialog both lacked a synchronous submit
guard: two invocations before the pending render dispatched two requests. Both
now guard the in-flight request before dispatch. Successful custom requests must
return a conversation ID; reports must return the endpoint's `{ok:true}` receipt.
Malformed success responses keep the draft and show unconfirmed-result feedback,
not a false success. This is a client interaction correction, not server-side
idempotency or an automatic retry mechanism.

The thread's custom-order trigger now carries the current bounded inbox context.
“View conversation” closes the dialog and retains Account/Workshop, tab, query
and validated pagination rather than ejecting the user from that workspace.
External and unrecognized return targets remain rejected by the existing helper.

Regression evidence has two deliberately separate targets:

- **Deployed-source negative control:** setting `GRAINLINE_FEEDBACK_BASELINE_ROOT`
  to the unchanged Claude source checkout makes all six new behavior controls
  fail on their intended assertions (duplicate dispatch, false success or lost
  context). This is reproduction, not a failed candidate verification.
- **Corrected candidate:** with that variable absent, the adjacent batch passes
  **82/82 tests**, including the expanded **16-test** feedback file. A subsequent
  explicit `env -u GRAINLINE_FEEDBACK_BASELINE_ROOT` run confirms **16/16 pass**.
  TypeScript, changed-file lint and diff whitespace checks also pass.

The older source-only custom-order navigation assertion now guards the
context-aware destination; executable coverage verifies the actual destination
and dialog closure. No live custom request, report, message, purchase or email
was sent. None of these checks represents Production message-delivery acceptance.

## Message outage — read-only database reconciliation complete

The inventory at `2026-12-08T08:48:41.172Z` confirmed the message-email function is
absent and `20261201020000_enqueue_direct_message_email_outbox` has **zero ledger
attempts**. It is pending, not partially applied. Production PostgreSQL 17 has
462 successful applied migrations against 467 source directories, with these
five pending sources:

1. `20261130010000_correct_pending_order_case_eligibility`
2. `20261201010000_correct_seller_featured_listing_eligibility`
3. `20261201020000_enqueue_direct_message_email_outbox`
4. `20261202010000_prepare_order_seller_payout_ledger`
5. `20261202020000_prepare_user_clerk_lifecycle_sync`

No unresolved failed rows, ledger-only migrations or unreviewed checksum drift
were found. The one checksum difference matches the existing exact historical
exception for `20260523223000_schema_numeric_guards_and_indexes`; no allowlist or
ledger was changed. Catalog/ledger reads used an engine-enforced read-only
transaction and were rolled back; no application rows were collected.

Sanitized evidence is `.local-proofs/message-email-catalog-readonly-20261208.json`
(SHA-256 `d1c6fa4fc01120d9ce26eb24d0c3b4fc275b08421859ba4aeef8f5b5cbb9020f`).
Do not repeat this inventory as unfinished work or run a blanket five-migration
deploy. The next boundary is a scoped protected database release with separate
explicit authority; the disabled general Production workflow is not a usable
repair path. Friendly UI failure does not restore message delivery.

## R04 — Checkout client race corrections (candidate, not live)

Code-path review found defects independent of the former launch-disabled gate.
Before this pass the three affected checkout UI files were byte-identical to
accepted/deployed source `08bab89f7075d98d45a2690ce1cc317d43fa7eb3`.

- Cart and Buy Now could dispatch two creation requests before the disabled
  state rendered. The server's existing ready-lock replay can return the same
  Session to identical Buy Now requests, while the client treats the earlier
  request as stale and cancels it. Both entry points now synchronously admit
  one creation at a time. The existing server locks, stock checks, replay,
  quote signing and rollback authority are unchanged.
- A pending Buy Now creation retains its busy state until its response/cleanup
  settles, including across close/reopen. Address, shipping and gift edits
  cannot invalidate it behind a supposedly locked payment preparation. Resume
  waits for cleanup rather than installing the Session the old response will
  cancel; an existing payable/processing Session does not trigger another lookup.
  Confirmed recovery clears an earlier error; an absent Session does not claim
  recovery. Explicit close and late-session rollback remain available.
- Late cart errors could clear local checkout state or navigate back after
  departure, including during price refresh and partial-creation rollback.
  Generation checks now cover those await boundaries and held-checkout lookup.
  Necessary cancellation still completes without applying stale UI recovery.
- An old address's quote could replace the current selection or clear it on a
  late error. The actual error helper deliberately catches an aborted error
  body, so checking only the thrown error's name was insufficient. The selector
  now checks its own abort signal before applying results/errors/selections or
  scheduling a stale refresh timer. Existing signed-rate expiry/disabled locks
  remain intact.

Verification: **157/157 application tests across 12 files pass**, including
**17 checkout-client controls**. Eleven regression controls intentionally fail
on the unchanged deployed-source negative control; six additional controls cover
retry/unlock, late cancellation, ordinary resume and confirmed recovery. Tests
execute actual handlers/effects with explicit no-network ports. No test Session,
purchase, stock reservation, real address, provider call or database mutation was
created. These local controls do not replace full migrated PostgreSQL17 and
exact-head application/auxiliary CI acceptance before release.

TypeScript and diff checks pass. Changed-file lint has zero errors and the one
preexisting cart mount-loader dependency warning; it was not suppressed or
expanded into a separate refactor. Generated proof artifacts:

- `.local-proofs/checkout-client-final.tap`, SHA-256
  `05f0660c9763afb4be03cc3ed49a6ddcaaeb4815aa6d43a5f9e2c4ee72444eee`:
  corrected candidate, 157 pass / 0 fail.
- `.local-proofs/checkout-client-deployed-negative.tap`, SHA-256
  `1ed0d592d463dd7a579734396c3d4f2e2d929c63f18f4b930df2810c690ca86f`:
  deliberately unchanged deployed-source target, 0 pass / 11 expected failures.

The first reporter write was denied by the local checkout's filesystem sandbox;
the scoped generated-output run succeeded. This was a verification-environment
write failure, not an application defect. No dependency install, local historical
database-chain rerun, CI trigger-only commit or Production operation was needed.

### Exact-head CI failure — proof-runner rejection timing

Run `48029186440`, PostgreSQL17 job `147349612578`, applied/proved all 467
migrations successfully, then failed in the AdminAuditLog competing-Undo proof.
The database correctly denied the losing request with SQLSTATE `55000`; Node
exited on its unhandled rejection because `assert.rejects` was attached only
after awaiting COMMIT. This is proof-runner timing, not a checkout or SQL defect.

The proof now captures result/error immediately (the same pattern already used
in its deletion-first race), then still requires `55000` and the unchanged
single-winner catalog assertions. A strict-Node child reproduction fails before
the correction and passes afterward. All seven focused proof-runner tests pass;
negative controls still fail the child for a different SQLSTATE or two successful
Undo requests. No SQL, migration, lock barrier, timeout or privilege changed.
Fresh exact-head PostgreSQL17 acceptance remains required; the failed gate was
not waived or declared green on the strength of mocked unit checks.

## R04 — Cart reload await-boundary follow-through (candidate, not live)

Code-first review at `9db32fd7a6e0955e6f69bb24d5678c88b940e044` reproduced
another reachable stale-response path in the cart loader. Its generation check
ran after fetch, but not after response-body parsing or saved-cart restoration.
An older parsed response could replace the newest checkout-availability state
or start restoring a guest snapshot after that load was invalidated. A completed
old restore could overwrite current feedback and issue an unnecessary refresh.
Departure also left queued reloads eligible to run.

The existing loader now checks its generation and route lifetime at those
boundaries. Route cleanup invalidates the generation, including effect
cleanup/setup replay; queued loads do nothing after departure. An already-sent
restore still settles and notifies cart counts for committed changes, without
applying obsolete feedback, launching its next read or changing loading state.
The guest-add endpoint, merge/stock policy, server authority and payment behavior
are unchanged. This does **not** solve the separately recorded lost-acknowledgment
guest-restoration idempotency issue (audit ledger P25 item 2).

Verification: **168/168 tests across 13 related files pass**, including seven
new actual-loader/effect controls. Six regressions fail on the unchanged deployed
source and pass on this correction; the seventh preserves ordinary restore,
retryable feedback and refreshed account-cart display. These totals overlap
earlier batches and are not additive. TypeScript and diff checks pass. Changed
lint has zero errors and the same preexisting mount-loader dependency warning.
No browser work, real cart write, payment, message, migration, provider operation
or local historical database-chain run was used.

Ignored generated artifacts:

- `.local-proofs/checkout-loader-final.tap`: 168 pass / 0 fail, SHA-256
  `72b41f8de8faea2a617a90308fb0c3eeadf3948dabeeee03da96520200ef6612`.
- `.local-proofs/checkout-loader-deployed-negative.tap`: 0 pass / 6 deliberate
  failures on the deployed-source target, SHA-256
  `85a36801f2fad939f21fc746fd98398309d465ed9c2beb324d8219b7e402bed7`.

At this pass's start, head `9db32fd7a` had successful PostgreSQL17 parity and
all four auxiliary workflows; its PostgreSQL16/application gate was still
running. Those results are not exact-head acceptance for this additional source
change. The correction remains unmerged/undeployed pending its own acceptance.

### Actionable application CI failure — success receipt versus error parsing

The now-completed predecessor run `48025782034`, PG16/application job
`147338094103`, failed at Tests on exactly one assertion in
`tests/http-rate-limit-followups.test.mjs:52`: its blanket ban on
`await res.json().catch` also prohibited the reviewed successful-report receipt
validation. Local reproduction of that unchanged file has two passing checks and
the same one failure. The application still routes both non-OK block/report
responses through `readApiErrorMessage`; this was not a discovered rate-limit
bypass or a reason to remove successful-response validation.

The guard now checks the two non-OK branches specifically. Two added behavior
controls execute actual block/report handlers plus the real error-body helper
against text/plain HTTP429 responses: Retry-After guidance is visible, with no
success toast, navigation, block-change event or report-success state. Existing
malformed-receipt and draft-retention controls remain intact.

All **29 tests in four focused files pass**; changed test lint and diff checks
pass. Application, Prisma and workflow sources are byte-unchanged from cart
commit `643d6efdfd695020b2a74fee55cae49c765cab0c`. This test-only correction
does not repeat the full local chain or inherit remote acceptance for a new head.
The earlier 168-test cart-loader batch and this overlapping 29-test batch remain
separate evidence, not an invented unique combined count.

Ignored proof artifacts: `.local-proofs/report-rate-guard-before.tap` (the
diagnosed one failure), SHA-256
`e929d6e2a1652c42046d524b1b3bc41b004020ae6c6e1882b6bcedcb305d50c3`;
`.local-proofs/report-rate-guard-final.tap` (29 pass / 0 fail), SHA-256
`04ad0884afd9d49c0db291ea83c16c500ebeb704ed41a9969b8d100963a70533`.

## Workshop/address pending-state follow-through — candidate, not live

Code-first review from `e79ee876942c7e055f2a23724b0f9d54dbc7a877` confirmed
remaining basic interaction gaps in three existing components:

- Workshop stats could apply an old range's parsed body after cancellation, or
  hide current results when an obsolete setup response arrived. The existing
  abort controller is now checked after fetch and body parsing. Range changes
  expose loading state while retaining the prior totals for a stable transition.
  The actual API whitelist and date function already accept rolling 90 days;
  no analytics SQL or authority change was required.
- Address saving admitted two submits before the pending render and left its
  editable address/save choice available while the older address was being
  persisted. A synchronous in-flight ref now admits one save; a native disabled
  fieldset prevents newer edits being discarded when checkout advances. Back is
  outside that fieldset, and late completion after leaving still cannot advance
  checkout. Refusal keeps the address editable and permits a deliberate retry.
- Shop updates had the same pending edit-loss class already recorded in audit
  P13. The composer now locks its message/audience during submission, serializes
  immediate submits, and clears the draft only after the existing API returns
  a nonempty `broadcastId`. Unconfirmed responses retain the draft and ask the
  maker to check the shop before sending again. The contract is **not** an
  invented `ok:true`: the unchanged POST returns `broadcastId`/`recipientCount`.
  The visible message label is now associated using an instance-specific ID.

Both forms construct their JSON from controlled state before sending; disabled
native fields do not drop their submitted values. These are small client-state
corrections, not new draft/mutation machinery, changed weekly broadcast policy,
proof of duplicate payments or a repair for the separately recorded durable
broadcast-fanout gap. Message attachments, message-email Production release and
uncertain guest-cart increment replay retain their existing boundaries.

Final batched verification: **198/198 checks across 14 related files pass**,
including 13 new actual-component lifecycle controls. Nine controls reproduce
on unchanged deployed source and pass after the correction; four preserve
ordinary analytics failure/retry, zero-recipient posting, address validation and
save-refusal recovery. TypeScript, changed-source/test lint and diff checks pass.
No browser fixture, real address save, broadcast, notification, email, checkout,
provider mutation, database operation or local historical full-chain run.

Ignored proof artifacts:

- `.local-proofs/pending-ui-final.tap`: 198 pass / 0 fail, SHA-256
  `4044be1ab299c46e21c1c8ca6b3b192106b28421000e292e8ac2270bb7c95ad7`.
- `.local-proofs/pending-ui-deployed-negative.tap`: 4 positive controls pass /
  9 expected regression failures, SHA-256
  `76f27266aeb4f32a4d496e6fc11be55eaaa9c79f78cf7e7e38875ce9cf175930`.

These overlapping batches are not additive coverage totals. Exact-head required
and auxiliary CI must accept the new source before release. No merge or
application deployment is claimed by this local acceptance.

## Dialog pending-state end audit — candidate, not live

The code-first integration review found the same previously recorded pending
edit-loss class in custom requests and reports: their buttons prevented a second
send, but their fields remained editable while an older submission was in flight.
Its success then removed those unsent edits. Both actual-component controls fail
on the unchanged deployed source and on the pre-correction candidate.

Custom requests now lock their four inputs in a native disabled fieldset while
sending; reports lock their reason/details and existing pending actions in the
same way. Failed responses unlock and retain the draft. Request FormData is
captured synchronously before the pending render, so description, dimensions,
budget and timeline still reach the existing endpoint. The control executes the
real money-input parser rather than silently stubbing the optional budget away.
Existing duplicate-submit guards, confirmed receipts, bounded conversation
navigation, report retry guidance, modal close protection and success behavior
remain covered. No endpoint, SQL, authority, provider state or visual redesign.

The final keyboard audit caught an adjacent shared-focus defect: controls
disabled by a parent fieldset still passed the focus trap's own-attribute query.
Its existing visibility filter now also excludes native `:disabled` matches.
Pending dialogs focus an available action or their container; Tab/Shift-Tab no
longer attempt to focus an inherited-disabled field. Four actual-hook controls
cover those cases and the unchanged ordinary enabled-control cycle. This also
supports the pending address form inside the existing checkout dialog.

Final focused batch: **164/164 checks across 16 test files pass**,
including six new component/hook controls; TypeScript, changed-file lint and
diff checks pass. This overlaps earlier batches, not 164 additional unique
behaviors. The two form controls and three pending-focus controls fail on the
unchanged deployed source; its ordinary focus-cycle control passes. The expanded
batch initially caught one stale guard that counted all `disabled={submitting}`
occurrences, now including the new fieldset. The guard now counts the actual
close buttons, still requiring both X and Cancel to be disabled, rather than
weakening that property. An initial TAP-output attempt was denied by the
filesystem sandbox before tests ran; the authorized isolated-artifact retry
completed normally. No real custom request, report, message or account write.

Ignored artifacts:

- `.local-proofs/dialog-pending-final.tap`: 164 pass / 0 fail, SHA-256
  `8510101e26e9d5fb57458b5c8ea799499bdf0e71aa369878496a9d38e66fff76`.
- `.local-proofs/dialog-pending-deployed-negative.tap`: 0 pass / 2 expected
  failures, SHA-256
  `095b08677ffdf88766c6c452da535017301ddb18e8374d51ca33f319fc6bcbda`.
- `.local-proofs/dialog-focus-deployed-negative.tap`: 1 positive pass /
  3 expected failures, SHA-256
  `708c0bbbf481c7410cba161b3690c2d9d4cba1bbc1240cb2b391e9a6d7b3a630`.

At this review's start, `bf08c2671` had green PostgreSQL17 parity and all four
auxiliaries; PostgreSQL16/application remained running without an actionable
failure. Those results cannot accept a later correction head. Required and
auxiliary exact-head acceptance, source release, physical iPhone Safari checks,
private attachment design and the protected message-email database release are
not marked complete by these local results.

## Segmented-control gesture follow-through — separate candidate, not live

The accepted PR805 head stays unchanged. Follow-up branch
`codex/segmented-gesture-followthrough-20261208` corrects four bounded interaction
classes in the existing shared control, without a new navigation/state framework:

- A drag back to the current URL now supersedes a different pending choice;
  returning to an already-requested option does not dispatch it twice. Gesture
  cancellation restores the prior requested choice, unless fresh props or the
  existing navigation reset key have superseded it.
- Only the owning pointer can finish/cancel a gesture. Unexpected track capture
  loss cancels its preview; child-to-track capture transfer does not.
- Alt/Ctrl/Meta arrow shortcuts retain their browser/OS behavior rather than
  being intercepted as radio selection.
- Native end audit caught focus staying on the pressed, now-unselected option
  after dragging. Release now places the sequential keyboard start after the
  chosen option and blurs it without scrolling or a pointer focus halo.

Final focused batch: **97/97 tests across seven related files pass**, with
TypeScript, changed-file lint and diff checks passing. The 19 new controls have
12 deliberate failures on the unchanged PR805 component and seven positive
countercontrols; the three modified-key failures also reproduce on unchanged
deployed source. Counts overlap earlier batches and are not additive coverage.

An actual Next16.4.6/React local browser fixture verifies native capture transfer,
pending-choice reversal, duplicate suppression and Tab handoff. The new alias
initially failed only in that fixture; a direct source import resolved it and
the original alias configuration was restored. No application build failure is
claimed. Router/Link calls in unit tests and the fixture's delayed parent are
explicit ports, not live App Router navigation or physical Safari acceptance.
No real account, request, payment, message or provider action was performed.
This follow-up still requires its own release acceptance; it is not part of
PR805's already-green exact-head checks and has not been merged or deployed.

## Blog search request follow-through — separate candidate, not live

Branch `codex/search-suggestion-followthrough-20261208` starts at PR806's
unchanged head `048edcb13ccea17fd533cec19c93fd80dd3c5528`. PR805 and PR806 are
not edited by this pass. This closes the source-level Blog stale-selection
residual from the site audit P27 item 2; it does not add another item to the
original 38-report accounting.

- Rendered suggestions belong to the current normalized query. Typing a new
  query removes the old selectable rows before its debounce; a same-page URL
  change retires the old result as well. Pointer selection and ArrowDown/Enter
  cannot choose the previous query's story.
- Clear cancels queued and in-flight suggestions before navigation commits.
  Refocusing an interrupted query retries it; a completed matching query is
  reused. ArrowUp/Down can reverse the dropdown's closing animation instead of
  letting its old close timer discard that explicit reopening.
- Non-success responses are not accepted as results. Popular-topic failures
  retain the local fallback and remain retryable; repeated focus coalesces an
  outstanding topics request.
- Modified navigation keys retain native browser/text-selection behavior. Plain
  keyboard/pointer selection, IME handling and blog-type-preserving topic
  navigation remain covered. No styling redesign or new search/state framework.

Final batch: **101/101 tests across six related files pass**, including 23
actual-component handler/effect controls. Against the unchanged deployed-source
Blog component, those 23 controls produce **16 expected failures and seven
positive passes**. These are overlapping scenarios in four bounded interaction
classes, not 16 independent bugs. TypeScript, changed-file ESLint and diff checks
pass. TypeScript initially encountered this reused checkout's obsolete generated
dev-route validator, referring to the old dashboard listing path. That cache was
preserved at `.local-proofs/blog-search/stale-next-dev-types`, and installed
Next16.4.6 `next typegen` regenerated current route types without a build or an
application-source workaround. No source configuration changed.

Retained ignored transcripts in this checkout:

- `.local-proofs/blog-search-final.tap`, SHA-256
  `e97816356d443793f568f2dbcffa3823308b81686350e58e58cdce1e2fc39607`.
- `.local-proofs/blog-search-negative.tap`, SHA-256
  `b6020863029a489b6052fa87d13d2abfdcea0afdd340e273d5222df24733f05d`.

The tests execute the actual component with controlled React hooks, timers,
fetch responses and router ports, not live App Router/browser E2E or private
account acceptance. No full test/build/CI chain, account, message, payment,
provider, database migration or Production deployment was run. This follow-up
needs its own exact-head release acceptance; parent CI is not inherited.

## Browse reset lifecycle follow-through — same discovery draft, not live

PR807 also contains the small, related filter reset corrections below. Its
accepted parent heads remain unchanged; this is not another PR/CI chain.

- Reopening a mobile filter draft clears the discarded draft's price/location
  errors. An error for the currently open, invalid submission remains visible.
  Existing close/URL-change cancellation of location callbacks remains intact.
- Desktop Reset now clears its pending query before its Link navigation commits.
  A quick rating or tag choice cannot restore the category/tags/rating removed
  by Reset. Reset also retires pending location callbacks and local validation.
  Tag highlights now follow that pending choice, including rapid toggles and
  Reset, rather than advertising the old committed selection until navigation.
- Modified or previously prevented Reset clicks leave this page's draft,
  location request and scroll position alone on both desktop and mobile, keeping
  native new-tab/window intent. The existing Link destinations are retained.
- Blog's existing explicit IME return is preserved as a separate statement from
  its modifier guard, matching the repository's source guardrail without
  changing the behavior accepted in the prior section.

The final focused integration batch passes **169/169 checks across ten related
files**, including 24 new actual-component filter controls. On unchanged
deployed/current-main filter sources those 24 controls produce **18 expected
failures and six positive passes**. Failures overlap four correction classes;
they are not 18 separate bugs. Initial fixture controls did not account for
the Filters count badge or string-valued `aria-hidden`; their label lookup was
corrected before the final negative proof. The earlier fixture-failure output
is retained and is not application failure evidence. TypeScript, changed-file
ESLint and diff checks pass. No full test/build/database chain ran.

Ignored transcripts:

- `.local-proofs/discovery-reset-final-169.tap`, SHA-256
  `672ca5d2a9cfc10053b7afccee4b70e2eafc60dc9791c47f97d3885b9de8530b`.
- `.local-proofs/browse-filter-reset-negative-final.tap`, SHA-256
  `a88c50d8c4c935aeecf381900a6c3c2f749612b14acb200ff3fac9b1071dedf8`.

These are controlled handler/effect/Link/form/geolocation ports, not a browser
navigation or location-permission claim. The broader P39 mixed chip/sidebar
pending-query ownership residual is not closed by this same-sidebar Reset fix.
No new filter framework, dependency, data projection, account action, provider
change, migration, merge or deployment was introduced. Exact-head release gates
and physical/mobile acceptance remain separate.

## Mixed-control Browse intent — P39 follow-through, same draft, not live

The P39 residual above now has a source correction in PR807. The chip module's
global removal sets and sidebar-only query snapshot are replaced with one
Browse-page-scoped pending owner. Sidebar choices, chips, Clear all, Reset,
desktop/mobile sort, the mobile draft's Apply, View click/drag and pagination
combine explicit deltas with the latest requested query. Normal modified links
remain native and do not mutate this page. Empty and nonempty result branches
share the same owner above `BrowseContent`, inside the existing Suspense boundary.

The owner follows Next's actual transition lifetime. Earlier own transitions can
settle while a later choice is pending; completion/interruption restores URL
authority, including an outside search whose target matches an earlier choice.
History explicitly resets pending intent. This is ordinary page context around
the existing Next router, not a global query cache, dependency or new route API.
The shared segmented control gets an optional navigation callback; unchanged
callers keep their existing behavior and hrefs.

The end audit also retired stale sidebar price fields after chip removal and
compares Go with the pending query, so an explicit restoration to the old URL's
price is not incorrectly treated as a no-op. Actually edited prices still
accompany unrelated sidebar changes. The two prior source guardrails now check
the shared owner/wiring rather than the removed global sets/old snapshot.

Final focused batch: **226/226 checks across 15 related files**, including
composed actual handlers, the actual provider's cancellation effects and the
optional segmented click/drag callback. TypeScript, changed-file ESLint and diff
checks pass. The first 12 shared-query controls, run before wiring against
unchanged PR807 head `ffc412fc2`, had eight deliberate caller failures and four
positive controls (two existing callers, two new isolated owner controls). These
are overlapping counterexamples to one query-ownership class, not eight newly
discovered bugs. The initial fixture omitted `window.location.origin`; that
fixture-only failure was corrected and retained separately before this proof.

A separate negative run executed the actual sidebar/chip source from current
main `08bab89f7075d98d45a2690ce1cc317d43fa7eb3` in the existing `production-804`
checkout: ten shared-query caller cases produced **eight deliberate assertion
failures and two existing positive passes**. The affected files match that main
source; no main checkout was edited. This confirms the current-main defect,
not just a difference from an older candidate. The earlier two new isolated
owner positives are not counted as existing-main behavior.

Actual local Next/React browser acceptance with a deliberate 1.2-second server
delay verified final-source mixed choices, View/Page composition, sort/chip
composition, Clear all/new tag, native Back and an outside-search interruption.
The pending query was observed while the old address remained, followed by the
correct settled URL. Native active-price/Go observations preceded the final
transition refinement and remain supplemental, not mislabeled final-source E2E.
Final price and drag acceptance also uses actual-handler controls. See ignored
`.local-proofs/browse-shared-query-native.json` for exact cases and limits.

The Turbopack fixture initially hit linked-dependency/package-root resolution
errors. Its extra root was fixture-only; the bounded existing Webpack runner
with an explicit fixture directory then succeeded. No application config,
package manifest, lockfile or installed dependency changed. Owned tab15 and all
owned server sessions were explicitly closed/stopped; port8788 has no listener.
User tabs and viewport settings were untouched.

Ignored transcripts:

- `.local-proofs/browse-shared-query-before.tap`, SHA-256
  `6c1741aa0a9fc9b852c66faf3215ce03c26d245c6f478fffd60c76c7b7772829`.
- `.local-proofs/browse-shared-query-main-negative.tap`, SHA-256
  `3cff0eb4f7d3de954ff7b6d5ab21e2946e77f7802714d8161c0be770ad819012`.
- `.local-proofs/browse-shared-query-final.tap`, SHA-256
  `8f9994412f1dcacedb91f144159169883a7faef963bf1ae7a30840b31513ec39`.

These proofs close the recorded P39 interaction at the candidate boundary, not
every discovery issue or a live release. No account, database, message, payment,
email, upload, provider, Production workflow, merge or deployment action ran.
PR807 still requires its own exact-head required/auxiliary CI after ordinary
stack reconciliation. Earlier parent CI and overlapping local totals are not
inherited or additive acceptance.

## Discovery-map failure recovery — P34 residual, candidate only

Current main `08bab89f7075d98d45a2690ce1cc317d43fa7eb3` still matches all four
affected map components at the preceding PR807 commit `c3c447320`. `MapCard`
already disposes a failed map and keys coordinate changes correctly; that part
of the earlier P34 finding is not reopened. `AllSellersMap` and `SellersMap`
still retained failed resources and replaced their canvas with a fallback,
preventing a later coordinate update from attaching another map. All three
misdiagnosed transient style/initialization failures as unsupported WebGL and
offered no explicit retry.

The two maker maps now dispose failed maps immediately and exactly once,
including their owned watcher, markers, wheel guard, resize work and timers.
The full map's visibility observer also retires when fallback is displayed.
Their empty map containers remain attached while hidden, so a coordinate change
or one deliberate Retry can initialize a fresh map. The existing keyed MapCard
view also supports manual Retry. There is no automatic retry loop or new map
service. Transient load errors and the capability probe now have different copy;
existing maker links and private-radius coordinate suppression are preserved.
Late cluster expansion cannot animate a disposed map.

Actual component/effect and actual failure-watcher controls cover style failure,
initialization failure, retry, changed coordinates, tile/post-load positive
controls, unsupported capability and private-radius fallback. React commits,
timers, observers and MapLibre are explicit ports, not a live GPU/style-provider
or physical Safari test. The final current-main run produces **14 expected
assertion failures and 9 positive passes in 23 controls**; these are overlapping
cases and missing-recovery controls for the existing P34 class, not 14 new bugs.

The batched corrected run passes **250/250 checks across 14 related files**,
including all 23 map controls and adjacent Browse/appearance/privacy checks.
TypeScript, changed-file ESLint and diff checks pass. The first batch exposed
an unnecessary lost `h-full` class and a stale Browse source assertion from the
previous shared-owner change. The class was retained and the assertion now
checks the shared navigation call plus its router boundary; no behavior test
or gate was disabled. A fixture-only cleanup-order error is retained separately
and is not application failure evidence. Earlier overlapping totals are not
additive coverage. No full build/test/database/CI chain was rerun.

Ignored evidence:

- `.local-proofs/map-fallback-main-final-negative.tap`, SHA-256
  `485d45efa59dc2a88dd8ccc606dac1fbe6ceed2e56f8bf790b7debac5a6753ae`.
- `.local-proofs/map-fallback-final.tap`, SHA-256
  `57bcc2d09cd436853b09d777da43ffac8e232ccd55a553121a192151272dce50`.

Same draft PR807; exact-head CI and application release remain separate.
No map-data projection, privacy/consent authority, credential, dependency,
provider state, live account action, database change, merge or deployment.

## Maker-card read ownership and discovery media — candidate follow-through

The map-card error cache is not permanently stuck: reopening after a failed
read already retries, and a completed successful read is reused. Those positive
controls remain accepted. A different current-main race was reproduced: close
an unfinished card, reopen the same pin and complete its newer read, then settle
the retired request. An old failure deleted the new cache entry; an old success
replaced it. Waiting on JSON after headers did not prevent that late write.
The selected card itself already suppressed its stale state update; the shared
cache was the missing boundary, not an always-wrong rendered card.

The existing effect now aborts its read on cleanup and checks that signal before
any cache/state mutation. Controlled reads deliberately ignore transport abort
to prove the guard, including delayed bodies. Replies must match the requested
maker ID. There is no new request registry, cache, retry loop or data service;
ordinary success reuse, failed-read reopening and Workshop alternatives remain.

The earlier site audit P21 item 9 discovery-media gap is also corrected at its
named surfaces: map cover/avatar, metro maker cover/avatar, Similar Makers avatar
and homepage featured-maker avatars. The adjacent homepage author avatar uses
the same recovery. Reuse `MediaImage`, with one optional `fallbackContent` prop
for existing avatar initials; its omitted-prop behavior is unchanged. Preserve
current geometry/colors and existing HTTPS filtering in map cards. No separate
avatar framework, media storage change, upload path or account data collection.

Actual components/pages run with artificial public projection, fetch, React
commit and image-event ports. The actual `MediaImage` error handler renders its
fallback and resets on a changed URL. This proves handler/composition behavior,
not a real CDN outage, pixel layout or full signed-in browser coverage.
The final current-main negative produces **12 expected failures and three
positive passes across 15 controls**. Counterexamples overlap request ownership,
response identity and the existing media-recovery class; they are not 12 new
independent bugs. The optional-content control is a new helper capability, not
an allegation that older callers lost their initials without a failed image.

The final affected/adjacent batch passes **185/185 checks across 12 files**;
TypeScript, changed-file ESLint and diff checks pass. Earlier overlapping totals
are not additive coverage. A page-fixture author-presentation port was aligned
to its actual `{name,imageUrl}` contract before the final full negative; no
application data contract was changed to accommodate the fixture. No broad
test/build/PostgreSQL chain or CI rerun was needed.

Ignored proofs:

- `.local-proofs/maker-discovery-main-final-negative.tap`, SHA-256
  `1478f744e0c3251207fdd5d52235910a6a882a95f88d5aee229b598c125e6f2a`.
- `.local-proofs/maker-discovery-final.tap`, SHA-256
  `e560a5fff507c3a1b8d9b82abe5300ee581ef22173ff82d7b9489e1f93a6db70`.

The main-target comparison still uses `08bab89...`; the preceding draft changed
only map-card focus/action styling in these touched discovery files, not the
request/media mechanisms reproduced here. This remains draft PR807, not live.
Own final-head release checks, physical Safari, message database-release
authority, private attachments and actual checkout lifecycle remain separate.

## Comment destinations and cover replacement — candidate follow-through

The existing P50 same-article comment-notification residual is corrected at the
shared destination boundary. `safeNotificationPath` retains its same-origin /
scheme/backslash refusals and, only for a single-article Blog route plus a valid
`#comment-<id>`, supplies the existing bounded `comment` query. Other parameters
and the fragment remain. Both the Bell and notifications page already consume
this helper, so stored hash-only notifications also recover without rewriting
rows, intercepting global history or fetching every comment. Ordinary/invalid
anchors and unrelated routes keep their behavior.

The notification authority derives canonical links from source evidence; the
old application `link` argument is not the governing stored destination. No
producer, service function, sealed SQL, target visibility rule or read receipt
was changed. The existing Blog query still decides what is permitted/reachable.

The existing cover failure/replacement class is corrected by keying the inner
viewer to its source URL. Replacing a photo retires its failed/open state and
callbacks; same-source metadata updates preserve an open viewer. A native end
check found a complete zero-width thumbnail still exposed as Expand. The source
had no post-hydration cached/early-failure check; that check now retires the bad
cover without mistaking an unfinished image for failure. The precise failed
resource/event timing was not independently instrumented. No new viewer system,
animation or global overlay ownership policy was introduced.

Final current-main negative: **8 expected failures / 5 positive passes in 13
controls**. The actual Bell handler executes with an already-read notification
and no receipt write. The actual cover handlers and keyed lifecycle run with
explicit React/motion/scroll-lock ports. These are two existing failure classes,
not eight new findings. Final affected batch: **133/133 checks across ten files**;
TypeScript, changed-file lint and diff checks pass. Overlapping earlier totals
are not additive coverage. No full test/build/database/CI chain was rerun.

Actual local Next16.4.6/React acceptance reproduced the legacy hash-only address
with the artificial target absent, then the corrected query+fragment loaded
that target. Final-source cover acceptance showed a settled failed placeholder,
then a loaded replacement (natural width 480), then an open viewer retiring on
another source replacement. The query responder is artificial, not the real
comment-authority/visibility query; no live account or notification was used.
Owned tab16 and server were explicitly closed/stopped, port8788 is clear and no
viewport override or user-tab change was made. Native observation record is
`.local-proofs/discovery-navigation-native.json` (manual, not automated E2E).

Ignored proofs:

- `.local-proofs/discovery-navigation-main-final-negative.tap`, SHA-256
  `324094ec643ec1ef46e9d0102c6f38dc18e82b12a4ab2184e2a06c2b739efec6`.
- `.local-proofs/discovery-navigation-final-complete.tap`, SHA-256
  `234149ff06e3a17ef1088a3bcbd20f46d991ac1bf1eca92ffa2a68683feb27c0`.
- `.local-proofs/discovery-navigation-native.jpg`, SHA-256
  `a474a6f1973b66a66e52c5ab938bb26712632e17cbf8f59f46dd32768a1bbed5`.

Same draft PR807; exact-head required/auxiliary CI and deployment remain
separate. This is not completion of comment policy, all overlay interactions,
physical Safari, private attachments or the protected message database release.

## Saved-search response ownership — candidate follow-through

The query-string guard already ignored ordinary old-search success/errors, but
did not distinguish an earlier request after navigating A → B → A. That response
could mark a newer save complete or replace its pending state with an old error.
The 401 branch also redirected even after leaving the search or unmounting.

`SaveSearchButton` now identifies the active request independently of query
text and retires its UI effects on query/auth-state change or unmount. The guard
covers redirects, decoded error bodies, failures and success. Current refusal
and network failures still permit explicit retry; current 401 still returns to
the same search after sign-in. Payload, saved-search authority and database/API
contracts are unchanged. No POST abort, automatic replay or rollback claim.

Final current-main negative at `08bab89f...`: **10 expected failures / 8 positive
passes in 18 actual-component controls**. Final affected batch: **88/88 checks
across four files**, plus TypeScript, changed-file ESLint and diff checks. These
overlap earlier totals. An initial positive fixture incorrectly expected a
ships-within value for MADE_TO_ORDER; it was corrected to the existing IN_STOCK
contract, with a separate MADE_TO_ORDER omission control. Application payload
semantics were not changed to satisfy the fixture.

Real local Next16.4.6/React reproduced the older main response displaying Saved
while the newer request remained pending. The candidate stayed Saving until its
own response, and an abandoned 401 left the current query in place. HTTP answers
are artificial, with no account/row creation or live auth service. This proves
the bounded same-route interaction, not real saved-search persistence or all
Browse behavior. Owned tab17 and server stopped; port8788 clear, no user-tab or
viewport changes. Disk guard passed8.9GiB; no config/dependency/full-chain change.

Ignored evidence SHA-256:

- `.local-proofs/saved-search-main-final-negative.tap`:
  `b658311a4d48f123adc99d0b2738d792225b96caad1a41d80a550e18f54e0e8f`.
- `.local-proofs/saved-search-final.tap`:
  `2050fce77e8ba9af6368e00af8e25a7c7c581058804eaa9329da6fcf14a2276b`.
- `.local-proofs/saved-search-native.json`:
  `d2e91da80d88fd31b306d2d153935e1bad565d4b57b351fb9a91e249d8453e86`.
- `/private/tmp/grainline-saved-search-ownership-20261208.jpg`:
  `ebb026ae59af895b852bf53a9727016e56a6e4796dd05faf418fe12fb9bbc9e5`.

One response-ownership class corrected as candidate, not ten independent bugs.
Historical sort normalization is already corrected by Browse's canonical
redirect; no redundant sort fix. P21's separate price/decimal-filter contract,
physical Safari, message release/private attachments and real checkout remain
outside this patch. Same draft807 and its own final-head release gates; not live.

## Browse filter validation — scoped candidate correction

P21 item4's submission failures are corrected without widening the saved-search
schema or silently changing a filter. Desktop Go/Enter and mobile Apply use one
range validator with the existing listing-price maximum ($100,000). Invalid
syntax, over-limit values and minimum-over-maximum retain the draft and show
specific errors associated with both inputs. Blank/zero/open-ended ranges,
familiar currency punctuation and the exact maximum remain supported.

An invalid desktop draft cannot piggyback into category/tag/availability links.
Those independent choices still work with the last applied price while the
draft and error stay visible. Reset still discards the draft immediately. This
avoids blocking an optimistic selector without actually navigating it.

Save Search validates before its POST: the same price bounds/order, actual
plain-decimal URL prices, and whole-number rating/distance limits supported by
the current schema. Unsupported linked values get corrective feedback, not a
generic API refusal or rounding into a different search. The existing Browse
decimal parser rejects exponent/hex forms consistently; current valid payloads,
auth recovery, retry and request ownership are unchanged. Server validation is
still authoritative; this is not a new security boundary.

Final current-main controls: **18 expected assertion failures and 3 positive
passes in 21 cases**. Final affected batch: **146/146 checks across six files**,
about1.78seconds; TypeScript, changed-file ESLint and diff checks pass. Actual
component/handler/effect and serializer execution uses explicit React, Next,
form-data and HTTP ports. Not native-browser or saved-row persistence evidence.
Earlier totals overlap. No full test/build/CI/database chain or new dependency.

End audit preserved immediate Reset (using its synchronous edit refs), input
error associations, valid corrections and independent filters. The temporary
"block all filter navigation" approach was removed before commit because it
could leave optimistic controls out of sync. This is one existing filter
compatibility class, not eighteen new bugs.

Ignored final evidence:

- `.local-proofs/browse-filter-limits-main-final-negative.tap`, SHA-256
  `da9d7138c1465e6e6cc8253871fbe6830c30fab8031b0e45955a333d1d2ae622`.
- `.local-proofs/browse-filter-limits-final.tap`, SHA-256
  `9e6a3d294074cea3415b4868b4e70c32509b2d28016cc0e2f35652514347094a`.

**Remaining P21 boundary:** arbitrary old/direct Browse URLs retain the existing
server price clamp and decimal criteria. This patch deliberately refuses to save
unsupported values rather than rewriting their meaning. Full domain closure
requires the visible URL, applied query and saved representation to agree under
an explicit canonicalization/preservation policy; no schema/migration was added
just for this UI correction. Same draft807, not deployed or full audit closure.

## Linked price state — server follow-through

The preceding direct-URL price-clamp residual is corrected in the actual Browse
server component. Prices outside the existing shared domain, reversed ranges,
invalid syntax and values the URL price parser cannot read no longer execute a
clamped or broadened filtered query. They retain the original address/fields,
show **Adjust your price filters** with the specific explanation, and offer a
removable **Price needs adjustment** chip. Existing desktop/mobile controls,
other active filters and clearly labeled featured fallback remain available.
No redirect, URL rewrite or new error-layout system.

Supported prices run and display their exact cents, including zero, open-ended
bounds and $100,000. Valid decimal rating/radius criteria remain exact; this
patch does not round or weaken the catalog authority to fit saved Int fields.
Saving unsupported decimal criteria retains P86's explicit compatibility error.
Supporting decimal saved searches would require a separate schema contract, not
a hidden conversion. P21 item4's misleading price execution and generic save
failure are candidate-corrected under this explicit capability boundary.

Actual-page current-main controls: **7 expected assertion failures / 6 positive
passes in 13 cases**. The affected final batch passes **183/183 across 11 verified
files**, about2.21seconds; TypeScript, scoped ESLint and diff checks pass. Actual
async server content, parser, range validation and rendered branches execute
with explicit auth/catalog/projection/JSX ports. No database, real saved-row,
native-browser or device acceptance is inferred. Public catalog authority and
viewer identity are unchanged; no monetary mutation or schema migration.

Evidence SHA-256:

- `.local-proofs/browse-linked-price-main-negative.tap`:
  `d753356973705839bdeaea45dd0868377b2fe43ac377fe8d1e6207751d16fa7f`.
- `.local-proofs/browse-linked-price-final.tap`:
  `2e1169be80c34e359d734894140de0c201d1fa47050da0c123d631b81d79034f`.

Record correction: P85's 88-check batch covered four files, not five, and P86's
146-check batch covered six, not seven. A nonexistent extra literal test path
was not part of those executed totals. The TAP passing counts were accurate;
the file counts above and PR description are corrected. The current batch
preflights all eleven paths. No old full chain was rerun for that bookkeeping.
Same draft807 and its own release gates; not live or full-site audit closure.

## Public Blog cover and author-page recovery

P20 item11's remaining surface distinction is corrected: failure of an expanded
cover closes/releases that viewer and uses the existing error toast, but does
not remove its working inline cover. Expand remains available for deliberate
retry. Inline failure still owns the existing fallback and unlock behavior;
P84's keyed URL replacement/cached-failure corrections are retained. Its old
test explicitly preserved the destructive expanded-failure behavior; that
expectation is now corrected, not counted as prior closure of this residual.
No new viewer state machine, retry loop, motion or global overlay policy.

P20 item13's author-pagination mismatch is corrected. Metadata and content use
one request-memoized public count/visibility context; count and slice retain the
same visibility cutoff. Titles, share URLs and canonical metadata identify the
actual last page. Out-of-range requests temporarily redirect before reading a
misleading slice, since the author's page count may grow. A stale author slug
and out-of-range page resolve in one hop. Ordinary renamed slugs retain their
permanent redirect; blocked page viewers still stop before count or redirects.
Zero-public-post authors retain page not-found and get non-indexable metadata.
Eligibility, viewer/block rules, selected fields and deterministic ordering are
unchanged. No database schema, author authority or saved-post mutation.

Final selected current-main controls: **6 expected failures / 6 positive passes
in 12 cases**. Final batch: **147/147 across eleven preflighted files**, about
0.59seconds; TypeScript, scoped ESLint and diff checks pass. Actual component
state/handlers and async metadata/page execute with explicit React/memoization,
auth/DB/projection, toast, focus/motion/lock and redirect ports. This is not
native browser focus/scroll restoration, actual React server-cache integration,
database-policy or live CDN acceptance. Earlier totals overlap.

Evidence SHA-256:

- `.local-proofs/blog-recovery-main-final-negative.tap`:
  `4af0e06776d8e447525a8e0861230f74b65d96f905e061fe460a1c12db6b3810`.
- `.local-proofs/blog-recovery-final.tap`:
  `e71cf5a6c338b6106aaf909ba28e998af9fd91bdbe439eb51a63ff0deb056e92`.

Two existing classes corrected as candidates, not six new bugs. Competing
overlays, physical Safari, protected message release/private attachments and
real checkout remain separate. No broad suite/build/CI/PG run, new dependency,
browser/account/provider mutation, merge or deployment.

## Blog video timing and explicit featured-listing capacity

P21 item8 is candidate-corrected: the actual article iframe retains supported
YouTube `start`/`end` seconds and translates numeric or ordered h/m/s `t` values.
An explicit valid start takes precedence (including zero); final duplicate keys
match storage normalization. Invalid/unsafe timing is ignored and an end before
the start is omitted. End is absolute video time, not an offset from start, per
the [provider's player parameters](https://developers.google.com/youtube/player_parameters).
The existing privacy-enhanced host, URL/provider allowlists and iframe permissions
remain unchanged; unrelated controls/tracking parameters are not forwarded.
Vimeo playback is unchanged. Both provider frames identify the article by title.
No player/network or actual seek-precision acceptance is claimed.

P33 item3 is candidate-corrected: the existing checkbox group shows its six-item
capacity and prevents a seventh selection. Chosen items stay enabled/submittable;
removing one enables a replacement. Legacy over-limit visible defaults remain
visible with a recoverable error instead of being truncated. Create and edit
actions return that error for crafted over-limit sets before any post write;
the shared authority refuses them defensively rather than slicing to six.
Maker ACTIVE-owner and staff public-catalog eligibility, ID filtering and all
other write contracts are unchanged. This is not new access to hidden listings.
The existing create limiter still runs before field validation; the separate
rejected-submission quota issue is not closed by this change.

End audit executes actual form handlers, the authority, both server actions and
the article's real video JSX with explicit React/identity/catalog/media/limiter/
transaction/redirect ports. Final **76/76 across ten preflighted files**, about
0.83seconds; TypeScript, scoped lint and diff checks pass. Negative controls:
**21 expected assertion failures / 7 positives in 28 cases** on affected sources
identical to current main `08bab89f7075d98d45a2690ce1cc317d43fa7eb3`.
The read-only fixture checkout is at parent805 `0dcecbc6...`, not main; all eight
executed source files were independently diff-verified identical to that main.
An initial test fixture omitted the status enum and stopped actions early; it
was corrected before these final results. No application failure was hidden.
Two recorded classes, not 21 new bugs; totals overlap earlier batches.

Evidence SHA-256:

- `.local-proofs/blog-video-featured-main-verified-negative.tap`:
  `217a64ec4e53a6573f150929757e9565b04b8e86543d7c86ced5293928a27970`.
- `.local-proofs/blog-video-featured-verified.tap`:
  `3aab7ed07a9fd28ee237c4240c411dcc8a3de949bfd56d1d8162d2a6c40c524e`.

No native form/browser, real post/provider/DB-policy proof, schema, dependency,
full suite/build/CI/PG rerun or operational action. Same draft807 release gates;
not deployed and not full-site closure. Protected checkouts remain untouched.

## Blog validation does not spend the daily publishing allowance

P33 item1/N77's remaining deterministic-refusal sequence is candidate-corrected.
New-post actions now use a separate existing-service limiter instance for
attempts (60 per hour, actor-bound, fail-closed) before parsing/media work.
The unchanged three-publication and twenty-draft rolling-day admissions are
charged only after field/media/type/content validation and maker eligibility.
They remain before slug probing and the transaction, once across collision
retries. No new quota service, reservation/refund protocol or database schema.
Invalid corrections can still hit the short-term attempts limit intentionally;
they no longer use up the scarce daily allowance. Provider unavailability is
reported as temporary service failure, not as an exhausted user allowance.

The actual action, sanitizer, media/video validation, featured-ID authority,
limiter configuration and fail-closed/hashed-key helper execute in tests with
explicit identity, eligibility, media verification, profanity verdict, Upstash
admission and transaction ports. Three rejected 50,001-character articles now
leave the corrected article publishable. Additional controls cover all touched
refusals, the original daily caps, separate draft budget, attempt exhaustion,
provider failure, actor denial and one admission across slug retries.
**84/84 across ten preflighted files**, about1.14seconds; TypeScript, scoped lint
and diff checks pass. Main-identical executed source: **17 expected assertion
failures / 6 positives in23 cases**; all twelve source files in the read-only805
fixture independently match main `08bab89...`. One recorded quota class, not
seventeen new defects. Totals overlap earlier batches.

Evidence SHA-256:

- `.local-proofs/blog-create-allowance-main-negative.tap`:
  `fa85e8c6de7e21d160be0fde2c5ca865b0dd42df1369cedb4c95140726304c45`.
- `.local-proofs/blog-create-allowance-final.tap`:
  `ed7a43c1e1dc5b10488dd6e399bd22d59c7876fd2809a3e789d60b03a7a1ff25`.

The P89 quota residual above is superseded only for pre-admission validation.
Slug-exhaustion, storage/transaction failure or ambiguous committed responses
can still consume a daily admission; this change deliberately does not attempt
exact committed-post counting or automatic quota refunds/replays. Existing
Edit first-publication behavior is untouched. Native form, Redis rolling-window/
distributed-concurrency and actual database write/policy acceptance are not
claimed. No full chain, provider/account mutation, merge or deployment.

## Photo-less listings and existing crop-dialog guard

P20 item12 is candidate-corrected. Photo-less detail galleries now retain the
same responsive frame as ordinary photos, with a neutral **Photo unavailable**
state and an anchored favorite control (or no favorite on owner views). It is
not a fake gallery-opening button. Listing cards no longer request or stretch
the favicon as a product photo: a real secondary photo is used if available,
otherwise the same small shared placeholder is shown. Existing optimizer → raw
image → secondary recovery, ordinary hover requests and failure/source-reset
behavior stay intact. The card media wrapper accepts optional fallback content,
matching the existing MediaImage pattern; unrelated callers are unchanged.
No new image asset/dependency, listing eligibility, API or persistence change.

End batch: **62/62 across eight preflighted files**, about0.48seconds; TypeScript,
scoped lint and diff checks pass. Actual components/effects/handlers execute
with explicit React/DOM-like/image/motion ports. Exact-main08bab89 source was
exported into ignored `.local-proofs/main-photo-media-08bab89.GIr6ou` rather than
mislabeling the805 checkout as identical: ListingGallery differs there in
unrelated keyboard/focus corrections. Main controls show **7 expected assertion
failures / 2 positive passes in9 cases**. The candidate-only pure placeholder
check is not counted as a main control. One missing-photo class, not seven bugs.

Bounded actual local Next acceptance with artificial data: desktop and390px
mobile, honest empty state, secondary-only cards, empty → photo → viewer open/
close → empty. Mobile frame measured342×427.5px, favorite within its bounds,
no page overflow; desktop used the bounded shared frame. No favicon image or
captured browser error/warning. These are component-fixture/browser checks,
not authenticated/live CDN or physical Safari acceptance. Temporary viewport
was reset and owned tab/server closed; disk guard passed at8.9GiB beforehand.

P33 item2's **specific deferred crop-read behind an Alt editor is already fixed
on main**, not another patch to make. The actual EditPhotoGrid Alt handler plus
actual ImageRecropButton read/guard execute together: late source completion
does not mount crop, gives existing feedback, and deliberate retry after closing
Alt works. Main contains repair `2ce7abe54bae684e6c2552296da1b952a53c09b6`.
This supersedes earlier generic P33-open notes for that exact sequence only;
it does not claim universal competing-overlay or native focus acceptance.

Evidence SHA-256:

- `.local-proofs/listing-empty-photo-main-negative.tap`:
  `28c4a78cff03a605e274f75e6934311fe2519060c9acd3a5898311221a748eeb`.
- `.local-proofs/listing-empty-photo-final.tap`:
  `3ef1e893b21a676879e7084e373372abf41818c47489a43d3ab351e1b68a4020`.
- `.local-proofs/listing-empty-photo-native.jpg` (artificial local fixture):
  `9e702de68658e59517573f577030b6174f888240982e012449b224fbd5e9292d`.

One real candidate correction and one old-status correction; earlier totals
overlap. Same draft807 final-head gates remain. No broad suite/build/PG/CI,
real upload/favorite/account/payment/email action, merge or deployment.

## Analytics mixed-input recovery and cent-aware sales labels

P32 items1–2 are candidate-corrected. Keyboard inspection is distinct from a
touch-pinned point: leaving with the keyboard clears the tooltip, a real mouse
move resumes hover even after touch/keyboard use, and a keyboard point remains
inspectable while focus stays on the chart. Touch tap/sideways-drag pinning and
vertical-scroll cancellation remain intact. Alt/Ctrl/Meta navigation shortcuts
are not intercepted. Metric changes, bounds, ordinary mouse release/cancel and
the existing pointer-focus prevention remain unchanged. One local boolean ref,
not a new input framework or chart redesign.

Sales-axis labels now format the existing USD cent ticks with up to two decimal
places instead of rounding all ticks to whole dollars. A one-dollar series
shows $0 / $0.25 / $0.5 / $0.75 / $1 / $1.25 at its six distinct heights. Whole-
dollar/count labels remain compact; exact tooltip, tick positions, chart values,
API queries and all payment/revenue calculations are unchanged.

Actual chart from the full page module executes with explicit hook/commit/SVG
geometry/pointer-capture/resize ports and the actual money/layout helpers. Final
**54/54 across six preflighted files**, about0.68seconds; TypeScript, scoped lint
and diff checks pass. An exact-main08bab89 archive of the three executed source
files supplies **14 expected assertion failures / 9 positives in23 controls**.
This is two recorded chart classes and their edge controls, not14 new bugs.
The old source-only test name falsely promised persistent desktop pinning; its
name/guard now describe touch pinning and keyboard/hover separation accurately.

Actual local Next page with artificial analytics/recent-sales GET responses
confirms keyboard Home/Right selects Day2/$0.25, Tab removes the tooltip and
restores the slider instruction, cent labels fit, and Orders switching retains
normal integer labels. Browser warnings/errors empty. No account, real order
read or financial/provider action. Pure mouse-hover and touch handoffs are
handler proof, not native-device acceptance. The installed use-client and Route
Handlers guides were read; disk guard passed at7.7GiB before reusing local dev.
Owned proof tab/server closed. No broad suite/build/PG/CI or new dependency.

Evidence SHA-256:

- `.local-proofs/analytics-chart-input-main-negative.tap`:
  `ee5c4b3f95cd307c66137b2d77ac13f31a9eb7702a8bb6289b5c23df10d301a3`.
- `.local-proofs/analytics-chart-input-final.tap`:
  `d2d0d2680d88c4f2914e7bf9664e5fce7d3a250337e99b06ba5b0893012cf3b5`.
- `.local-proofs/analytics-chart-input-native.jpg` (artificial local data):
  `7ed21417604de56fba3b95aa6aac48321ec60363356c8312074bbb3bf43d6a4e`.

Two candidate corrections, no additional stale closures; earlier totals overlap.
Same draft807 requires its own final-head release gates. Physical Safari,
authenticated/live-data acceptance and broader site findings remain separate.
Protected checkouts untouched; no merge, deployment or Production mutation.

## FAQ draft preservation and unavailable linked-feed feedback

P32 items3–4 are candidate-corrected. FAQ creation now refuses normalized text
over the existing200-character question /2,000-character answer bounds rather
than saving a shortened prefix and reporting success. Limits count Unicode code
points, matching the unchanged authority's `char_length` contract. Each field
has associated visible limit guidance; the existing `preserveOnError` form keeps
the editable draft. No native UTF-16 `maxLength` was added that would silently
clip a paste or exclude valid Unicode before server feedback. No new form
component, editing workflow, limit service, schema or authority change.

An empty linked feed now explains that its requested shop update is unavailable,
including the existing90-day/no-longer-available distinction and any useful API
eligibility explanation. Plain empty feeds keep their invitation/window copy.
Pending target searches, found updates, bounded pagination, Retry and query
changes retain their existing behavior. The same unavailable explanation serves
empty/nonempty feeds; no content is fetched outside existing visibility/retention.

Final **47/47 across seven preflighted files**, about1.23seconds; TypeScript,
scoped ESLint and diff checks pass. Actual profile page/action/sanitizers and
feed component/effects execute with explicit non-live auth, rate, owner-write,
cache, hook, HTTP and observer ports. Exact-main08bab89 source exported to
`.local-proofs/main-faq-feed-08bab89.jIC5ch` gives **12 expected assertion failures
/12 positive passes across24 controls**. These are two recorded classes and
their controls, not12 new bugs. The unchanged FAQ SQL bounds were inspected;
this does not claim fresh database-policy, native form/scroll or live-account
acceptance. The installed Next Forms guide was read before source changes.

Evidence SHA-256:

- `.local-proofs/faq-feed-main-negative.tap`:
  `68ded704be7b6b18fbf3dc58029748e3afd606eaea7a968da9a94b217454b355`.
- `.local-proofs/faq-feed-final.tap`:
  `548eded2a431a27793fe9f39454399bb086a39e4aa69f25e1586af72db03513e`.

Two candidate corrections, no additional stale closures. Earlier totals overlap.
Same draft807 still needs its own final-head release gates after normal parent
reconciliation. Protected checkouts untouched; no full-chain rerun, native/live
mutation, merge, deployment, workflow or Production operation.

## Pending staff explanations and truthful Blog restoration feedback

P30 item3 / P47's pending-explanation class is candidate-corrected in the three
recorded staff controls. Reject Listing, Remove Listing and Resolve Report now
disable their four explanation/private-note fields while the captured decision
is pending. Success can no longer discard a visible correction that was never
part of the request. Refusal/transport failure retain the draft and restore
editing/cancel/retry. Existing payloads, listing `reviewedAt` witnesses, required
reasons, role/PIN/server guards and participant/private-note separation are
unchanged. Four disabled attributes, not a moderation/draft framework.

P47's stale Blog Unarchive feedback (N112 presentation class) is separately
candidate-corrected. If the author's post is already non-archived, the action
returns neutral no-change feedback instead of claiming it restored a draft.
It does not downgrade an already published post. Actual archived restoration
still writes only DRAFT with the author/ARCHIVED predicate, retains publication
history and reports the operation; a lost guarded write still reports conflict.
Archive, owner/account/admission refusals and cache invalidation are unchanged.

Final **59/59 across six preflighted files**, about0.43seconds; TypeScript,
scoped ESLint and diff checks pass. Actual components/controlled fields/HTTP
handlers and actual manager-rendered bound actions/feedback execute with explicit
non-live hook, network, auth, admission, Prisma, cache and redirect ports. Exact-
main08bab89 source exported to
`.local-proofs/main-staff-blog-feedback-08bab89.3slZ4B` supplies **5 expected
assertion failures /23 positive passes across28 controls**. Two recorded classes
across their callers, not five new bugs. Native disabled-field focus/paint,
concurrent database execution and live moderation/Blog mutation are not claimed.
Installed Next use-client/use-server/redirect guides read before changes.

Evidence SHA-256:

- `.local-proofs/staff-blog-feedback-main-negative.tap`:
  `4fa64cf10bdbbc5fc4db0ea8f4f116589261cfe848356e70bca10e7d1d22cd20`.
- `.local-proofs/staff-blog-feedback-final.tap`:
  `3f415318ebd18e01c2514cec657b04055c7e87d95e9a38f2b2c2f18912a16136`.

Two candidate corrections, no extra stale closures; earlier totals overlap.
Same draft807 release boundaries remain. No dependency, schema/authority change,
full-chain rerun, browser/account write, merge, deployment or Production operation.

## Shop section addresses and honest offline recovery destination

P19 item9 / P46's fragment-history residual is candidate-corrected. Ordinary
Shop/About/Policies activation records its encoded section fragment with the
installed Next-supported native `pushState`, retaining pathname/query and
avoiding duplicate entries for the same fragment. Existing smooth/reduced-motion
scroll, focus handoff, modified/new-tab gestures, scroll-spy/glide settlement and
underline/fade behavior remain. Manual reading does not write history. Two lines
of navigation logic, no new router/hook or navigation framework.

P44's offline action mismatch is also candidate-corrected: the existing root
destination is now honestly labeled Go home instead of Try again. No retry,
service-worker/cache/privacy or middleware behavior was added. N49's separate
offline-install/access gate remains unresolved, not closed by a copy correction.

Final **50/50 across four preflighted files**, about0.54seconds; TypeScript,
scoped ESLint and diff checks pass. Actual tab hooks/click/scroll/settle handlers
run with explicit DOM/clock/history ports, plus real SSR of OfflinePage. Exact-
main08bab89 two-file archive
`.local-proofs/main-shop-sections-08bab89.i74L0G` supplies **8 expected assertion
failures /9 positive passes across17 controls**. Two recorded defects and their
controls, not eight new bugs. Existing WorkshopStats range loading was already
corrected in805; no duplicate patch or new closure of its retained-value labeling
residual was made. Installed Next router/hash/native-history guidance was read.

Actual local Next fixture with artificial shop sections verified primary and
keyboard activation, retained query, About/Policies Back/Forward destinations
and reading positions, direct reload to About, focus handoff and active underline
after hydration. Native Back returned About focus; this is not a universal
history-focus guarantee. Final browser warnings/errors empty. Ignored fixture
needed explicit geometry because Tailwind does not scan its ignored arbitrary
classes; app CSS was not changed. No accounts/full seller data or physical phone
Safari. Disk guard passed at7.8GiB; owned tab/server closed, viewport unchanged.

Evidence SHA-256:

- `.local-proofs/shop-section-navigation-main-negative.tap`:
  `7dfb34493f34a44dfb26b624c38b11835fe9d85b3ff7644e896f7d71503f0a8f`.
- `.local-proofs/shop-section-navigation-final.tap`:
  `5b0c7dd91b960bba2a37fc884839b5e231502cd0dcfdf7039c2d792867fdcae8`.
- `.local-proofs/shop-section-navigation-native.jpg` (local artificial fixture):
  `4121dfdbc38bfa22b3b6f7ab19fbddd449ee6702aaaf308acd34834eb886e24a`.

Two candidate corrections, zero new stale closures; earlier totals overlap.
Same draft807 release/device boundaries remain. Protected checkouts unchanged;
no dependency, full-chain rerun, merge, deploy or Production/account operation.

## Menu exit focus and desktop account-popup ownership

P45 item1's keyboard choice focus loss is candidate-corrected in PillSelect.
Button-mode keyboard choices, including the already-selected choice, hand focus
to the persistent trigger before closing. Escape uses that same immediate
handoff, so a later Tab/outside focus is not overwritten by a delayed return.
Fading choices are inert during the unchanged160ms exit: they cannot re-enter
the tab order while disappearing. Pointer-trigger blur, outside dismissal,
link-mode navigation, redundant-choice suppression and nonmodal dialog roles
remain. No menu-role/arrow-key contract, focus trap or new focus framework.

P18 item18's remaining Avatar/P45 instance is candidate-corrected. Reuse the
existing breakpoint hook at lg to cancel the pending close, clear any obsolete
focus-return intent and close immediately as Header swaps its desktop owner.
Crossing back does not resurrect the stale popup. Normal Escape, pathname exit,
link destinations and shared sign-out helper are unchanged; no auth/provider
behavior or Header redesign.

Final **65/65 across four preflighted files**, about0.41seconds; TypeScript,
scoped ESLint and diff checks pass. Actual components, actual breakpoint hook
and focus/removal/timer/media handlers execute with explicit non-live ports.
Exact-main08bab89 three-file export
`.local-proofs/main-menu-exits-08bab89.icYP4g` supplies **5 expected assertion
failures /11 positive passes across16 controls**. Two recorded classes, not five
new bugs. The actual local Next PillSelect fixture verifies current/new keyboard
choice, immediate Tab to Next control while exit is inert, and retained focus
after removal. No final browser warnings/errors. Avatar resize is hook/media
proof, not physical viewport/CSS acceptance. No account, analytics or sign-out
request. Installed Next use-client guide read; disk guard passed at7.6GiB.
Owned tab/server closed, no viewport override or dependency/config change.

Evidence SHA-256:

- `.local-proofs/menu-exit-ownership-main-negative.tap`:
  `e5e8abc232f3c40d0c9c887c18a1956a448250cf2b43c946ca1a436fa5448ae0`.
- `.local-proofs/menu-exit-ownership-final.tap`:
  `a899e27598f5181d4c337c15ee88f54dc47b354b30ea1427e679d489579c6d4c`.
- `.local-proofs/menu-exit-ownership-native.jpg` (local artificial choices):
  `f089b2dc9ebe33c43163bd65c30ecf2df7fde4d4e4e5d11fbcb2dbb985e03f11`.

Two candidate corrections, no new stale closures; totals overlap. Same draft807
release/manual boundaries remain; protected checkouts unchanged. No full-chain
rerun, merge, deployment, account/provider or Production operation.

## Order-estimate and purchased-label date display

P49's remaining N72 estimate contradiction is candidate-corrected in both order
detail callers. Reuse the existing UTC-day helper and each parent's captured
`now` once for the display decision, also preserving the shipped-after-estimate
history control. Pass that boolean to OrderTimeline rather than asking the
client to decide against a different clock. Expired estimates are Original
estimate, including unshipped orders; future/today estimates remain forecasts.
Delivered progress omits the estimate, and the seller's retained delivered
estimate is explicitly historical. No new forecast, date storage, timer,
shipping service, Case-window or fulfillment/payment-authority change.

P49's purchased-label N90 instance now reuses LocalDate. Visible output stops
at minutes; the ISO time attribute retains its original precision. The shared
server/initial Chicago and viewer-zone behavior, download/tracking destinations,
terminal refusal and purchase/rate-selection lifecycle are unchanged. This does
not close the broader raw timeline formatter/zone or overnight-page residuals.

Final **102/102 across eight preflighted files**, about0.85seconds; TypeScript,
scoped ESLint and diff checks pass. The24 new controls execute both actual order
pages, the actual timeline and label component with explicit identity/read/
no-case ports and actual pure display helpers. Exact-main08bab89 five-file
export `.local-proofs/main-order-dates-08bab89.WxG55Q` reproduces **10 expected
assertion failures /14 positive passes**, not10 independent bugs. Controls cover
late/future/today/midnight/delivered/pending/missing/pickup and purchased/server/
viewer/invalid/absent dates, retained links and unchanged order payloads.

Fixture corrections before final evidence: supplied the synthetic snapshot's
missing MADE_TO_ORDER type, passed milliseconds to the mock-clock API, and
checked seconds in visible text rather than the deliberately precise ISO
attribute. Already-correct midnight paths remain positive controls, not failures
for a missing new prop. No browser hydration/native/device or real DB/provider
claim; no purchase, download, email or account action was activated.

Evidence SHA-256:

- `.local-proofs/order-estimate-date-main-negative.tap`:
  `ea191d6604e09e1c16046782446b941d6ff450d9cd1a5d74320a18ef22d51876`.
- `.local-proofs/order-estimate-date-final.tap`:
  `dae2d5c35856e5a604c413bbc37a471851ec0c7cf21556c20d96b23bc69b5924`.

Two recorded presentation classes advanced, not whole-site/date certification;
earlier totals overlap. Same draft807 release/manual boundaries remain. No new
dependency/schema/framework, full-chain rerun, merge, deploy or Production action.

## Quiet thread date dividers reuse the inbox clock

P26 item3's remaining overnight-label residual is candidate-corrected. Expose
the existing MessageTime day subscription as a hook and consume it in the
thread instead of its hydration-only no-op subscription. Inbox stamps and
thread dividers now share one existing timer; the final subscriber still
clears it. No second clock subsystem or interval, scheduling-policy change,
new date formatter, message read, live-stream or composer redesign.

The thread's calendar-day/DST calculation is already correct on main08bab89;
retain it unchanged and accept its controls rather than claiming another fix.
Server/initial Chicago grouping and viewer-zone formatting are retained, as are
message instants, ordering, minute-level bubble times and reader scroll state.

Final **101/101 across eight preflighted files**, about0.80seconds; TypeScript,
scoped ESLint and diff checks pass. Eleven new controls execute actual thread,
MessageTime, shared subscription/scheduler and calendar source with explicit
React-commit/DOM-scroll/document/stream/clock ports. Exact-main three-file export
`.local-proofs/main-thread-day-08bab89.dcmfeT` gives **8 expected assertion
failures /3 positive passes**: one recorded lifecycle residual, not8 new bugs.
Live and read-only quiet threads update on normal,23-hour and25-hour days;
multiple consumers share one clock and either removal order preserves the
remaining subscriber, then clears the timer on final unmount. No new read,
stream reconnect or scroll was issued by the day update in these controls.

The first fixture import followed avatarInitials' extensionless sanitize import
under plain Node; replace only that decorative avatar dependency with an
explicit test port. No application import/dependency/config change for the
fixture. The existing Commission card SSR test now names the actual shared
date-hook dependency instead of allowing an unspecified no-op stub.

Evidence SHA-256:

- `.local-proofs/thread-day-clock-main-negative.tap`:
  `aadc18306489ed2fb9b253937b3833c398133eddb93289fe93cfe50c1f76ae75`.
- `.local-proofs/thread-day-clock-final.tap`:
  `d8ed8cdd0dfa92a9fc09fc87105c4bee4322d93d126d5af187ccf05882e5063b`.

Not native hydration, a real overnight/suspended browser, OS-zone-change or
physical Safari acceptance. The existing one-second midnight grace is unchanged.
No live account, message/read receipt, provider, attachment, payment or email
operation; message-outbox release remains separate. Draft807 only, totals
overlap, no broad chain/merge/deploy/Production action or whole-site closure.

## Related photo viewers preserve selection and release retired dialogs

P43's remaining N51/P13 viewer instances are candidate-corrected in customer,
workshop and reference galleries. Follow the already-accepted listing policy:
retain the selected customer-photo ID or image URL through refreshed ordering,
otherwise select a valid remaining photo. Empty collections close the viewer
and release the existing focus/scroll guards; restoring photos does not silently
reopen it. Inserting/removing a workshop cover also preserves the viewed URL.
Existing grids, counter-at-one policy, alt text, review destination and ordinary
keyboard controls remain; no replacement gallery or overlay framework.

All three touch handlers now use the listing's horizontal-intent test, with
stationary taps, mostly vertical gestures, zoomed panning and remaining fingers
left alone. Ordinary horizontal navigation/wrapping remains. The shared motion
hook fences close completion to the open viewer session, so a shrink finishing
after empty props retired that viewer cannot close a newly reopened one. Normal
close serialization and a valid completion during same-session refresh remain.
Motion geometry, duration and reduced-motion policy are unchanged.

Final **158/158 across eight preflighted files**, about1.26seconds; TypeScript,
scoped ESLint and diff checks pass. Thirty-one actual component/guard/motion-hook
controls use explicit commit/DOM/focus/animation ports. Exact-main five-file
export `.local-proofs/main-related-viewers-08bab89.vIYUMt` gives **15 expected
assertion failures /16 positive passes**. These are the existing related-viewer
selection/gesture lifecycle classes, not15 new root findings. Render-phase state
reconciliation settles before effects commit in the fixture; shared focus and
wheel guards themselves are actual source, not no-op acceptance.

Native local Next acceptance with artificial inline images verifies customer
and workshop reorder retention, workshop shrink-to-one, reference reorder and
keyboard navigation, and empty-collection dismissal across all three. PageDown
scrolls the page again after customer/reference retirement; final dialogs0 and
scrollY265, browser warnings/errors empty. A reference-source check used the
observed DOM attribute after the read-only evaluator lacked decodeURIComponent;
that tool limitation is not an app failure. Gesture recognition and deliberately
late animation completion remain controlled-port proof, not physical Safari.
Disk guard passed at5.7GiB; owned tab22/server20880 closed, no viewport override.

Evidence SHA-256:

- `.local-proofs/related-photo-viewers-main-negative.tap`:
  `05f75895874ca03285a2b65ee8f1f3e5e1a5474f2c6efd0fd6a4711078ec445d`.
- `.local-proofs/related-photo-viewers-final.tap`:
  `c34a8d3c07879e75be681aa34f48268e53ddf4583f6a46afd14233a70ee0eccf`.
- `.local-proofs/related-photo-viewers-native.jpg` (artificial local reference):
  `b1b9557f4fd44ad9a58927b8319892c0e7f99d86c778c557ced389ae8f3a3d41`.

No account/media upload/provider change, new dependency/schema, full-chain run,
merge, deploy or Production operation. Same draft807 release/manual boundaries;
earlier totals overlap. This does not close every overlay/programmatic-scroll,
broken-image, native-zoom or physical-device finding in the broader audit.

## Feedback capacity preserves important notices and keyboard focus

P22 item6 / P48's remaining feedback-capacity and banner-focus cases are
candidate-corrected. Ordinary toasts still yield at three active notices, but
errors, action-bearing notices and the focused notice are not silently evicted
by later feedback. Retained overflow uses one viewport-bounded scrollable stack,
not a new queue or notification framework. Existing six-second ordinary and
twelve-second action lifetimes, pause/resume, persistent errors, espresso pills
and exit animation remain. A new ordinary notice may yield when all existing
capacity is retained. This is not durable Undo or write-idempotency work.

Programmatic dismissal now uses the existing focus return, without taking focus
from elsewhere or overriding a callback's new destination. Banner dismissal
accepts an optional serializable target ID: the Workshop heading and rejected
listing results are explicit focus destinations. Only a focused Dismiss button
causes handoff, before removal; existing storage and failure behavior remain.
Caller changes are markup only, with no query, identity or authority changes.

Final **148/148 across seven preflighted files**, about0.79seconds; TypeScript,
scoped ESLint and diff checks pass. Fifteen added controls comprise twelve actual
provider/banner component cases with explicit React commit, focus-removal,
timer/Date and storage ports, plus three layout/caller source guards. Exact-main
four-file export `.local-proofs/main-feedback-focus-08bab89.eyoBMi` produces
**ten expected assertion failures /five positive passes**: seven component
failures plus three structural/wiring failures, not ten independent findings.
The two caller guards inspect actual TypeScript AST wiring; they do not execute
authenticated pages or establish database-policy acceptance. The banner fixture
drives the client snapshot, not native hydration/storage-event acceptance.

Native local Next proof uses actual components with artificial notices and no
accounts/API actions. Focused Undo survives ordinary churn and twelve retained
errors; programmatic dismissal returns to its origin without invoking Undo.
Banner dismissal focuses the next heading. Desktop stack602px stays within720px;
at390x690 the stack578px stays within the viewport. Normal Tab traversal reveals
the full final error and Dismiss control. Browser warnings/errors are empty.
An ArrowDown screenshot naturally showed a partially scrolled card, then normal
Tab traversal was checked rather than changing application behavior. A timed
fixture notice was absent in a fresh tab, so it was recreated after DOM/log
inspection; no hydration/timer cause or Production failure is inferred. Disk
guard passed at5.6GiB; owned tabs23/24 and server27769 are closed, port3184 has
no listener, and the temporary viewport override is reset.

Evidence SHA-256:

- `.local-proofs/feedback-focus-main-negative.tap`:
  `20c1743a271cf3a736d9601f0bff6434e128dba5c4469ec5bb80548d9f7b9d39`.
- `.local-proofs/feedback-focus-final.tap`:
  `617896fe6f21b057837e5a32592a51867557a17c072b161d48ab6b7d75d29494`.
- `.local-proofs/feedback-focus-native.jpg` (artificial local notices):
  `affe1fd5b2af4ba83d45ddf699dad45c84480c4f5f37ac38552cf45d0f58a272`.

No new dependency/schema, full-chain rerun, merge/deploy, Production migration/
RLS, provider/credential change, real support/message/email/payment action or
live account mutation. Physical Safari/assistive-technology and broader feedback
findings remain separate. Draft807's own exact-head CI, parent reconciliation
and manual/operational release gates remain open; prior totals overlap.

## Favorite rollback and same-ID collection refresh reconciliation

P16 item5 / P41's two-heart rollback residual is candidate-corrected. Each
FavoriteButton keeps the latest confirmed value received through the existing
same-listing event or its own success. A refused/network-failed optimistic
request restores that value, not its stale pre-request inverse. A 401 also
restores confirmed presentation before the unchanged sign-in redirect. A small
synchronous ref rejects repeated activation before pending state commits and
releases admission in finally. Existing request methods/body, safe error/Terms
redirects, management callbacks, success event, frosted surface and animations
remain. No shared mutation framework, API or server-authority change.

P10/P32 / P41's same-ID Saved/Following residual is also candidate-corrected.
The existing server callers create fresh ID arrays for each listing/post/follow
snapshot. The clients now retire removal markers on that array's identity, not
only joined IDs. A restored row with the same IDs and total becomes visible;
ordinary local rerenders keep markers while refresh is pending. Changed-ID
snapshots, collection arithmetic and existing refresh calls remain unchanged.
No timestamp/revision service, new server query or subscription is introduced.

Final **91/91 across seven preflighted files**, about0.47seconds; TypeScript,
changed-file ESLint and diff checks pass. Eighteen actual-component controls use
explicit React commit, transition, event and deferred HTTP ports. Exact-main
three-file export `.local-proofs/main-favorite-collection-08bab89.VLAKXr` gives
**eight expected assertion failures /ten positive passes**. The eight failures
are save/removal/Terms rollback, same-turn admission, 401 presentation and the
three collection kinds' same-ID refresh, not eight independent root findings.
Positive controls preserve ordinary refusal/retry, same-listing success and
different-listing isolation, a late error body, changed-ID refresh and stable
local-rerender behavior. The pure feedback/return-path/collection helpers used
by the fixtures are unchanged from main. The existing pending source guard now
names the combined transition/ref gate; it is not counted as behavior proof.

Evidence SHA-256:

- `.local-proofs/favorite-collection-main-negative.tap`:
  `9c3848fe687da830d9e5025fc0082f74e060d5e74393b78e222637e83bcd1f59`.
- `.local-proofs/favorite-collection-final.tap`:
  `ed431b1edd2a564603164f1e995121f826a200286d6a5fe4f67659c5b6e72207`.

No fresh native-browser, RSC transport, live relationship/API/database or
cross-tab/account-switch acceptance is claimed. This does not order concurrent
successful writes by their database commit time or certify all stale responses;
it prevents a local failed request overriding an observed confirmed result.
No visual change, new dependency/schema, full-chain rerun, merge/deploy,
Production SQL/RLS, provider/credential, real account/message/email/payment
operation. Draft807's own exact-head CI, parent reconciliation and existing
manual/operational gates remain outstanding. Earlier totals overlap.

## Helpful selection and persistent inline-disclosure semantics

N144's Helpful selected-state gap is candidate-corrected with aria-pressed bound
to the existing authoritative voted state and aria-busy bound to pending work.
Count rendering, visual treatment, eligibility, sign-in, request and refusal
behavior remain unchanged. N92's broader row-specific accessible-name work is
not closed by exposing pressed state.

N145 is advanced for four persistent triggers: mobile listing description,
listing-review Reject, Ban/Unban and audit Undo. Each reports expanded state and
uses an instance-stable useId for its controlled paragraph/form. Conditional
forms supply aria-controls only while present, avoiding dangling references;
the description's paragraph remains controlled through both render keys.
Disclosure triggers explicitly use type=button. Existing layout, truncation,
animations, reason validation, request bodies and action handling are unchanged.
No disclosure framework or role/dialog conversion. The partial-refund and three
replacement-editor surfaces, their focus handoffs, and other cancel/success
focus recovery remain separately open; this does not close all of N145.

Final **117/117 across seven preflighted files**, about0.46seconds; TypeScript,
scoped ESLint and diff checks pass. Seventeen added actual-component controls
use explicit React commits, unique-useId, HTTP, router and sign-in ports.
Exact-main five-file export
`.local-proofs/main-review-disclosure-08bab89.grVlBW` gives **eleven expected
assertion failures /six positive passes**. The negatives cover selected/busy
state and disclosure identity/state, not eleven independent root findings.
Positives preserve short descriptions, refusal/network handling, eligibility,
and staff rationale/draft/cancel behavior without a staff write. The prior
staff-explanation fixture now supplies an explicit useId port; its existing
pending/refusal assertions remain unchanged. N144 is advanced and four of
N145's eight triggers are corrected, not a whole-audit closure.

Evidence SHA-256:

- `.local-proofs/listing-review-disclosure-main-negative.tap`:
  `563d56468c9dd3c988c62550f25e46a4407642fdd8f127533fc3f9f7da06cb83`.
- `.local-proofs/listing-review-disclosure-final.tap`:
  `bf2f554545dd918d601472ced1356a5e975fa14656625188f3db4d69263fdc97`.

No new native browser/assistive-technology, hydration, database-policy, actual
review vote, staff moderation/ban/undo, live account or provider acceptance.
No styling, server action, authority, dependency/schema, full-chain rerun,
merge/deploy or Production SQL/RLS change. Draft807's own exact-head CI, parent
reconciliation and manual gates remain open; earlier totals overlap. P31's
refusal and P40's rail-query leads were source-screened as already corrected,
not reimplemented, recounted or newly certified by this pass.

## Replacement-editor focus and the admin-email success window

N145's three replacement editors (Remove listing, Resolve report and Support
Reply/Admin email) now focus the first editable field after explicit opening.
Cancel/Close returns to the restored trigger only when focus was still inside
that editor; outside focus is not stolen. Default-open email does not autofocus,
and account-bound/locked recipients start at Subject instead of the read-only
recipient. Existing panels, labels, CSS, validation and request bodies remain.
No modal conversion or disclosure framework. This advances focus ownership,
not all remaining N145 semantics or cancel/success/list-removal focus cases.

N119's client-side duplication/draft-loss window is candidate-corrected. A small
send-state ref synchronously admits one send and stays blocked through the
existing sent/1.5-second window. Fields and resubmission are locked while pending
or sent; Close is locked only while pending. Closing a sent editor cancels its
timer and resets the sent draft before reopening; unsent drafts survive ordinary
close. Refusal/network failure preserves the draft and permits deliberate retry.
Unmount clears owned timers and a late success cannot install another timer.
This is not provider idempotency, uncertain-response reconciliation, automatic
retry, a recipient-retarget guarantee or closure of N119's durable-send boundary.

Final **117/117 across seven preflighted files**, about0.55seconds; TypeScript,
scoped ESLint and diff checks pass. Eighteen actual-component controls use
explicit commit/ref/focus-removal/disabled-control, clock, HTTP and router ports.
Exact-main three-file export `.local-proofs/main-inline-staff-08bab89.kY8wod`
gives **nine expected assertion failures /nine positive passes**: focus entry,
recipient focus, admission/sent locking, timer retirement and late completion,
not nine new root findings. The actual main-identical API-error reader runs
against native Response ports; the initial JSON-only refusal port was corrected
and its message asserted before final proof. Existing staff pending tests name
their ref/layout-effect ports; their no-op layout effect is not focus acceptance.

Native local Next proof with artificial data verifies keyboard open/Cancel
focus for all three editors and reply close/reopen. No form was submitted, no
email app opened, and the fixture's email send is disabled. Browser warnings/
errors empty; owned tab25/server76941 closed, port3184 has no listener, no viewport
override. Disk guard passed at5.6GiB. Timed/HTTP races remain controlled-port
evidence, not a live provider or physical Safari/assistive-technology claim.

Evidence SHA-256:

- `.local-proofs/inline-staff-editor-main-negative.tap`:
  `f0dd2ab536573a4ccf19bb6e5e61eb57e4efa3b54e58d644ef6cbad10c651fdc`.
- `.local-proofs/inline-staff-editor-final.tap`:
  `e5c70b6d0f43a3603895bbdd386057c88e1cd9ba4e24b023c5be322f77615b82`.
- `.local-proofs/inline-staff-editor-native.jpg` (artificial local form):
  `6e77be8bc18926ff491a13e39e30e90198dde600cc57fb4e77de6e3fe390acd5`.

No API/authority, database-policy, actual moderation/ban/undo/email/account,
provider/credential, schema/dependency, full-chain, merge/deploy or Production
SQL/RLS operation. Focus already lost through disabling/removing a row and
remaining partial-refund/row-name/disclosure work are not silently closed.
Same draft807 own exact-head CI, parent reconciliation and manual gates remain;
earlier totals overlap, not additive unique coverage or whole-site closure.

## P104 — Focus appearance, actual shop composition and authorized merge

The screenshots show the deployed pre-correction layout. The existing candidate
already puts the banner and SectionTabs outside the max-width listing column.
The added actual-server-page composition test now verifies that boundary through
the exported page/Suspense entry and root wrapper, using artificial auth/data
ports. Its deployed-baseline control fails one layout assertion and passes one
root-wrapper control; it is not a source-text-only assertion.

Shared keyboard focus is neutral stone rather than espresso, and generic
negative-tabindex destinations no longer receive the global interactive outline.
Actual maker-card programmatic focus remains intact without a frame. Text entry
uses its quiet border instead of the additional halo. Remove conflicting local
field rings in admin email, listing review, tag and rich-text controls; preserve
all handlers, labels, pending locks and request bodies. Forced-colors text entry
retains a system-color outline. No blanket keyboard-focus suppression.

The focused batch passes73/73, TypeScript and scoped lint pass. Full lint has
zero errors and the existing cart `load` dependency warning. Actual local Next
renders the real server shop tree with artificial reads and real SectionTabs:
bar bounds are0..1920,0..960,0..390, with matching document widths and no
horizontal overflow. Maker dialog keeps active focus with outline:none; focused
admin email input has a1px stone border and no shadow. Keyboard About retains a
2px neutral cue. These are not physical iPhone Safari or live-account acceptance.
Two local fixture import/JSON-LD port omissions were repaired before acceptance;
they were not application defects. Screenshots retained in
`/private/tmp/grainline-p104-proof.n02Yu9/` pending durable evidence copy.

The formal security-diff tool rejected this valid linked checkout with
`Review changes requires a non-bare Git worktree with a resolvable HEAD`.
No scan/report was created and no no-vulnerability certificate is claimed.
Manual sensitive-path diff review confirms no migration/schema, RLS/grant,
credential/provider configuration, webhook, or checkout/payment-server changes.
Reviewed changed client checkout admission/obsolete-result guards, message
archive/block/custom-order actions, existing message/outbox atomic failure,
actor-scoped analytics range, staff links/forms, and Blog validation/quota
changes against unchanged authority boundaries. This is a bounded regression
review, not a re-audit of every historical protection.

One raw local `npm test` invocation reached the historical migration-leaf staging
guard and failed because that invocation lacks CI's staged migration inventory.
Stopped that owned invocation instead of editing a security test or repeatedly
rerunning it. Full-chain acceptance must come from the repository's normal
staged PostgreSQL16/17 CI, lint and build on the exact release head.

The user explicitly authorized merging the correction stack, not a Production
deployment/migration. PR805 passed all exact-head full-chain/auxiliary gates and
merged ascec7a090233906a6c0155c6c87ca609c056b10af. Consolidate the remaining
reviewed806 changes into807 against main, requiring one final-head CI chain
rather than two serial chains. No trigger commit, force push or gate bypass.
Message delivery, private attachments, physical Safari and durable email retry
remain unresolved; correcting feedback or focus must not represent them fixed.

## P105 — Reconcile the three exact-head CI guardrails

Run48135952099 at658b0a25c failed three assertions in the SellerProfile source
package stage: the obsolete3px focus-halo contract and two query-frontier
snapshots. PG17 and all four auxiliary workflows passed. No blind rerun.

Before changing snapshots, compared both User and SellerProfile AST inventories
against the clean accepted805 checkout. The ONLY distinct expression changes
are in `src/app/blog/author/[slug]/page.tsx`: two existing author-id public
predicate uses became one memoized seller-id predicate plus its returned
`where` use. Direct access, relation access, raw SQL and target opaque accesses
remain zero. Total opaque shapes82 and typed factory definitions11 stay fixed;
User factory/residual counts become64/18 and SellerProfile non-target counts
72/10. Strict updated hashes pin the exact whole frontier; no new factory,
schema, policy, grant or runtime behavior is admitted by this reconciliation.
The existing executed author-page proof requires count and slice to share the
same predicate object; strengthened it to pin seller orderability and the
published-date cutoff as well as published/account-active state. Block denial,
request caching and paging controls remain. The focus guard now pins no halo,
stone border and visible neutral keyboard cues rather than obsolete copy/CSS.
Updated this isolated checkout's canonical design/focus notes to match Drew's
explicit request; protected dirty-main CLAUDE.md is untouched.

Focused104/104 across seven files, changed-test lint and diff checks pass.
The scripts file is excluded by normal lint configuration; its actual verifier
executes in the focused batch. This is focused source/behavior proof, not a
replacement for the next exact-head staged CI chain/build or live DB proof.

## P106 — Exact-head SEO guardrail follow-through

Run48138494485 at95ffa2b passed PG17 and all four auxiliary workflows. Its
PG16/application test step ran6792 tests:6781 passed,10 skipped and1 failed.
The only failure was `tests/seo-landing-routes.test.mjs:32`, which still required
the former inline `publicBlogPostWhere({ sellerProfileId: author.id })` syntax.
The same public-author predicate sharing was already reviewed and behaviorally
proved in P105; no additional application defect was shown by this assertion.

Replace that obsolete assertion with checks for the cached public predicate,
count using its `where`, context derived from the verified author ID and list
using the returned `where`. Keep canonical ID extraction, blocked-viewer ordering,
public seller access and bounded pagination assertions. The local follow-through
exposed a second obsolete assertion in the same test, masked by the first CI
failure: canonical redirects now use the clamped `canonicalHref`. Pin its clamped
page, temporary over-range redirect and permanent renamed-slug redirect rather
than the obsolete inline expression. The executed author-page
tests additionally pin identical count/list predicate identity, published/account
state, publicly orderable seller and date cutoff. Check all tests directly naming
this route plus the strict query-frontier guards before pushing. No application,
SQL, policy, grant, credential or provider behavior changes. No blind CI rerun or
gate bypass; the corrected exact head must complete normal selected-tier CI.

All86 tests across the ten focused author-route/access files pass; changed-test
lint and diff checks pass. This includes every test directly naming this route
and the strict User/SellerProfile query-frontier guards. Application code is
unchanged. Evidence: `.local-proofs/p106-author-focused.tap` and
`.local-proofs/pr807-ci-48138494485-failed.log`.

## P107 — Finish the local text-field override sweep

The final CSS-class sweep found four remaining text-entry halo overrides outside
the initially reviewed field set: seller notes, inventory quantity, staff ban
reason and admin user search. Remove only their local ring/border-focus utilities
so they use the existing quiet global focus border. Preserve validation/context
colors, labels, values, disabled states, request admission and all handlers.
Checkbox/radio cues, contrast-specific lightbox controls, subtle surface borders
and linked-feed destination highlighting are not the erroneous container frame
and are not blanket-deleted.

Extend the existing shared-focus guard to these four controls. The in-flight
241a2af88 CI is deliberately canceled as superseded rather than spending its
remaining full-chain time on a head that will not be merged. Require the next
exact head's normal selected-tier and auxiliary gates; no bypass or trigger-only
commit. No database, policy, authority, provider or payment behavior change.

The grouped batch passes276/276 across18 files, including all nine shared-CSS
consumers and relevant staff, inventory and deletion/privacy guards. Scoped lint
and diff checks pass. Actual field changes are limited to className utilities;
no new focus/blur handlers or state transitions. Evidence:
`.local-proofs/p107-field-focus.tap`.

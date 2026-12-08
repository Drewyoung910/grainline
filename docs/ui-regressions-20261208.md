# Production UI regression correction queue — 2026-12-08

Baseline: deployed PR #804 / `08bab89f7075d98d45a2690ce1cc317d43fa7eb3`.
Correction branch: `codex/ui-regressions-20261208`, isolated production-804 checkout.
Dirty root and Claude preview checkout are protected. This queue records user
reports, not verified closure. Preserve existing working behavior; no wholesale
messaging redesign. No live payment/message/account mutations, credentials,
provider configuration, migration or RLS changes are authorized here.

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
- [ ] R32 Safari bottom browser chrome remains visually transparent; investigate actual message canvas/footer, not composer.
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
  protected Production database release and read-only pending-migration inventory.**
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

- R04: checkout is launch-disabled; testing privately versus opening customer
  purchases needs a real launch decision. No flag/provider change was made.
- R26: friendly failure feedback prevents the error page, but message delivery
  still needs the missing Production function reconciled/released. No migration
  was run and no message/email was sent in this pass.
- R31: private attachment capability is still blocked; restoring a public-upload
  button is not a safe substitute. Requires reviewed private storage authority.
- R30: archive/block toast Undo remains an enhancement, not implemented here;
  closure needs confirmed writes, bounded inverse actions and preserved context.
- R32/R33: canvas/footer source changes are present, but actual iPhone Safari
  browser-chrome transparency/overscroll acceptance still requires that device.
- R35: verification shop links are implemented; general Users-directory shop
  links remain pending a bounded approved projection that supplies the shop ID.
- R36: legal/data recommendations only. No new collection or legal certification.
- Remaining visual/in-context authenticated acceptance must check the actual
  pages; artificial component checks are not blanket signed-in end-to-end proof.

Dirty root still has its original `1217b732118241804d3985e2b10a76379f9a4892`
HEAD/status and identical hashes for its six modified tracked files. Claude's
preview override and audit-lab setup are untouched. No merge, deployment,
migration/RLS activation, provider setting or live account mutation occurred.

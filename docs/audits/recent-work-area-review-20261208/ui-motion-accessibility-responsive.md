# UI, motion, accessibility and responsive review

## Review boundary

- Merged comparison: `18d25e9d7..58640ff4c`.
- This review covers the rendered behavior and product coherence of the changed
  `src/app`, `src/components`, UI hooks and presentation helpers. Domain
  authorization, money, privacy and database behavior remain covered by Areas
  1 through 8.
- No UI source was changed. The dirty root checkout remains untouched.

## Rendered cross-width acceptance (Subarea 9)

### Rendered evidence

- The public site was inspected in the available Chromium surface at 360x800,
  390x844, 768x1024, 1024x768 and 1440x900. Homepage, Browse, listing detail,
  blog, Commission Room, About, Support and Privacy were sampled across the
  applicable widths.
- Every measured public page had `scrollWidth === innerWidth`; no horizontal
  overflow was found at 360 or 1024 px. Browser logs stayed free of warnings and
  errors through the route traversal.
- On phones the homepage hero reaches the top visual plane, the integrated
  header retains stable geometry, the discovery actions form a balanced two-
  column row and the listing gallery keeps its 4:5 composition without arrows.
- At 1440 px the homepage header/hero and listing purchase composition fit the
  first viewport without the earlier white gutter or ratio-swap landing. The
  listing image exposes the full-photo desktop composition, and About/Details
  remain side by side.
- Support fields and legal/public typography stay within a 390 px viewport.
  Commission controls remain one line at phone width and use the edge-clipped
  category row as a horizontal-scroll affordance.
- The visible homepage image bundle uses optimized responsive WebP assets: the
  sampled hero was about 16 KB and visible listing-card variants were generally
  about 2-3 KB. This is materially different from the earlier multi-megabyte
  original-image behavior. Map-tile requests failed only inside the inspection
  bundler and are not counted as a site failure because the rendered map loaded.

### Limits

- The connected environment exposes only the Codex Chromium browser. Safari,
  iPhone WebKit, installed-PWA chrome and signed-in/payment flows were not
  available, so this report does not silently certify them.
- The public HTML lacks the intended `grainline-release-commit` marker. The
  visible result matches the recent redesign, but exact deployed-source
  provenance is therefore unproved; this is RW-20.

### Result

- No additional responsive or animation regression was confirmed in the
  rendered pass. RW-12 remains the source-confirmed desktop map-wheel problem,
  RW-15 remains the focus-cue contrast regression, and RW-20 is the release-
  provenance gap.

## Subarea 1 — global shell and interaction system

### Reviewed

- Root layout, skip link, page canvas, header geometry and home-header state.
- Signed-in and signed-out desktop/mobile header ownership, cart and
  notification badges, search and mobile-menu popovers, auth-state replacement,
  sign-out recovery and account-switch isolation.
- Account and notification popovers, outside/Escape/focus-leave closure,
  breakpoint ownership and focus return.
- Workspace frame/sidebar, sticky phone navigation, identity placeholders,
  count badges and viewport-fitted Messages composition.
- Shared `PillSelect`, `SegmentedControl`, toast stack, page headers, section
  tabs, back links, icon links and reduced-motion behavior.
- Sitewide field and keyboard focus rules, forced-colors fallback, shared
  animation ownership and responsive safe-area/header offsets.

### Behavior that held

- Header positions are reserved while Clerk loads, and account switches do not
  project the previous account's private counts or identity.
- Mobile menus/search and desktop account/notification popovers close on their
  owning breakpoint, cancel exit timers, preserve pointer focus, and restore
  keyboard focus on Escape.
- `PillSelect` hands keyboard focus to its persistent trigger before an option
  disappears; outside pointer/focus dismissal does not steal focus.
- `SegmentedControl` exposes a real radio group in button mode, supports arrow,
  Home and End keys, and separates horizontal drag selection from vertical page
  scrolling. Link mode preserves modified/new-tab navigation.
- Toasts retain errors and actions, pause their own timers for hover/focus,
  return focus only when it is still inside the removed toast, and keep large
  stacks viewport-bounded.
- Reduced-motion rules cover the shared transitions and custom animation
  classes reviewed here; forced-colors mode restores a system focus outline to
  text entry.
- The new footer city read is isolated behind Suspense instead of delaying the
  root/header flush.

### Finding

#### RW-15 — the new quiet text-field focus treatment is below visible-focus contrast

- Severity: **LOW-MEDIUM accessibility regression**.
- Files: `src/app/globals.css` and fields relying on its shared focus rule.
- The change removes the previous three-pixel halo and leaves text inputs,
  textareas and selects with only their one-pixel border changed to
  `stone-400` (`#a8a29e`). That border has 2.52:1 contrast against white and
  2.32:1 against Grainline's cream page canvas. The change from the ordinary
  `neutral-200` border is only 2.04:1. It therefore misses the 3:1 visible-focus
  contrast threshold and can be hard to locate on keyboard focus.
- This is not a reason to restore the heavy espresso ring that prompted the
  redesign. A slightly stronger neutral border plus a restrained inset or
  outer cue can meet contrast without changing layout or reintroducing the
  unwanted brown halo.

### Executed evidence

- 25 accessibility follow-up checks passed.
- 23 motion-stability checks passed.
- 48 shared segmented-control, menu-exit, toast-capacity and feedback-focus
  behavior checks passed through the root dependency loader.
- Source and diff review traced all shared state/timer/focus ownership listed
  above. Native browser and physical-device acceptance remains part of the
  later visual pass, not silently claimed here.

## Subarea 2 — homepage, search and public browse

### Reviewed

- Homepage hero/safe-area plane, one-visit copy entrance, marketplace-stat
  threshold, discovery map placement, horizontal commerce rows, category row,
  maker spotlight, followed-maker feed and blog cards.
- Shared listing cards, delayed-image handling, first-party responsive image
  optimization, legacy-image fallback, alternate-photo hover, photo-only save
  reveal, unavailable state and card-to-detail travel handoff.
- Global search first-open state, coalesced recommendations, request abort and
  latest-request ownership, loading/empty presentation, keyboard combobox
  navigation, IME handling, account-switch cache retirement and responsive
  instance ownership.
- Browse query parsing, public catalog hydration, no-results path, pagination,
  grid/list presentation, sort, saved search and active-filter removal.
- Desktop and phone filters, rapid optimistic query composition, price drafts,
  category menus, availability normalization, geolocation lifecycle, mobile
  dialog focus/scroll ownership and Apply/Reset behavior.
- Horizontal-row edge fades and vertical-wheel behavior. Map interaction and
  failed-style lifecycle findings remain recorded separately as RW-12/RW-13.

### Behavior that held

- The first search focus no longer paints one recommendation set and replaces
  it with another: the panel shows a stable loading presentation until the
  first owned response, and stale responses cannot paint for a newer query.
- Rapid filter, chip, sort, view and pagination changes compose from one
  pending query owner instead of restoring stale URL state. Browser history
  explicitly retires pending intent.
- Desktop price typing survives unrelated filter navigation, invalid drafts do
  not piggyback onto valid filters, and phone drafts are applied or discarded
  as one unit.
- Closing a phone sheet or navigating retires late geolocation callbacks;
  focus and document scrolling are restored by the shared dialog owner.
- Listing-card alternate photos, zoom, save controls and hover shadow are owned
  by the photo surface, not the metadata links. Unsaved controls remain visible
  on touch and keyboard focus, while saved state synchronizes across duplicate
  cards.
- Vertical wheel movement over horizontal homepage rows remains page scroll;
  rows use native horizontal trackpad/touch movement and hide visual
  scrollbars.
- The homepage keeps one optimized local hero image, keeps copy movement off
  the header/photo plane, and suppresses tiny pre-launch marketplace totals
  without deleting the feature.

### Findings

- No additional confirmed finding in this subarea. RW-12 and RW-13 are the
  material discovery-map regressions, and RW-15 applies to the filter/search
  fields that inherit the shared focus rule.

### Executed evidence

- 191 focused accessibility, browse-query ownership, filter validation,
  search-state, photo-motion and UI-motion assertions passed.
- The 19-test header/filter CSS suite then passed with the root CommonJS
  dependency path enabled, including a real Tailwind/PostCSS compilation.
- Source review verified the behavior behind the high-value tests instead of
  treating source-text assertions as browser proof. Native visual acceptance
  remains in the final UI subarea.

## Subarea 3 — listing detail, gallery, purchase and reviews

### Reviewed

- Listing visibility, preview/saved banners, canonical redirect state, breadcrumb,
  two-column composition, purchase panel, custom-work entry, seller card, report
  action, story/details/policy composition, review region and related content.
- Variant intent parsing, selection keyboard behavior, rolling option totals,
  incomplete-selection feedback, anonymous cart snapshots, held-checkout resume,
  transaction-gate presentation and signed-out Buy Now return state.
- Gallery prop replacement, zero-photo fallback, ratio-aware desktop surface,
  mobile crop, decoded-neighbour mounting, optimizer fallback, touch/keyboard
  navigation, thumbnail indicator, card-to-detail travel and portalled lightbox.
- Review aggregate and rating bars, own-review placement, sort/pagination,
  helpful state, verified-purchase styling, photo lightbox, seller reply card and
  reply form, blocked-user filtering and edit locks.

### Behavior that held

- The detail-page motion no longer fades between mismatched card and gallery
  geometries. Phone travel keeps the 4:5 surface; desktop expands the crop into
  the decoded image's actual visible bounds. Neighbours remain mounted, so arrow
  navigation does not flash a newly requested image pale.
- Gallery arrows stop their own click and keyboard events instead of opening the
  lightbox. Vertical drags remain page scroll, horizontal swipes change photos,
  the thumbnail outline moves without replacing selection semantics, and the
  lightbox owns focus, Escape and document-scroll restoration.
- Variant options expose radio-group keyboard behavior and in-stock intent is
  preserved through canonical and sign-in redirects. Displayed price and both
  cart/Buy Now payloads derive from the current option selection; an existing
  held checkout remains resumable while the marketplace gate blocks new ones.
- The review redesign is present rather than lost: it includes all five rating
  bars, sort controls, verified-purchase disclosure, buyer photo viewing, a
  distinct maker-reply card and the maker reply on the buyer's own review.
- Two accepted follow-ups remain explicitly open in
  `docs/ui-polish-acceptance-20261103.md`: durable buyer notification for a maker
  reply and separately reviewed authority for correcting a reply during the
  approved window. The current one-reply API intentionally does not claim either.

### Findings

- No additional confirmed regression in this subarea. RW-09 remains the
  material review-display scalability issue; the domain write itself retains
  the required lock. RW-15 applies to the maker reply textarea and other text
  fields that inherit the shared focus treatment.

### Executed evidence

- 232 focused assertions passed across gallery rendering and failure recovery,
  photo motion, Buy Now held-session behavior, return-URL preservation, variant
  accessibility, review display/votes/reply ownership, transaction gating and
  responsive motion guardrails.
- Source tracing verified which checks execute real component and route behavior
  and which are structural guardrails. Cross-browser visual acceptance remains
  reserved for the final UI subarea.

## Subarea 4 — Messages and conversation workflows

### Reviewed

- Messages layout ownership, desktop conversation rail, phone inbox/thread
  transition, workspace embedding, loading states and viewport/safe-area fit.
- Inbox actor query, unread and awaiting-reply counts, archive/search filters,
  bounded cursor paging, request cancellation, search debounce and rail refresh.
- Conversation list accessibility, current/unread state, seller identity and
  return-path preservation across account and workshop entry points.
- Thread participant/staff-PIN authority, block state, listing context, custom
  order eligibility, latest/earlier message paging and server-action delivery.
- Composer draft ownership, IME-safe sending, post-submit typing preservation,
  responsive height, context removal and safe-area placement.
- Live stream failure/recovery/backoff, visibility changes, read-receipt
  coalescing, send refresh, cursor merge, scroll anchoring and day boundaries.
- Ordinary, attachment, commission-interest, custom-request and custom-listing
  message presentation; archive/unarchive feedback and Undo behavior.

### Behavior that held

- Desktop keeps one conversation rail mounted while threads change; phone
  animates only the intentional inbox-to-thread step. Thread filter controls no
  longer navigate away from the open conversation.
- Search, unread, awaiting-reply and archived views share one control/list
  system. Counts remain visible in filtered and archived states, and the server
  owns the authoritative all-unread count rather than deriving it from the page.
- Inbox and thread reads are actor-bound and paginated. Superseded rail/history
  requests are aborted, an earlier-message insert preserves the visible anchor,
  and stable cursor merging prevents duplicate or out-of-order messages.
- Live updates back off and recover, stop while hidden, coalesce read writes and
  keep a clear delayed-connection status after repeated failures. Staff review
  mode disables participant side effects and identifies both authors.
- The composer preserves text typed while a prior send is pending, avoids
  submitting during IME composition, keeps failed drafts, and refreshes only
  after the atomic message/outbox write reports success.
- Blocking keeps history readable while removing write/custom-order controls;
  archive errors are explicit, confirmed changes provide Undo, and return paths
  retain the caller's account/workshop inbox state.
- Loading states use the same pane and composer geometry as the final thread,
  avoiding the previous page-wide layout switch.

### Findings

- No additional confirmed regression in this subarea. RW-10 remains the
  material internationalization defect: the client counts UTF-16 units while
  the server accepts 2,000 Unicode code points. RW-15 also applies to the search
  and composer fields that inherit the shared low-contrast focus treatment.

### Executed evidence

- 79 focused assertions passed across staff-thread privacy, message outbox and
  cursor behavior, live read receipts, stream recovery, inbox counts and paging,
  archive confirmation/Undo, block/report/custom-request pending states, DST and
  midnight labels, IME sending, viewport fit and navigation consistency.
- Source tracing covered failure, race and cancellation paths behind those
  tests. Signed-in native-browser acceptance remains part of the final visual
  pass and is not inferred from structural tests.

## Subarea 5 — buyer account surfaces

### Reviewed

- Account overview, active-order progress, recent orders, saved pieces and
  searches, following summary and buyer/seller workspace handoff.
- Canonical paginated order history, the bounded legacy order-list route and
  list-position return behavior from order detail.
- Saved listings/posts, following, reviews, saved searches, blocked accounts,
  commission requests and the followed-maker feed.
- Optimistic removal reconciliation, counts, empty/refreshing states, cursor and
  page bounds, expired commission presentation and unavailable linked updates.
- Account notification sections, email-suppression explanation, Clerk security
  entry, account export, destructive confirmation and deletion recovery.
- Session expiry, account switching and local browser-state retirement.

### Behavior that held

- Orders and reviews are paginated and clamp invalid/out-of-range pages. The
  canonical account order list preserves its cursor/page when a detail page
  returns; the older dashboard list is a bounded compatibility view and links
  visitors to the canonical complete history.
- Saved and following collections remove confirmed local changes immediately,
  show an honest refreshing state when a page becomes empty, and retire local
  removal markers as soon as fresh server data arrives.
- Saved-search links use one shared label/query builder, including sort and
  normalized availability. Delete/unblock refusal and rate-limit states are
  shown instead of being mistaken for success.
- The followed-maker feed bounds and cancels requests, stops automatic retry
  after failure, preserves saved state, excludes blocked/unavailable makers and
  searches later pages for a notification-linked shop update without letting a
  stale response own the view.
- Account settings separate in-app, optional email, always-attempted email,
  sign-in security and privacy controls without removing any existing setting.
- Export and deletion require fresh Clerk reverification, explicit same-origin
  requests and actor-bound server reads. Typed DELETE state is tied to the
  active account, irreversible server completion is not relabeled as retryable
  after sign-out failure, and signed-out requests return to the exact page.

### Findings

- No additional confirmed regression in this subarea. RW-15 applies to account
  search, confirmation and settings fields that inherit the shared focus cue.
- The blocked-account authority intentionally exposes the latest 50 rows and
  the commission history exposes the latest 100. The refreshed UI now states
  those bounds instead of claiming a complete count. They are existing product
  limits rather than regressions in this range; cursor pagination is the
  proportional future improvement if real accounts approach either cap.

### Executed evidence

- 164 focused assertions passed across account/feed target ownership, privacy
  observability, order/refund/estimate consistency, account-switch local-state
  cleanup, saved-search request ownership, review disclosure, shared feedback
  focus and account navigation/copy guardrails.
- Source review traced server and client authority, pagination and failure paths
  rather than treating the UI source-contract checks as runtime proof.

## Subarea 6 — Workshop and maker operations

### Reviewed

- Workshop overview, readiness/status banners, attention queues and links into
  orders, listings, shipping, payout, Guild and updates work.
- Listing management tabs/counts/paging, create/edit/custom-listing forms,
  status transitions, variants, stock, fulfillment windows, package data,
  tags, photo upload/re-crop/order/alt text and unsaved-draft recovery.
- Inventory display and the idempotent stock-adjustment journal, including
  ambiguous response recovery and account-scoped browser state.
- Shop settings sections, Stripe connect/dashboard links, payout failure,
  vacation mode, map/pickup, shipping methods, ship-from address, carrier and
  default-package settings, plus notification preferences.
- Shop profile identity/story/gallery/social/policy/custom-order/gift-wrap,
  FAQs, featured work and avatar removal; onboarding steps and completion.
- Seller order history/detail, fulfillment, labels, tracking, refunds, private
  notes, cases, estimates and payment presentation.
- Notifications, shop updates, analytics/chart interaction, recent sales,
  Guild applications/metrics, and the maker/staff blog manager/editor.

### Behavior that held

- Listing writes remain owner-bound, revision-aware and version-bind the AI
  decision to the exact content/photo manifests reviewed. Custom listings
  recheck the conversation, buyer, block state and delivery of the ready link.
- Form feedback preserves post-submit typing, refuses saves during photo
  upload, restores recoverable drafts without restoring stale hidden authority
  fields, and covers native fields plus photo/tag/variant/editor widgets.
- Variant-price replacement, stock mutation replay, listing status conflicts,
  upload provenance and active checkout expiry retain their safety behavior.
- Shop shipping fields are labeled, US-state/country constrained and bounded;
  the saved pickup position is distinct from a merely viewed map center.
  Notification settings retain every existing in-app and email control.
- Order lists and blog management are paginated. Payment/refund, shipping and
  case states use the same actor-bound authorities reviewed in Areas 4 and 6;
  ambiguous provider state remains recoverable rather than presented as a
  second safe refund.
- Analytics aborts stale range requests, offers an explicit retry, prevents a
  vertical touch from being captured by its chart, supports keyboard point
  inspection and labels the range and Guild metric semantics more accurately.
- Blog create/edit keeps media ownership, featured-listing eligibility,
  moderation, rate budgets, stale-write protection and first-publication-only
  follower fan-out. Archive/unarchive feedback reflects the guarded result.

### Findings

- RW-16: the new onboarding delivery row is advisory rather than a completion
  gate. Even with `deliveryReady=false`, the maker can mark onboarding complete
  and permanently leave the wizard with an unbuyable first listing.
- RW-17: Inventory improves its former 100-row cap to 1,000 but still filters
  sold rows after the cap and provides no pagination or truncation notice.
- RW-14 remains the underlying readiness-calculation defect for address-only
  calculated-shipping shops. RW-08 remains the contradictory seller refund
  panel. RW-15 applies throughout the Workshop text fields.

### Executed evidence

- 166 focused assertions passed across listing forms, variant/price state,
  photo empty/failure recovery, custom listings, stock replay, shipping
  settings, onboarding, analytics/chart input, blog budgets/status/selection,
  shared form feedback and Workshop status.
- Source review traced the server actions and database authorities behind the
  UI. The existing onboarding summary test checks only the heading/copy and is
  why RW-16's enabled button and server completion condition remained green.

## Subarea 7 — Admin and staff operations

### Reviewed

- Staff shell, desktop and phone navigation, queue badges, PIN gate, loading and
  error recovery.
- User directory, account-state labels, search, paging, ban/unban, administrator
  email and deleted-account behavior.
- Listing review queue, all reviews, report queue, blog-comment moderation,
  broadcasts, support/legal requests, orders needing review, all orders and Case
  queues/details.
- Audit log filters, actor labels, undo eligibility and failed Clerk-sync retry.
- Guild Member and Guild Master applications, eligibility evidence, cached/fresh
  metrics, approval/rejection/revocation/reinstatement, featured-maker slots and
  independent cursor paging for all five queues.
- Pending, refused, stale-row, expired-PIN and provider-side-effect states for
  every changed destructive control.

### Behavior that held

- The visual redesign did not weaken staff authorization. Sensitive pages still
  require an active staff account and the session-bound PIN; administrator-only
  destinations and controls stay hidden from employees and are rechecked at the
  mutation boundary.
- Destructive actions retain their evidence and concurrency fences. Listing
  removal requires a maker-visible reason and reviewed-row timestamp; report
  resolution separates participant-visible rationale from the internal note;
  label void evidence and status transition share one transaction; audit undo
  excludes the original actor and expires after 24 hours.
- Staff lists no longer silently imply completeness. Users, reviews, orders,
  Cases, support requests, broadcasts, blog posts and Guild cohorts are paged or
  state their bounded queue. The listing review and pending-comment queues show
  the complete count and explicitly say when only the oldest bounded slice is
  visible.
- Admin email remains limited to an active registered Grainline account and is
  revalidated by the route. Support requests from external or inactive addresses
  offer only the staff member's mail client, and the page states that replies are
  not retained on the request.
- Hidden, held and removed moderation targets use explicit staff-preview or
  context views rather than ordinary public links. Staff review of a reported
  conversation continues through the report-bound staff authority without
  making the employee a participant.
- Guild actions re-read current application, account and eligibility state. The
  UI requires checklist confirmation and rejection reasons, exposes stale or
  missing metrics honestly, and keeps feature/reinstate controls administrator
  only. Paging one Guild queue preserves the other queues and returns to the
  exact section anchor.
- Empty, rate-limited, stale and failed states stay distinguishable from success.
  Focus moves into inline editors and returns to the trigger on cancellation;
  pending fields lock together so the submitted explanation cannot drift.

### Findings

- No additional regression was confirmed in this UI subarea. RW-01 remains the
  material Admin-domain defect: the scheduled Guild revocation path can act on
  stale listing-threshold state after resynchronization fails. RW-15 applies to
  the many staff text fields that inherit the shared low-contrast focus cue.
- The reports cursor offers `Back to first` rather than a full previous-page
  stack. This is a modest navigation tradeoff, not data loss: the queue is oldest
  first, stable and completely traversable forward. Extra history machinery is
  not justified at the current staff volume.

### Executed evidence

- 190 focused assertions passed across admin route/action guards, PIN expiry,
  audit durability and concurrency, undo actor policy, registered-recipient
  email, label-void rollback, moderation mutation behavior, pagination, staff
  conversation review, database staff-role provisioning, pending-field locking,
  navigation and account-state presentation.
- Several of those tests execute server actions and PostgreSQL behavior; others
  are structural UI contracts. Source tracing was used to verify their claimed
  boundaries rather than treating regex assertions as rendered-browser proof.

## Subarea 8 — blog, commissions and public/legal surfaces

### Reviewed

- Public blog index, author and post pages; query parsing, canonical paging,
  search/type/sort state, suggestions, saves, comments, copy links, media and
  notification-linked comment targets.
- Commission board, local/national views, detail visibility, closed states,
  interest cards, owner actions, final-state confirmation and both the dialog
  and standalone request forms.
- About, accessibility, shipping/returns, trust/safety, support, Privacy,
  Terms, Why Grainline, offline and route-error pages, including all changed
  product promises and legal-copy removals/additions.
- Shared public-page header and support-request fields, pending lock, receipt
  announcement and error behavior.

### Behavior that held

- Blog author and index pages clamp malformed or out-of-range pagination,
  preserve canonical seller identity and keep blocked/private content out of
  public results. Typed suggestion requests now have request ownership,
  cancellation, retry and URL-navigation retirement.
- Saves and comments preserve actor/block authority, report failed writes,
  focus the support receipt/comment result, and do not mislabel a failure as a
  successful local change. Notification links can reveal the exact approved
  comment without publishing hidden siblings.
- Commission board/detail reads preserve owner, public, block, expiry and
  closed-request rules. Counts and cards are bounded, destructive final states
  require confirmation, and the shared request form uses code-point-aware
  minimum lengths and retains a direct-page fallback.
- The public-page redesign keeps the existing support, case, dispute, payment,
  account-rights and maker-fee features. The Privacy and Terms changes mostly
  narrow overbroad tax, territorial and processor claims rather than removing
  application functionality. Both documents still carry an explicit attorney-
  review draft notice, so this review does not treat the copy as legal approval.
- Support fields lock as one fieldset after submission begins, keeping the
  captured request coherent; success announces and focuses its reference
  receipt. Error and offline pages keep a usable recovery path.

### Findings

- RW-18 is an inherited but still-visible first-open blog-search swap: fallback
  topics render immediately, then the first successful popular-tags response
  replaces them while the panel is open. The recent request-ownership work did
  not cover this empty-query path.
- RW-19 is a new standalone commission-post history regression. Dirtying the
  form adds the guard's duplicate entry, but a successful post pushes the board
  above it without releasing/replacing that entry; Back therefore returns to a
  cleared `/commission/new` form.
- RW-15 applies to the public search, request and support fields. The rewritten
  legal pages remain attorney-gated; no new code-level contradiction or removed
  product control was confirmed in their changed copy.

### Executed evidence

- 219 focused assertions passed across blog authority, pagination, suggestions,
  comment/save state, commission access and quotas, legal/fee copy, SEO routes,
  support receipts/routes, offline recovery, shared feedback and recent public
  UI guardrails.
- Those tests include real component request-race execution for typed blog
  suggestions but no first-popular-topic loading assertion, and only a source
  assertion for the unsaved-change hook. Source tracing supplied the missing
  evidence for RW-18 and RW-19.

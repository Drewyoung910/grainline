# Grainline

A woodworking marketplace built with Next.js, similar to Etsy/Amazon but focused on woodworking makers and their products. Sellers can list items, appear as pins on a local map, and receive payments via Stripe Connect.

Completed audit/fix pass history lives in `CLOSED_AUDIT_HISTORY.md`. Keep current architecture, helpers, schema/env notes, and future-agent behavior contracts in this file; move completed audit-pass log sections older than 60 days to the archive instead of accumulating them inline.

Strategic roadmap, recruitment playbooks, referral system phasing, and "things not to do" live in `STRATEGY.md`. CLAUDE.md is the codebase contract; STRATEGY.md is what hasn't been built yet and why. Update STRATEGY.md after any session that produces a strategic decision.

## Codex Operating Discipline

These rules exist to survive context compaction and multi-agent handoffs. Read this section before long audit, security, or launch-hardening work.

### Source of truth

- 2026-11-04 to Codex's return: Drew directed Claude to fix bugs on branch `claude/fixes-20261104` for Codex to review; see `docs/fix-log-20261104.md`.
- Work from `/Users/drewyoung/grainline` on `main` unless Drew explicitly says otherwise.
- Treat Claude/other-agent findings as allegations, not facts. Verify each one against current `main` before fixing or closing it.
- Before every RLS production inspection, ENABLE, or FORCE dispatch, reconcile
  Claude findings added since the prior release checkpoint against the exact
  source head and current Production evidence. Record each related allegation
  as verified, stale/false, deferred with closure criteria, or unrelated in the
  table-specific pre-RLS audit. A verified current-schema or protected-workflow
  defect blocks that dispatch until its forward fix and focused regression proof
  are accepted. Never infer closure from Claude's status text alone.
- Treat prior Codex/agent open/closed status summaries as snapshots, not current
  truth. Before repeating that a finding is open, fixed, stale, or deferred,
  re-check current `HEAD`, recent commits, relevant source/tests, and latest CI.
- Treat Claude/Fable as a junior read-only reviewer: useful for leads and edge
  cases, but not authoritative. Do not let Claude/Fable edit, stage, commit, or
  close findings. Parent Codex must independently re-read the cited code, check
  whether Claude missed adjacent logic, and reject conclusions whose exploit
  shape or product logic does not hold.
- Do not commit raw Claude audit imports. `audit_open_findings.md` can contain unvetted findings; move only verified fixes or verified-stale findings into `audit_closed.md`. Regression tests must not read raw audit imports; assert stable source, docs, or the closed ledger instead.
- Keep a running tally after each pass: verified real fixed, verified stale/false-positive closed, deferred/manual, and remaining unvetted.
- Deferred means tracked, not parked. Any deferred/manual item that remains
  after a pass must be represented in `docs/deferred-launch-backlog.md` or an
  explicitly linked runbook/legal record with closure criteria. Prefer closing
  one cohesive deferred section before broadening to a new audit area unless CI
  is red, Drew redirects, or external evidence is blocking.
- If another worktree such as `.claude/worktrees/sleepy-hypatia-*` appears, compare it to main only when needed; do not assume it is current.
- Before a local dependency install, disposable PostgreSQL proof, full test/build
  pass, or Next production build, run `npm run guard:local-disk-space`. It
  requires at least 1 GiB free and does not delete anything. If it fails,
  inspect exact targets and remove only reproducible caches/build output; never
  prune a worktree, evidence directory, untracked file, or dependency tree
  still used by another worktree merely to satisfy the guard.
- Keep long-lived source/checkpoints in a persistent worktree, not `/private/tmp`.
  Disk headroom does not protect temporary files from independent removal. On
  missing-file incidents, preserve and hash current edits before reconstructing
  the exact Git base; never treat a missing worktree as permission to prune it.

### Agent use

- Use sub-agents only when Drew explicitly authorizes agent/delegation work in the current context.
- Best use: parallel read-only audits, independent verification of specific findings, or code edits with disjoint file ownership.
- Avoid agent code edits on shared/high-conflict files unless the task has a clear owner and write set.
- Tell worker agents they are not alone in the codebase, must not revert others' changes, and must list changed files.
- Do not let sub-agents commit, push, deploy, or mark audit items closed. The parent Codex reviews every diff, checks logic, updates docs, runs the relevant tests, then commits.
- If agents produce noisy or conflicting changes, stop delegation and return to a single-threaded pass until the tree is green again.

### Pass sizing and verification

- Before patching a defect, trace the rule across callers, storage and retries.
  Ask whether one change to the architecture could remove the cause and simplify
  related paths. Compare it with the local fix on safety, user impact, rollout
  risk and long-term maintenance. Keep the simpler option that preserves access
  controls, money guarantees and existing features. Test affected sibling paths.
- Bigger passes are acceptable when the scope is cohesive, but never commit known-broken code.
- Choose verification by risk rather than diff size:
  - Always require a behavior regression that fails on current `main` and passes
    with the fix for money, cases, account deletion/privacy, access control,
    database security, migrations, and SQL functions. When one of these paths
    depends on the database, its acceptance run must use the full migrated
    PostgreSQL 17 schema that matches Production; PostgreSQL 16 remains a
    compatibility run, and isolated unit tests may supplement those proofs.
  - Usually require a behavior test that executes the affected code for forms,
    discovery, notifications, email, and other user-facing logic.
  - Copy, styling, and documentation changes normally need review by eye or a
    screenshot, with no new automated test unless they alter behavior.
- Source-text assertions are guardrails for stable source constraints, such as
  forbidden calls or required wiring. They do not count as behavior evidence.
- For audit fixes, record the failing current-`main` reproduction and the passing
  fixed run. A test that never failed on current `main` does not prove the fix.
- Run focused tests after meaningful code changes in the touched area. Batch expensive full checks (`npm test`, `npm run lint`, `npm run build`) for the end of a cohesive pass when the user asks for speed, but always run them before a production deploy or broad merge.
- If CI or Vercel fails, stop broadening scope and fix the build first. Do not continue piling new fixes on top of a red pipeline.
- For docs-only audit closure, `git diff --check` is usually enough before commit.
- Security fixes need tests where practical. If a security property cannot be tested locally, document the manual verification or runtime dependency.
- Prisma documents `applied_steps_count` as deprecated. A migration applied
  manually and then recorded with `prisma migrate resolve --applied` can have a
  finished, unrolled-back ledger row with `applied_steps_count = 0`. Accept
  that shape only through the byte-pinned allowlist in
  `scripts/reviewed-manually-applied-migrations.mjs`; never relax the general
  incomplete-migration check or rewrite a Production ledger row merely to
  manufacture a step count.

### Security posture

- Follow rows remain private relationship data even though raw follower counts
  are public. Direct application table access is removed and the owner/public
  projections are centralized in `sellerFollowAccess.ts`; do not add a Prisma
  `follow` delegate call or a raw Follow-table query. Existing purpose-bound
  fanout, export, block-cleanup and SellerProfile projection helpers remain
  separate authority families. Preserve the distinction between raw
  public/owner counts and the stricter eligible fanout audience. Follow is live as
  policyless ENABLE plus FORCE (run `41078151160`, exact main `12a4dfc49`), with zero runtime
  table authority.

- Case lifecycle corrections are tracked in `docs/case-lifecycle-correction.md`.
  Completed buyer handoff satisfies the Case-opening prerequisite, not a waiver
  of its closing deadline. Pending-close participants with unavailable
  counterparties must have a staff-review objection path; prior resolution marks
  must not hide it or survive a pending-close escalation. Not live: the app offers
  this path, but `grainline_case_escalate` still rejects `PENDING_CLOSE`. Release
  the correction or hide the button. Preserve exact result
  validation, actor-bound replay, refund locks and unavailable-recipient denial.
  The isolated draft needs compatible release acceptance; do not amend sealed
  migrations or infer that uncommitted objections prevent seven-day auto-close.

- Ordinary listing creation uses a per-draft random attempt field. Keep the
  seller-scoped LISTING_CREATED receipt in SystemAuditLog in the same transaction
  as the listing, children and upload references. A duplicate must roll back
  all inserts, including after a hard delete. Preserve receipts while old
  submissions can be retried. Recovery reads current state through the listing
  owner function and must never replay publication or follower notifications.
  A separate form starts another attempt.

- Manual stock saves use `listingStockMutation.ts`: lock the owned Listing,
  co-commit its exact request receipt in SystemAuditLog, and return saved results
  on retry without repeating the delta. Never replace uncertain requests with
  fresh IDs or remove in-window receipts. Existing in-stock quantity is saved
  separately from listing content; only explicitly identified type conversion
  may initialize/clear stock in that form. Preserve the versioned transport,
  client restart state and retention bounds in
  `docs/listing-stock-consistency-correction.md` when changing either table.

- Use `shippoHttp.ts` for carrier JSON. Keep a deadline through the complete
  response. A timeout or malformed reply cannot release a label claim. Use
  [protected order inspection](docs/order-package-access-review.md#from-the-queue-to-one-purchase)
  for a stopped worker. Never reconcile by order ID alone or expose raw claims
  in the staff dashboard.

- Label-cost reversal requests use the same `labelClawbackProvider.ts` boundary
  in the purchase route, retry worker and ambiguous-label operator. Never change
  metadata or mint a new key to evade Stripe idempotency conflicts. Automatic
  replay requires an immutable purchase clock inside the 23-hour window; unknown
  or late attempts retain manual reconciliation. Do not infer exact label identity
  from historical Order/amount metadata. A failed local success acknowledgement
  must not be written as provider failure. The isolated clock draft and pending
  release proofs are recorded in `docs/order-label-clawback-replay-correction.md`.

- Seller and blocked-checkout refund recording treats `OrderPaymentEvent` as
  append-only. Compute stock-restoration metadata before the event insert and
  include it in that insert; never update the event afterward. Migration
  `20261015020000_repair_immutable_order_refund_recording` is the forward repair
  for audit #648, and its full-chain proof must continue to reproduce the
  predecessor failure before accepting the replacement.
- A signed refund event may set `paymentRefundBlocked` after Stripe completed a
  blocked-checkout refund but before Grainline recorded it. Existing-order
  checkout replay must resume only the exact provider-authorized pending claim;
  it must not classify that state as complete or create another provider
  refund. ADMIN reconciliation may inherit a later checkout-event generation
  only from immutable reconciliation evidence while the exact claim, session,
  idempotency scope, provider authorization, and outstanding refund witness all
  still match. Preserve one immutable refund event and one stock restoration.
  See `docs/blocked-checkout-refund-recovery.md` for #688 and its release gate.

- Terminal Stripe seller-account closure uses the account-specific throwing
  `expireCheckoutSessionsForClosedAccount` adapter, not the best-effort
  vacation/listing sweeps. Both Checkout families write `sellerStripeAccountId`
  metadata from their actual transfer destination. Closure must match seller
  and account, reconcile ambiguous expiry before stock restoration, and keep
  unresolved provider/database failures retryable. Bounded scan completion is
  not a claim that all historical or future sessions are gone; legacy-session
  handling and the scale trigger are recorded under ORD-A24 in
  `docs/order-core-pre-rls-audit.md` and `docs/deferred-launch-backlog.md`.

- Avoid false-confidence language. Say "verified in code", "covered by test", "manual dashboard check required", or "not proven" as appropriate.
- Prefer defense-in-depth changes that reduce blast radius without creating launch risk: ownership checks, idempotency, bounded inputs, retention, privacy-safe logs, webhook replay handling, and explicit tests.
- RLS is a separate architecture project, not a drive-by patch. If pursued, design it table-by-table with Prisma behavior tests and rollback instructions.

### Pre-RLS domain audit gate

- Before a new table or tightly coupled group enters policy, function, grant,
  or migration design, complete a separate product, functionality, authority,
  and scalability audit of that current domain. Database denial proofs do not
  substitute for proving that the protected workflow itself is correct.
- Inventory direct and indirect reads/writes across pages, routes, actions,
  webhooks, cron and repair jobs, staff/support tools, exports, deletion,
  retention, provider effects, notifications, and legacy representations.
  State the intended behavior first, then derive an operation-by-principal
  authority matrix rather than treating current code as the specification.
- Review state machines, invariants, concurrency, idempotency, ambiguous
  provider outcomes, recovery, privacy, observability, pagination, expected
  scale, and maintainability. Exercise representative happy and failure paths
  before activation so existing defects are not mislabeled as RLS regressions.
- Classify every finding as `BLOCKS_RLS_DESIGN`, `FIX_BEFORE_ACTIVATION`, or
  `DEFERRED_PRODUCT_WORK`. Only `DEFERRED_PRODUCT_WORK` may remain open when
  starting an activation, and only when its future authority requirements and
  closure criteria are durable.
- Save a group-specific audit, update the coverage matrix and `STRATEGY.md`,
  and record an explicit go/no-go decision before implementation proceeds. If
  implementation started first, stop at the next non-production boundary and
  backfill this audit before continuing.

## Design System

Visual standards for all UI work on this codebase. Do not deviate without explicit instruction.

### Colors

- **Page background**: `bg-[#F7F5F0]` (warm cream `#F7F5F0`) — creates contrast against `#ffffff` card surfaces
- **Section-card surface**: `bg-white` (`#ffffff`) — use for `.card-section` content/info panels, never `bg-stone-50` or a grey tint
- **Warm contained-card surface**: `#EFEAE0` via `.card-listing` — used by editorial, maker, and other contained cards that need separation from the page. This is not the current product-listing treatment.
- **Borders**: `border-stone-200/60` on cards; `border-neutral-200` on inputs and buttons. A base rule in `globals.css` defaults every border color to neutral-200 (Tailwind v4 would otherwise draw a bare `border` in the dark text color); any border-color utility still wins.
- **Text primary**: `text-neutral-900`; secondary: `text-neutral-500`; muted: `text-neutral-400`
- **Accent**: amber — `bg-amber-50`, `border-amber-200`, `text-amber-700` for highlights/badges
- **Espresso detail** (`#2C1F1A`, hover `#3A2A24`, cream text `#FBF8F3`): the dark fill for primary and dark buttons, active pills/chips, selected options, the cart count, toasts and checkbox/radio accent (`accent-[#2C1F1A]`). Do not reintroduce `bg-neutral-900`/`accent-neutral-900` fills; near-black stays for text only.
- **Focus (Drew, 2026-12-08)**: no espresso frames around programmatically focused cards, galleries or section destinations. Preserve visible neutral-stone keyboard cues on interactive controls. Text fields use a quiet stone border without an added halo; dark controls may use a contrasting keyboard cue. Keep system-color outlines in forced-colors mode.

### Card Classes (defined in `src/app/globals.css`)

- **`.card-listing`** — contained editorial/maker cards: `background: #EFEAE0`, `border: 1px solid rgba(231,229,228,0.6)`, warm box-shadow, `border-radius: 0.5rem` (8px), `overflow: hidden`, and a subtle hover shadow. Do not use it to wrap the shared floating product `ListingCard`. All three card classes (`.card-listing`, `.card-section`, `.card-warm`) live in `@layer components`, so Tailwind utilities on the same element (bg, border, rounded, overflow, shadow, ring) override them. A plain class still can't take a variant (`md:card-section` does nothing).
- **`.card-section`** — content/info blocks: same border + shadow, no hover effect, no overflow:hidden
- **Shared product `ListingCard`** — intentionally borderless with metadata floating directly on the cream page. Its photo is `aspect-[4/5]`, `rounded-2xl`, and `object-cover`. This current marketplace-card design supersedes the older white/4:3 `.card-listing` product-card notes below.

### Rounding

- **Contained cards**: `rounded-lg` (8px) via `.card-listing` / `.card-section`
- **Product listing photos**: `rounded-2xl` (16px) in the shared floating `ListingCard`; this is a deliberate exception, not a general card radius
- **Buttons (2026-10-30, motion prototype)**: shopper-facing actions use the shared pill utilities in `globals.css`: `btn` + `btn-primary` (espresso, deepens with a soft shadow on hover) or `btn-secondary` (white, neutral stone edge), plus `btn-sm` for the compact size and `w-full` for full width. Converted so far: listing purchase panel and maker card, shop page, homepage map section, browse, cart and checkout, commission, account, makers, messages, review composer, newsletter, support form, Follow. Seller dashboard and admin forms still use the older `rounded-md` buttons; convert them with the same utilities rather than new ad hoc classes.
- **Inputs**: `rounded-xl` on public discovery surfaces, `rounded-md` (6px) elsewhere until converted. The `button { border-radius: 0.375rem }` base rule still applies to buttons without a radius class.
- **Pills & tags**: `rounded-full` — tags, chips, and the `btn` buttons above; never on cards

### Typography

- **Typefaces (2026-10-30, from the motion prototype)**: Geist for all text and Newsreader for display headings, both self-hosted through `next/font/google` in `src/app/layout.tsx` (CSS variables `--font-geist`, `--font-newsreader`; `@theme inline` maps `--font-sans` to Geist). No runtime request goes to Google, so the CSP needs no font hosts.
- **`.font-display`** — `font-family: var(--font-newsreader), "Iowan Old Style", Georgia, serif; letter-spacing: -0.015em`; a display heading marked `font-semibold`/`font-bold` renders at weight 500 — applies ONLY to `<h1>` page titles and `<h2>` section headings. Never on card text, prices, nav links, buttons, or metadata. Registered with `@utility`, so variants such as `prose-h2:font-display` work.
- **Section headings with `.font-display`**: Browse h1, Commission Room h1, My Account h1/h2s, Your Feed h1, Workshop h1, Messages h1, Listing detail "About this piece" / "Details" / "You might also like" h2s, Dashboard h2s

### Card Image Standards

- **Product grid cards** (`ListingCard`): `aspect-[4/5] object-cover` with floating text — no fixed heights
- **List card thumbnail** (browse list view): full-height left column (`relative w-40 sm:w-48` parent, `absolute inset-0 h-full w-full object-cover` image) — expands to match the text content height
- **Blog/feed editorial cards**: `aspect-[4/3] object-cover`; a featured editorial hero may intentionally use a wider ratio

### Purchase Panel (listing detail)

- Price: `text-3xl font-semibold`
- Buy Now: `btn btn-primary w-full min-h-[50px]` (pill)
- Add to Cart: `btn btn-secondary w-full min-h-[50px]` (pill); confirms with a drawn check and flies the photo to the header bag
- Seller card: 56px avatar, display name + GuildBadge, tagline, star rating + count, city/state with MapPin icon, "Visit Shop" + Follow + Message in a row

### Icons

- SVG icon components from `src/components/icons/` for all structural/navigational UI
- Category tiles: SVG icons at `size=28`, `bg-[#EFEAE0]` tile, `text-[#2C1F1A]` icon
- Section headings: clean `.font-display` serif text only — no inline icons (icons were removed from "Fresh from the Workshop" and "Buyer Favorites" headings for cleaner appearance)
- No emoji in headings or navigation

## Tech Stack

- **Framework**: Next.js 16.4.6 (App Router), React 19.2.5, TypeScript
- **Styling**: Tailwind CSS 4
- **Database**: PostgreSQL via Prisma ORM
- **Auth**: Clerk (`@clerk/nextjs`)
- **Payments**: Stripe + Stripe Connect (seller payouts)
- **File Upload**: Cloudflare R2 presigned uploads with server-side image processing
- **Maps**: MapLibre / OpenFreeMap
- **Email**: Resend
- **Shipping**: Shippo API (live rate quotes and label generation)
- **Error Tracking**: Sentry (error tracking + performance monitoring)

## Project Structure

```
src/
  app/               # Next.js App Router pages and API routes
    api/             # API endpoints (cart, orders, reviews, stripe, shipping, etc.)
    dashboard/       # Authenticated seller/buyer dashboard
    browse/          # Browse listings
    listing/[id]/    # Listing detail page
    cart/            # Shopping cart
    checkout/        # Checkout flow
    messages/        # Buyer/seller messaging
    map/             # All-sellers map view
    seller/[id]/     # Public seller profile
    sellers/         # Sellers directory
    account/         # Buyer account page (orders, saved items, settings)
    account/orders/  # Paginated full order history
  components/        # Reusable React components
  lib/               # Utility modules (db, stripe, shippo, email, etc.)
prisma/
  schema.prisma      # Database schema
  migrations/        # Migration history
```

## Key Data Models

- **User** — authenticated account (linked to Clerk user ID); `role`: `USER | EMPLOYEE | ADMIN` (used for admin panel access control); `banned Boolean @default(false)`, `bannedAt DateTime?`, `banReason String?`, `bannedBy String?` — ban fields set by admin
- **SellerProfile** — seller info, location (lat/lng for map), Stripe Connect account, shipping config; `displayNameNormalized String @db.VarChar(100)` stores the canonical `normalizeDisplayNameForLookup(displayName)` key for confusable-resistant seller name lookup; `onboardingStep Int @default(0)`, `onboardingComplete Boolean @default(false)` track wizard progress
- **Listing** — product for sale; status: `DRAFT | ACTIVE | SOLD | SOLD_OUT | HIDDEN | PENDING_REVIEW`; `listingType`: `MADE_TO_ORDER | IN_STOCK`; includes `processingTimeMinDays`, `processingTimeMaxDays` (MADE_TO_ORDER only), `stockQuantity Int?` and `shipsWithinDays Int?` (IN_STOCK only); `isReadyToShip` fully removed. Also has `category Category?`, `viewCount Int @default(0)`, `clickCount Int @default(0)`, and `archivedAt DateTime?` as the explicit permanent-retention marker. Stock is reserved when the Checkout Session is created, through `createSnapshotCartCheckoutStockReservation()` or `createSnapshotSingleCheckoutStockReservation()`. The webhook completes the reservation and never decrements stock. Failed or expired sessions restore through the reservation operations. Stock is also restored on eligible full refunds or explicitly requested pre-handoff partial refund stock restoration. Custom order fields: `isPrivate Boolean @default(false)`, `reservedForUserId String?` (back-relation `reservedForUser User? @relation("ReservedListings")`), `customOrderConversationId String?` (FK to `Conversation`, `onDelete: SetNull`).
- **Order** — purchase transaction with Stripe refs, shipping/tax amounts, fulfillment tracking, quoted address snapshot (`quotedTo*` fields), mismatch detection flag (`reviewNeeded`), Shippo label fields, `estimatedDeliveryDate`, and `processingDeadline` (see below)
- **OrderItem** — line items in an order; `listingSnapshot Json?` — snapshot of listing data captured at checkout (title, description, priceCents, imageUrls, category, tags, sellerName, capturedAt)
- **AdminAuditLog** — `id`, `adminId` → `User @relation("AdminActions")`, `action`, `targetType`, `targetId`, `reason?`, `metadata Json @default("{}")`, `undone Boolean @default(false)`, `undoneAt?`, `undoneBy?`, `undoneReason?`, `createdAt`; `@@index([adminId])`, `@@index([targetType, targetId])`, `@@index([createdAt])`, `@@index([undone])`; back-relation `adminActions AdminAuditLog[] @relation("AdminActions")` on `User`. Migration: `20260401011017_ban_audit_ai_review_snapshot`
- **SystemAuditLog** — non-human or staff/system action trail for cron/webhook/system mutations that do not belong in undoable `AdminAuditLog`: `actorType`, `actorId?`, `action`, `targetType`, `targetId`, `reason?`, bounded `metadata Json @default("{}")`, `createdAt`; indexes on actor/action/target/time. Migration: `20260529173000_add_system_audit_log`
- **Cart / CartItem** — per-user shopping cart
- **Conversation / Message** — buyer-seller messaging, optionally tied to a listing. Conversation participant pairs are stored in canonical sorted order for Prisma `userAId_userBId` upserts, and `20260524023000_conversation_unordered_pair_index` also enforces unordered pair uniqueness with a raw `LEAST/GREATEST` index; do not drop that raw-managed index in future Prisma migrations. `Message` has `kind String?` for structured message types (`custom_order_request`, `custom_order_link`, `file`)
- **Review / ReviewPhoto / ReviewVote** — reviews with photos, seller replies, helpfulness voting
- **Favorite** — saved/bookmarked listings
- **SavedSearch** — per-user saved browse filters (query, category, minPrice, maxPrice, tags array); shown in dashboard; created via `POST /api/search/saved`
- **MakerVerification** — `id`, `sellerProfileId` (unique), `craftDescription`, `yearsExperience`, `portfolioUrl?`, `status VerificationStatus @default(PENDING)`, `reviewedById?`, `reviewNotes?`, `appliedAt`, `reviewedAt?`; back-relations on `SellerProfile` (optional 1:1) and `User` (`verificationReviews @relation("VerificationReviews")`). `VerificationStatus` enum: `PENDING | APPROVED | REJECTED`. Migration: `20260327212938_add_maker_verification`
- **BlogPost / BlogComment / NewsletterSubscriber** — see Blog System section below. Blog dashboard post removal archives posts instead of hard-deleting them; comment/post/author retention FKs restrict direct hard-deletes, and comment parent deletion uses `onDelete: SetNull` so replies are not cascaded away. Migrations: `20260327215946_add_blog_system`, `20260523235500_retention_fk_and_schema_drift`
- **Notification** — `id`, `userId` → `User`, `type NotificationType`, `title`, `body`, `link String?`, `read Boolean @default(false)`, `createdAt`; `@@index([userId, read])`; back-relation `notifications Notification[]` on `User`. Migration: `20260328013218_add_notifications`. `createNotification(input, client?)` helper in `src/lib/notifications.ts` takes one object.
- **SiteConfig** — singleton (id=1) storing `fallbackShippingCents` used when Shippo returns no rates; migration `20260521161000_seed_site_config_and_fallback_cap` ensures row id=1 exists, and `safeFallbackShippingCents()` clamps values to the configured $5-$50 range before buyer-facing use
- **Case** — buyer dispute tied 1:1 to an Order; tracks `reason`, `status`, `resolution`, Stripe refund ID, `sellerRespondBy` deadline, `discussionStartedAt`, `escalateUnlocksAt`, `buyerMarkedResolved`, `sellerMarkedResolved`
- **CaseMessage** — threaded messages on a Case (buyer, seller, or staff)

Fulfillment enums: `FulfillmentMethod` (PICKUP | SHIPPING), `FulfillmentStatus` (PENDING | READY_FOR_PICKUP | PICKED_UP | SHIPPED | DELIVERED)

`Category` enum: `FURNITURE | KITCHEN | DECOR | TOOLS | TOYS | JEWELRY | ART | OUTDOOR | STORAGE | OTHER` — display labels in `src/lib/categories.ts` (`CATEGORY_LABELS`, `CATEGORY_VALUES`). `CATEGORY_LABELS` has a TypeScript `satisfies Record<Category, string>` guard so Prisma enum additions break typecheck until labels are added, while `CATEGORY_VALUES` intentionally remains string-friendly for raw URL/form validation. **Always use `CATEGORY_VALUES.includes(raw)` to validate — never `Object.values(Category)` which crashes in RSC if Prisma enum is undefined at runtime.** Current display labels: TOOLS → "Home & Office", STORAGE → "Gifts" (updated 2026-04-01).

`ListingStatus` enum: `DRAFT | ACTIVE | SOLD | SOLD_OUT | HIDDEN | PENDING_REVIEW | REJECTED`

`ListingType` enum: `MADE_TO_ORDER | IN_STOCK`

`LabelStatus` enum: `PURCHASED | EXPIRED | VOIDED`

`CaseReason` enum: `NOT_RECEIVED | NOT_AS_DESCRIBED | DAMAGED | WRONG_ITEM | OTHER`

`CaseStatus` enum: `OPEN | IN_DISCUSSION | PENDING_CLOSE | UNDER_REVIEW | RESOLVED | CLOSED`

`CaseResolution` enum: `REFUND_FULL | REFUND_PARTIAL | DISMISSED`

`NotificationType` enum (29 values): `NEW_MESSAGE | NEW_ORDER | ORDER_SHIPPED | ORDER_DELIVERED | CASE_OPENED | CASE_MESSAGE | CASE_RESOLVED | REFUND_ISSUED | CUSTOM_ORDER_REQUEST | CUSTOM_ORDER_LINK | VERIFICATION_APPROVED | VERIFICATION_REJECTED | BACK_IN_STOCK | NEW_REVIEW | LOW_STOCK | NEW_FAVORITE | NEW_BLOG_COMMENT | BLOG_COMMENT_REPLY | NEW_FOLLOWER | FOLLOWED_MAKER_NEW_LISTING | FOLLOWED_MAKER_NEW_BLOG | SELLER_BROADCAST | COMMISSION_INTEREST | LISTING_APPROVED | LISTING_REJECTED | ACCOUNT_WARNING | LISTING_FLAGGED_BY_USER | PAYMENT_DISPUTE | PAYOUT_FAILED`

### Order — delivery estimate fields

`estimatedDeliveryDate` and `processingDeadline` are calculated in `grainline_stripe_checkout_order_create` when an order is created:

- `processingDeadline` = payment time (`p_paid_at`) + `maxProcessingDays` days (max of all items' `processingTimeMaxDays`, default 3)
- `estimatedDeliveryDate` = `processingDeadline` + bounded `estDays` (from `shipping_rate_data.metadata.estDays` stored at checkout, default 7 when missing or out-of-range) + 3 grace days

`estDays` is stored in `shipping_rate_data.metadata` by both checkout routes alongside `objectId`. Checkout request validation only accepts positive shipping transit days up to `SHIPPING_ESTIMATED_DAYS_MAX` (60), and the Stripe webhook re-bounds the metadata before computing `estimatedDeliveryDate`; do not use unbounded Stripe metadata for delivery-date math.

### Order — Shippo label fields

These fields are written to `Order` after checkout completes (via the Stripe webhook):

| Field | Source |
|---|---|
| `shippoShipmentId` | Returned by `shippoRatesMultiPiece`, stored in Stripe session metadata, read in webhook |
| `shippoRateObjectId` | Rate's `objectId` stored in `shipping_rate_data.metadata` on Stripe, read from expanded `shipping_cost.shipping_rate.metadata.objectId` in webhook |
| `shippoTransactionId` | Set when a label is purchased via `POST /api/orders/[id]/label` |
| `labelUrl` | Shippo label PDF URL, written on label purchase |
| `labelCarrier` | Carrier for purchased label |
| `labelTrackingNumber` | Tracking number for purchased label |
| `labelPurchasedAt` | Timestamp of label purchase |
| `labelCostCents` | Cost of purchased label in cents |
| `labelStatus` | `LabelStatus` enum value |

## Label Purchase Flow

`POST /api/orders/[id]/label` (`src/app/api/orders/[id]/label/route.ts`) handles the full label purchase lifecycle:

1. **Auth** — verifies the requesting user is a seller who owns the order (same pattern as the fulfillment route).
2. **Guard rails** — `grainline_order_seller_label_preflight` and `grainline_order_seller_label_claim` enforce these in SQL, and the route returns 409 from `conflictResponse`: a purchased label, fulfillment past `PENDING`, an active label claim, active cases, blocking refund rows, the latest open Stripe dispute, and the Stripe-deauthorization review hold. This route does not release stale refund locks.
3. **Rate resolution** — Only an explicit `rateObjectId` from an unexpired quote for the order may start a claim. The database supplies the price and currency. A request without a selection always requests rates, even on a recent order with a stored ID. The legacy SQL path for a null selection can pair a rejected label ID with the buyer’s quote amount. Never call it from the app.
4. **Re-quote path** — calls `shippoRatesMultiPiece` using the order's saved buyer name, `shipTo*` address, and item dimensions, drops missing-id, malformed, negative, unsafe, extreme, or non-order-currency Shippo rates before persistence, keeps the four cheapest distinct carrier and service combinations with faster estimates breaking price ties, persists the new `shippoShipmentId`, and returns `{ requiresRateSelection: true, rates }` with HTTP 202.
5. **Label purchase** — calls `POST /transactions/` on Shippo with `{ rate, label_file_type: "PDF", async: false }`. On explicit non-success Shippo transaction responses, releases the pending label claim. On thrown, transport or ambiguous Shippo errors, the claim moves to `labelClaimStatus = PROVIDER_AMBIGUOUS`, the order is marked for review, and retry is blocked until staff reconcile it. `labelStatus` becomes `PURCHASED` only on a recorded success. On success, writes all label fields to the Order and sets `fulfillmentStatus = SHIPPED`.
6. **Stripe clawback** — validates Shippo transaction label cost with the shared provider-money guard and order-currency match before attempting `stripe.transfers.createReversal(order.stripeTransferId, { amount: labelCostCents })`. Missing, malformed, extreme, or wrong-currency costs must mark the order for manual review instead of attempting an arbitrary transfer reversal. Valid reversal failures stay best-effort and move through the durable label-clawback retry/manual-review state. Once Stripe accepts a label-cost transfer reversal, any local DB recovery path must preserve the accepted reversal as `REVERSED` and must not schedule another reversal. Admin "mark reviewed" must not clear active `RETRY_PENDING` or `RETRYING` label-cost reconciliation holds.

Manual fulfillment must reject both `labelStatus = PURCHASED` and `labelClaimStatus IN (PROVIDER_PENDING, PROVIDER_AMBIGUOUS, PROVIDER_RECORDED)`. **`grainline_order_seller_fulfillment_transition` currently checks only `labelStatus`, so a manual tracking submit can still race an in-flight label. See #21 and the [isolated two-session test and draft](docs/analytics-review-20261212.md#december-13-manual-tracking-and-label-claims).** The app understands `label_claim_active` as an HTTP 409. The database change remains outside migration history. Both label purchase and non-note fulfillment mutations must block active cases, blocking refund ledger rows, latest-open Stripe dispute ledger state, and the Stripe-deauthorization review hold from `orderReviewHolds.ts` before sellers can buy labels, mark shipped, or advance pickup status.

### LabelSection UI (`src/components/LabelSection.tsx`)

Client component rendered in the seller order detail page (`src/app/dashboard/sales/[orderId]/page.tsx`) for non-pickup shipping orders. Three render states:

- **Purchased** — green "Download Label" button opening `/api/orders/[id]/label` in a new tab, which re-verifies the label with Shippo and redirects to it, plus carrier, tracking number, and purchase timestamp.
- **Rate picker** (shown after a 202 re-quote response) — radio list of up to 4 rates showing carrier, service, estimated days, and cost. Compare the checkout title and buyer charge with current service prices. Confirming a selection re-calls the label route with `{ rateObjectId }`. A failure clears the selection and displays the error.
- **Default** (no label yet, order not yet shipped) — "Get label rates" button. The buyer’s shipping charge is separate from the maker’s label cost.

The existing "Mark as Shipped" manual tracking form remains below, under the heading "Already shipped? Enter tracking manually".

## Case / Dispute System

Five API routes handle the full case lifecycle:

| Route | Who | What |
|---|---|---|
| `POST /api/cases` | Buyer | Opens a case. Validates buyer owns order, delivery date is in the past, no existing case. Sets `sellerRespondBy` to 48h from now. Creates Case + initial CaseMessage. Duplicate-submit `P2002` races return `409` instead of a generic 500. |
| `POST /api/cases/[id]/messages` | Buyer, seller, or staff | Adds a message to the thread. Blocks on RESOLVED/CLOSED cases. When seller posts first reply on OPEN case: sets `IN_DISCUSSION`, `discussionStartedAt`, `escalateUnlocksAt = now + 48h`. |
| `POST /api/cases/[id]/escalate` | Buyer, seller or PIN-verified staff | Escalates one Case to `UNDER_REVIEW` through `grainline_case_escalate`. Participants wait for `escalateUnlocksAt` unless the counterparty is unavailable. Scheduled escalation belongs to `/api/cron/case-auto-close`. |
| `POST /api/cases/[id]/mark-resolved` | Buyer or seller | Marks their side resolved. First call → `PENDING_CLOSE`; both calls → `RESOLVED` with `DISMISSED`. The route notifies the counterparty on both the pending-close and final-resolved transitions. |
| `POST /api/cases/[id]/resolve` | EMPLOYEE or ADMIN | Accepts `resolution`, optional `refundAmountCents`, and bounded `restoreStock` for partial refunds only. Issues Stripe refund with `reason: "requested_by_customer"` for ordinary case resolutions; do not use Stripe's `fraudulent` refund reason unless a future explicit fraud-only resolution exists. Stamps `stripeRefundId`, sets case RESOLVED, flags order `reviewNeeded`. |

### Seller self-service refund

`POST /api/orders/[id]/refund` lets sellers issue refunds directly:
- Auth: verifies requesting user is a seller who owns items in the order
- The compatibility schema still parses `{ type: "FULL" | "PARTIAL", amountCents?: number }`, but seller self-service rejects `PARTIAL` before side effects. Seller partial adjustment remains disabled until OrderItem residual fulfillment/accounting exists; staff Case partial refund is separate.
- Uses the manual `transfer_data.amount` refund model: a connected-seller full refund is one full-charge Stripe refund with `reverse_transfer: true`. Do not set `refund_application_fee` because checkout intentionally does not create an `application_fee_amount`.
- Restores eligible IN_STOCK quantities automatically on full refund before buyer handoff.
- Atomically resolves any open case as REFUND_FULL.

**Refund accounting** (audited 2026-05-06; helper semantics hardened 2026-05-24, 2026-06-04, 2026-06-07, 2026-06-21, 2026-06-27, 2026-06-29, and prepared authority hardened 2026-08-23): seller refunds (`/api/orders/[id]/refund`), staff case refunds (`/api/cases/[id]/resolve`), and blocked-checkout auto-refunds call `createMarketplaceRefund()`. Full connected-seller refunds must be a single full-charge refund with `reverse_transfer: true`; splitting tax into a second refund under-reverses the seller transfer because Stripe reverses transfers proportionally on partial refunds. Seller self-service partial refund is disabled; staff Case partial refund remains the only launch path. Local routes intentionally allow at most one blocking refund per order across seller self-service, staff case resolution, blocked-checkout auto-refunds, and external Stripe refund ledger rows. First-party seller/staff refund `canReverseTransfer` must derive from the actual `Order.stripeTransferId`, not the seller's current connected-account presence, because historical orders can lack a transfer even when the seller has a current account. Do not add multi-partial-refund support without a residual OrderItem/accounting model and renewed Stripe test-mode reconciliation. Refund idempotency bases must be built through `refundIdempotencyKeyBase()` so they include scope, target id, resolution, and positive amount before Stripe suffixes are appended. `Order.itemsSubtotalCents` is the product/listing subtotal only; gift wrapping is stored separately in `giftWrappingPriceCents`. Stripe Checkout `amount_subtotal` includes separate gift-wrap line items, so webhook order creation must derive product subtotal from listing line items or server-written product-subtotal metadata before refund totals add gift wrapping. Disconnected sellers use a platform-funded refund plus manual reconciliation note via `requiresManualTransferReconciliation`; do not use `usedPlatformOnly` alone for seller reconciliation because tax-only refunds are platform-funded without a seller transfer to reconcile. Refund creation responses with immediate `failed`/`canceled` statuses must not be treated as issued refunds; `pending`/`requires_action` statuses keep the refund id but add manual follow-up text to the order review note. Stripe refund/dispute webhook order/case/review side effects must run only when the `OrderPaymentEvent` ledger row is newly inserted; duplicate webhook retries after a ledger commit may still return success but must not reapply order state, case promotion, or review-note updates. Stripe dispute ledger rows must persist the signed `event.created` as `metadata.stripeEventCreated`, and latest-dispute guards must order by that Stripe event timestamp with local `createdAt` as a fallback so replayed/out-of-order webhooks cannot reopen a closed dispute. `prevented` is treated as a terminal Stripe dispute status alongside `won`, `lost`, and `warning_closed`. First-party refund paths must co-write the Order outcome plus bounded `OrderPaymentEvent` and `SystemAuditLog` evidence atomically. The prepared seller and blocked-checkout paths use their exact fixed record/finalize functions; staff Case keeps its separate fixed family. A completed provider refund must not be rolled back merely because its best-effort seller reconciliation flag has lost the expected `SellerProfile` or private companion; the compatibility writer skips only that flag and writes a bounded `SELLER_RECONCILIATION_FLAG_SKIPPED` system audit warning, while invalid inputs and lost updates on an existing pair still fail closed. Reverse-transfer refund calls must request `expand: ["transfer_reversal"]` and persist `refundAccounting` metadata with buyer refund amount, modeled charge amount, original transfer amount, transfer-reversal id/amount when Stripe returns it, and the platform-funded remainder when it can be derived. The admin order detail page must keep rendering `metadata.refundAccounting.transferReversalId`, `transferReversalAmountCents`, `platformFundedRefundCents`, and `originalTransferAmountCents` from payment events so staff can reconcile seller recovery without dropping into raw JSON/SQL. If Stripe returns a refund identity but database work fails, retry the identical generation-fenced fixed finalizer; do not add a broader orphan writer. Missing refund identity remains an ambiguous provider outcome that must keep the claim blocked for evidence-based reconciliation. Stripe `charge.refunded` webhooks may still add separate provider-event ledger evidence later.

**Staff Case refund recovery invariants (2026-10-18 Production live):** a Case refund claim remains active while its order marker is either `pending` or `ambiguous_refund_pending_reconciliation`; signed refund ingestion must preserve that claim and may use the claim's own signed event as replay evidence. Recovery of a historical overwritten marker is allowed only when the exact Case claim, signed refund event, order amount/currency, and nonterminal claim status agree, and every repair must leave a bounded admin audit row. A terminal dispute must never release a lock owned by a Case claim. Finalization must validate the immutable purchased `OrderItem` plan; if a referenced listing still exists but has changed away from `IN_STOCK`, skip and audit only that stock restoration entry rather than strand an already-paid refund, while malformed or missing plan targets still fail closed. Same-second dispute equivalence compares signed provider state and amounts without generally treating Stripe event type as provider state; until #662 lands, a same-second `charge.dispute.created` that follows another event type and still has no Case remains a staff-visible conflict so the missing Case/alert cannot become silent. The application accepts a missing `skippedStockRestoreCount` as zero for migration-first rollout compatibility. Production run `39113321452` applied `20261016010000_correct_case_refund_recovery_core` and `20261016011000_correct_case_refund_followup_deadends`; the postflight found zero repairable or unrepairable stuck claims and no release issue.

**Order refund generation-claim preparation (2026-08-23; applied by run `32793394895`):** migration `20260824010000_prepare_order_refund_claim_generation` adds database-derived, monotonically generation-fenced claims for seller full refunds and blocked-checkout automatic refunds. Claim target, amount, currency, transfer posture, source event/actor and idempotency scope must come from locked database rows; application callers may not choose them. An authorized claim is never released by elapsed time alone, and signed refund/dispute handlers must not clear or steal it. This preparation alone left predecessor `Order` CRUD in place; `Order` has since gone policyless FORCE (see `docs/rls-coverage-matrix.md`). Exact rationale and residual gates live in `docs/order-payment-event-refund-claim-generation.md`.

**Order refund record/finalize preparation (2026-08-23; applied by run `32793394895`):** migration `20260824020000_prepare_order_refund_record_authority` adds three runtime-callable, owner-held fixed functions: restart-safe blocked-checkout claim handoff plus seller and blocked-checkout record/finalize. The blocked-checkout mutation body is a fourth owner-private core with no runtime/PUBLIC execute; runtime reaches it only through the active signed-lease wrapper or the later exact immutable-reconciliation wrapper. Successful provider evidence must bind the exact active claim; Order, payment event, Case application, stock restoration, reconciliation flag and system audit are one database statement, and exact replay cannot duplicate effects. A later webhook lease may inherit only the identical event/session/Order/amount/idempotency claim. Provider refund fields still originate in the authenticated Stripe response and require later signed-event/reconciliation proof; ambiguous missing-ID outcomes remain blocked and never use the success finalizer. This preparation itself left RLS and table grants unchanged. See `docs/order-payment-event-refund-record-authority.md`.

**Gift wrap fee**: excluded from platform fee base — gift wrap is a seller-provided service added as separate Stripe line item. Platform fee applies only to product items.
- Stamps `order.sellerRefundId`, `order.sellerRefundAmountCents`, `reviewNeeded = true`

`SellerRefundPanel` client component (`src/components/SellerRefundPanel.tsx`) is rendered in the seller order detail page above fulfillment actions. Shows already-issued refund notice if `sellerRefundId` is set; otherwise offers Full Refund only, and tells the seller that partial refunds go to staff.

### CaseStatus flow

`OPEN` → (seller replies) → `IN_DISCUSSION` → (one party marks resolved) → `PENDING_CLOSE` → (other party confirms) → `RESOLVED`

Either party may escalate to `UNDER_REVIEW` once `escalateUnlocksAt` (48h after discussion starts) has passed. PIN-verified staff may escalate at any time. `case-auto-close` escalates OPEN cases after the seller-response grace period and IN_DISCUSSION cases that have stalled for 30+ days; do not leave discussion cases without a terminal/escalation path.

Listing type and availability is surfaced on listing pages: green "In Stock (N available)" badge for IN_STOCK with quantity > 0, red "Out of Stock" badge (buy buttons disabled) for IN_STOCK with quantity = 0 or status SOLD_OUT, "Made to order — ships in X–Y days" (or plain "Made to order") for MADE_TO_ORDER. Sellers set it via `ListingTypeFields` client component (`src/components/ListingTypeFields.tsx`) in the create/edit listing forms. `ProcessingTimeFields.tsx` has been replaced.

## Case / Dispute UI (complete)

All case UI is implemented end-to-end:

- **Buyer** — `src/app/dashboard/orders/[id]/page.tsx`: "Open a Case" button (via `OpenCaseForm`) when eligible; case thread + `CaseReplyBox` for OPEN/IN_DISCUSSION/PENDING_CLOSE; `CaseMarkResolvedButton` for IN_DISCUSSION/PENDING_CLOSE; `CaseEscalateButton` when `escalateUnlocksAt` has passed; "Waiting for seller" message when buyer has marked resolved
- **Seller** — `src/app/dashboard/sales/[orderId]/page.tsx`: status banner (amber=OPEN, blue=IN_DISCUSSION, teal=PENDING_CLOSE, purple=UNDER_REVIEW); full message thread; `CaseReplyBox` for OPEN/IN_DISCUSSION/PENDING_CLOSE; `CaseMarkResolvedButton` + `CaseEscalateButton`; "Waiting for buyer" message; `SellerRefundPanel` above fulfillment actions
- **Admin** — `src/app/admin/cases/page.tsx`: paginated queue sorted active-first, status filter tabs (including IN_DISCUSSION and PENDING_CLOSE), count badge in sidebar (`layout.tsx` counts OPEN+IN_DISCUSSION+PENDING_CLOSE+UNDER_REVIEW); `src/app/admin/cases/[id]/page.tsx`: full detail with `CaseResolutionPanel` (full refund, partial refund with optional pre-handoff inventory restoration, dismiss) and staff reply box

Client components: `OpenCaseForm`, `CaseReplyBox`, `CaseResolutionPanel`, `CaseEscalateButton`, `CaseMarkResolvedButton`, `SellerRefundPanel`

## Search & Browse

The browse page (`src/app/browse/page.tsx`) is a full-featured search experience:

- **Filters**: category select, listing type (IN_STOCK / MADE_TO_ORDER), ships-within days, min/max price, sort (relevance / newest / price / popular), tags (via URL `tag=` params), location radius (Haversine raw SQL on SellerProfile lat/lng), min rating
- **Relevance sort**: orders by `qualityScore`; with a search query, fetches up to 200 candidates and blends 60% text score with 40% `qualityScore` in JS, then paginates
- **Standard sorts**: Prisma pagination; every public `skip`/`take` sort includes a unique deterministic tie-breaker. Browse/seller-shop price and popular sorts end with `createdAt desc, id desc`; newest sorts end with `id desc`; blog alpha sorts end with `publishedAt desc, id desc`.
- **No-results**: shows featured listings (most favorited), popular tag suggestions, browse-all link
- **Layout**: two-column flex — `FilterSidebar` (aside, mobile drawer) + main grid; grid/list toggle via `view` URL param
- **ClickTracker** (`src/components/ClickTracker.tsx`) — "use client" `<li>` wrapper that fires `POST /api/listings/[id]/click` on click (fire-and-forget). Used on: browse grid/list cards, homepage Fresh from the Workshop cards, homepage Buyer Favorites cards, homepage From Your Makers listing cards, `SimilarItems`, seller profile Featured Work cards, seller profile All Listings cards, seller shop grid cards, account saved items scroll row, account/saved listings grid
- **SaveSearchButton** (`src/components/SaveSearchButton.tsx`) — "use client", reads `useSearchParams`, POSTs to `/api/search/saved`; redirects to sign-in if not logged in
- **FilterSidebar** (`src/components/FilterSidebar.tsx`) — "use client" floating column (no card box) with uppercase group labels. Every change applies at once (category list, Availability `SegmentedControl`, ships-within/rating/distance/tag chips; price on Enter or blur) and glides the page back to the top (`scroll={false}` plus `window.scrollTo`). The column is not sticky and scrolls with the page. Desktop sort lives in `SortMenu` beside the view toggle; phones keep `MobileFilterBar`'s sheet with an Apply button.

### Search suggestions / autocomplete

`GET /api/search/suggestions?q=` returns up to 8 deduplicated suggestions from 4 parallel queries:
1. Listing title substring matches (ILIKE) — filtered `seller: { chargesEnabled: true }`
2. Tag partial matches from cached `getPopularListingTags(200)` results, avoiding per-request `Listing x unnest(tags)` scans.
3. Seller displayName matches — filtered to sellers who are not banned/deleted, not on vacation, and `chargesEnabled = true`; use both `displayName` and `displayNameNormalized` so historical or visually confusable names remain searchable by the canonical text.
4. Fuzzy title matches via pg_trgm — listings use `LISTING_FUZZY_SUGGESTION_MIN_SIMILARITY = 0.35`; blog posts use `BLOG_FUZZY_SUGGESTION_MIN_SIMILARITY = 0.25`; raw SQL must set the threshold transaction-locally with `set_config(..., true)`, include the indexable `%` predicate, then keep the explicit `similarity(...) > threshold` filter/order.

Plus category label matches from `CATEGORY_VALUES`.

Global search blog suggestions must filter both blocked author user ids and blocked seller profile ids via `getBlockedIdsFor(meDbId)` before returning blog titles. Filtering only `sellerProfileId` misses staff/non-seller-authored blog posts by blocked users.

`SearchBar` (`src/components/SearchBar.tsx`) — "use client" header component with 150ms debounce, dropdown, Escape/click-outside dismiss, `onMouseDown + e.preventDefault()` on suggestion buttons to avoid blur-before-click race. **Suggestions trigger at 2 characters** (was 3). Because the header and homepage can mount multiple search bars at once, listbox/option IDs must be instance-scoped with `React.useId()`, and personalized suggestion fetches must use abort/request-token latest-wins handling plus `cache: "no-store"`. **Popular tags on focus**: when the input is focused and empty, fetches `GET /api/search/popular-tags` (delegating to the tagged `unstable_cache` helper, top 8 by active listing count) and shows them as a "Popular searches" section above regular suggestions; loaded once per session (`popularLoaded` guard). If the data-backed list is empty, the component keeps a small fallback list so the dropdown does not disappear on pre-launch/empty-data environments.

`GET /api/search/popular-tags` — public dynamic route; delegates to shared `getPopularListingTags()` (`unstable_cache`, tag `popular-listing-tags`) grouped by active public listing count with seller safety filters; returns `{ tags: string[] }` (up to 8). Used by `SearchBar`; browse and homepage also use the shared helper directly. Listing publish/unpublish/review/stock state transitions must call `revalidateListingSearchCaches()` after the visibility-changing database transaction commits, including checkout/webhook `ACTIVE -> SOLD_OUT`, refund/case stock restoration, and checkout-expiry stock restoration, so empty popular-tag results do not stay cached after public inventory changes. Account state and payout/availability changes that affect public seller visibility should call `revalidatePublicSellerVisibilityCaches()` so listing tags, blog tags, and `home-featured-maker` rotate together.

`/tag/[slug]` — canonical listing tag landing page. Slugs normalize through `normalizeTag()`, stale/non-canonical tag URLs permanently redirect to `publicTagPath(tag)` while preserving `?page=`, and results use `publicListingWhere()` plus signed-in block filtering before rendering `ListingCard`s. Homepage trending tags and listing detail tag chips link to this route; `/browse?tag=` remains the filter UI for advanced browse.

`GET /api/search/popular-blog-tags` — public dynamic route; delegates to `getPopularBlogTags()` (`unstable_cache`, tag `popular-blog-tags`) and groups `unnest(tags)` by count on PUBLISHED blog posts; returns `{ tags: string[] }` (up to 8). `/blog` tag cloud uses `getPopularBlogTagRows(20)` and blog suggestions filter `getPopularBlogTags(200)` rather than repeating per-request tag `unnest` scans. Used by `BlogSearchBar` — shows popular blog topics, not listing tags. Blog publish/archive/delete transitions must call `revalidateBlogSearchCaches()`. Account deletion, admin ban/unban, Stripe `chargesEnabled`, vacation mode, and other public seller eligibility changes should call `revalidatePublicSellerVisibilityCaches()`.

`getFeaturedMakers()` on the homepage uses tag `home-featured-maker`, a 5-minute cache window, an explicit `SellerProfileSelect` public projection allowlist, and viewer-specific block filtering after reading the global cache. The allowlist includes the public spotlight fields needed by "In the Workshop" (`userId` for self-follow hiding, `storyBody`, `yearsInBusiness`, and `createdAt`) but must not become a broad SellerProfile row. Keep `revalidateFeaturedMakerCaches()` or `revalidatePublicSellerVisibilityCaches()` wired to listing visibility changes, Guild level revocations/downgrades, seller vacation mode, Stripe Connect status/deauthorization, account deletion, and ban/unban paths.

**Typed suggestions** (2026-10-27) — the route also returns `items: { type, label, href }[]` built by `src/lib/searchSuggestionResults.ts` from rows it already queries: makers open their seller page, tags open `/tag/<slug>` with a readable label, and listing titles stay text searches until the exact-title query selects `id`. `SearchBar` renders `items` (categories only once, from `categories`) and shows a "Search for …" row when nothing matches. Both suggestion routes skip the seller-name lookup when `sellerNameSuggestionInputSupported()` says the normalized query exceeds the lookup's bounds, instead of returning 500.

**Category suggestions** — `GET /api/search/suggestions` now also returns `categories: { value, label }[]` (structured, for routing to `/browse?category=VALUE`). Category labels remain in the flat `suggestions` string array for backward compatibility. `SearchBar` renders a "Categories" section in the dropdown between popular tags and text suggestions. `BlogSearchBar` shows popular blog topics on focus (navigating to `/blog?bq=...&sort=relevant`) and follows the same combobox/listbox/option, arrow-key, `React.useId()`, abort/request-token, and `cache: "no-store"` contracts for suggestions.

### Analytics fields

- `viewCount` — incremented by `POST /api/listings/[id]/view` (24h `httpOnly` aggregate cookie deduplication, capped at 50 listing IDs to avoid header growth). `ListingViewTracker` ("use client") fires this on mount from listing detail pages.
- `clickCount` — incremented by `POST /api/listings/[id]/click` (same aggregate cookie pattern). `ClickTracker` fires this on card click in browse and all other listing card surfaces (see ClickTracker entry above).
- Listing view/click analytics are intentionally fail-open and non-blocking, but the routes must keep bot filtering, 10/minute public IP windows, 24h IP+listing dedup, aggregate cookie dedup, signed-in owner self-traffic exclusion, public listing visibility predicates, and per-listing daily Redis caps before incrementing `Listing.viewCount`, `Listing.clickCount`, or `ListingViewDaily`.
- Listing/seller analytics counters must pass user agents through `isLikelyBotUserAgent()`. Missing/blank user agents and common non-browser clients (`curl`, `wget`, `python-requests`, `Go-http-client`, `axios`, `node-fetch`, `undici`, etc.) are treated as non-human traffic.

### Saved Searches

`SavedSearch` model stores `userId`, `query`, `category`, `minPrice`, `maxPrice`, `tags[]`. API: `POST/GET/DELETE /api/search/saved`. `/account/saved-searches` lists them with a browse link and delete button per entry. Saved-search writes canonicalize `tags[]` through `normalizeTags(...).sort(localeCompare)` before duplicate lookup and create, so tag-order permutations cannot consume duplicate saved-search slots. The duplicate lookup, per-user 25 cap, and create must stay inside one `withSerializableDbUserContext(me.id, ...)` transaction so parallel saves cannot bypass the cap or create duplicate rows and the transaction-local RLS context is reset inside every retry attempt. List/read and delete-one paths are the narrow exception to the interactive-transaction pattern: they must call the parameterized one-statement `SECURITY INVOKER` functions `public.grainline_saved_search_list(text, integer, text)` and `public.grainline_saved_search_delete_one(text, text)` only through `src/lib/savedSearchOwnerAccess.ts`. Those functions set transaction-local `app.user_id`, reject a nonempty context switch, retain explicit `"userId" = p_user_id` predicates, pin `search_path=pg_catalog`, and are executable only by the non-owner runtime role. Their `p_user_id` is application-asserted, not independently authenticated by PostgreSQL: the AST guard must keep the exact reviewed server-side identity expressions (`me.id`, account-export `user.id`, and the strictly nonce-paired synthetic-canary `userId`) pinned across every named, aliased, or namespace-imported callsite. The guard protects reviewed application paths, not arbitrary SQL under a compromised runtime role; that principal can assert another syntactically valid id through the RPC/GUC. Do not call the RPCs outside that helper, replace their tagged `$queryRaw` calls with unsafe/dynamic raw SQL, give the helper a default client, or treat RPC id-shape validation as identity proof. The list RPC must keep the explicit 16-column SQL projection from `20260717025000_harden_saved_search_owner_rpc_projection`, and `ownerSavedSearchRow()` must reconstruct the same explicit application projection so future database fields fail closed. The live audit must compare each exact raw `pg_proc.prosrc` UTF-8 SHA-256 with the reviewed source inventory. Account-deletion `deleteAll` remains on the branded client inside the existing outer `withDbUserContext(..., { timeout: 30000, maxWait: 10000 })` transaction. Both pre-RLS RPC migrations (`20260717024500_add_saved_search_owner_rpcs`, then `20260717025000_harden_saved_search_owner_rpc_projection`) must land before RPC-calling application code becomes live and while RLS is still off. Saved-search writes may keep 5-decimal normalized `lat/lng` for duplicate matching/search fidelity, but GET responses must minimize location precision with 2-decimal transport coordinates.

## SEO (complete)

- **`metadataBase`** set to `https://thegrainline.com` in `src/app/layout.tsx`
- **Root metadata** (`layout.tsx`): full title template (`%s | Grainline`), description, keywords, OG (type, siteName, title, description, `/og-image.jpg` 1200×630), Twitter card
- **`generateMetadata`** on `listing/[id]`, `seller/[id]`, `browse`, `/tag/[slug]`, `/blog/[slug]`, and `/blog/author/[slug]` pages — title, description, OG image, Twitter card where applicable; listing page also sets `other: { product:price:amount, product:price:currency }`
- **Canonical URLs** — `alternates: { canonical }` on listing, seller, browse, tag, blog post, and blog author `generateMetadata` (browse varies by `q` / `category` / default; tag and author preserve page params)
- **Blog author metadata/page loaders** — `/blog/author/[slug]` must keep the non-viewer-specific public author row behind a shared React `cache()` loader so `generateMetadata()` and the page render do not issue duplicate seller reads or drift on visibility predicates.
- **JSON-LD** on listing pages: `Product` schema (name, description, images, sku, brand, offers with seller name, aggregateRating when reviews exist) + `BreadcrumbList` (Home → Category → Listing, or Home → Listing if no category)
- **LocalBusiness JSON-LD** on seller pages: name, description, url, `knowsAbout: "Handmade Woodworking"`, PostalAddress (city/state), GeoCoordinates (only when lat/lng set)
- **Sitemap** (`src/app/sitemap.ts`): homepage `priority: 1.0` daily, browse `0.9` daily, active listings `0.8` weekly with `updatedAt`, seller profiles `0.6` monthly with `updatedAt`; private routes excluded; non-listing chunk `0` defensively caps the combined static/seller/blog/commission/metro/tag/author route set at 50,000 entries. Tag and blog-author landing routes in chunk `0` are intentionally capped (`TAG_LANDING_SITEMAP_LIMIT`, `BLOG_AUTHOR_LANDING_SITEMAP_LIMIT`) instead of being unbounded dynamic sources.
- **robots.txt** (`src/app/robots.txt/route.ts`): allows all crawlers with `Crawl-delay: 10`; disallows `/dashboard`, `/admin`, `/cart`, `/checkout`, `/api`; blocks AI training bots (GPTBot, ClaudeBot, CCBot, Google-Extended, anthropic-ai, MJ12bot, SemrushBot); rate-limits AhrefsBot (`Crawl-delay: 60`); `Sitemap: https://thegrainline.com/sitemap_index.xml`
- **Photo filename tip** in new and edit listing forms (below uploader/photos section)

## Seller Profile Personalization (complete)

### Schema additions
- **24 new `SellerProfile` fields**: `tagline`, `bannerImageUrl`, `workshopImageUrl`, `storyTitle`, `storyBody`, `instagramUrl`, `facebookUrl`, `pinterestUrl`, `tiktokUrl`, `websiteUrl`, `yearsInBusiness`, `acceptsCustomOrders`, `acceptingNewOrders`, `customOrderTurnaroundDays`, `offersGiftWrapping`, `giftWrappingPriceCents`, `returnPolicy`, `customOrderPolicy`, `shippingPolicy`, `featuredListingIds`, `galleryImageUrls`, `isVerifiedMaker`, `verifiedAt`
- **`SellerFaq` model** — `id`, `sellerProfileId`, `question`, `answer`, `sortOrder`, `createdAt`; `@@index([sellerProfileId, sortOrder])`; back-relation `faqs SellerFaq[]` on `SellerProfile`
- **`Order` fields**: `giftNote String?`, `giftWrapping Boolean @default(false)`
- Migration: `20260327190830_expand_seller_profile`

### Upload endpoints added
- `bannerImage` — 1 file, max 15MB, auth required
- `galleryImage` — 10 files, max 8MB each, auth required

### New components
- `ProfileBannerUploader` — client component for banner upload; shows current image or neutral placeholder; hidden input passes URL to parent form; opens the 3:1 crop step before upload
- `ProfileWorkshopUploader` — same pattern for workshop photo (uses `galleryImage` endpoint)
- `CharCounter` — controlled textarea with live character counter

### Dashboard profile page (`/dashboard/profile`)
All eight sections save through `updateSellerProfile` in one transaction.
- **A. Shop Identity** — banner upload, display name, tagline (max 100), years in business
- **B. Your Story** — bio (max 500, char counter), story title, story body (max 2000, char counter), workshop photo
- **C. Social Links** — Instagram, Facebook, Pinterest, TikTok, website URLs
- **D. Shop Policies** — return policy, custom order policy, shipping policy (FAQs and Featured Listings are sections G and H, inside the same form and saved by the same Save profile button)
- **E. Custom Orders & Availability** — acceptsCustomOrders toggle, acceptingNewOrders toggle, turnaround days
- **F. Gift Wrapping** — offersGiftWrapping toggle, price in dollars (stored as cents)
- **G. FAQs** (`ShopFaqEditor`) and **H. Featured Listings** (`FeaturedListingEditor`, cover-photo tiles, max 6) — drafts in the page until Save profile; nothing is written when one is added, deleted or chosen

### Public seller profile (`/seller/[id]`) redesigned
- Full-width banner image (or gradient placeholder) + seller avatar (`absolute bottom-0 translate-y-1/2`, `ring-4 ring-neutral-200 shadow-sm`, h-24 w-24) overlapping banner
- Display name, tagline, city/state, verified maker badge (amber, "✓ Verified Maker") if `isVerifiedMaker`
- Social links as icon components (20×20, `title` tooltip, opens in new tab) — `Instagram`, `Facebook`, `Pinterest`, `TikTok`, `Globe` from `@/components/icons`
- Years in business, shop rating, custom order acceptance badges
- Featured Work grid (fetched in `featuredListingIds` order)
- Story section (title + body + workshop photo)
- Bio section
- Pickup area map (existing)
- Shop Policies accordion (`<details>`/`<summary>`) — return, custom order, shipping
- FAQ accordion
- Gallery image grid
- All listings grid
- `generateMetadata` uses `tagline` as fallback description; OG image prefers `bannerImageUrl` then `avatarImageUrl`

## Seller Avatar System (complete)

- **`SellerProfile.avatarImageUrl String?`** — custom uploaded avatar separate from Clerk `imageUrl`; migration `20260327193147_add_seller_avatar`
- **`ProfileAvatarUploader`** — client component using `galleryImage` endpoint; shows preview circle or placeholder; hidden input passes URL to form
- Avatar source priority everywhere: `seller.avatarImageUrl ?? seller.user?.imageUrl` — applied consistently in:
  - `/seller/[id]/page.tsx` (large banner-overlap avatar)
  - `src/app/browse/page.tsx` (seller chip on listing cards)
  - `src/app/listing/[id]/page.tsx` (seller chip on listing detail)
  - `src/app/page.tsx` (homepage most-saved and fresh-finds seller chips)
  - `src/app/dashboard/saved/page.tsx` (saved items seller chips)
- **Audited all avatar rendering sites** (2026-04-13): all seller-context avatars confirmed to use `avatarImageUrl ?? user.imageUrl` priority; buyer-only contexts (`User.imageUrl` alone) confirmed correct
- **Shop profile fallback preview** (`/dashboard/profile`): below `ProfileAvatarUploader`, shows the Clerk avatar (`user.imageUrl`) labeled "Current photo from Manage Account — used as fallback if no custom photo is uploaded above.". Query updated to `include: { user: { select: { imageUrl: true } } }`
- **Remove custom avatar** (2026-04-13): `removeSellerAvatar()` server action in `/dashboard/profile/page.tsx` sets `avatarImageUrl: null` and calls `revalidatePath`; "Remove custom photo" button shown as a ConfirmButton form only when `fullSeller.avatarImageUrl` is non-null; `ProfileAvatarUploader` has `key={fullSeller.avatarImageUrl ?? "none"}` to force remount on removal

## Gift Notes & Gift Wrapping at Checkout (complete)

- **Schema**: `Order.giftNote String?`, `Order.giftWrapping Boolean @default(false)`, `Order.giftWrappingPriceCents Int?`; migrations `20260327190830_expand_seller_profile`, `20260327200559_add_gift_wrapping_price`
- **`GiftNoteSection`** — controlled client component; "This is a gift" checkbox reveals gift note textarea (max 200 chars) and optional gift wrapping checkbox (shows seller's price if set); `onChange(note, wrapping)` callback
- **Cart page** — [Gift drafts](docs/analytics-review-20261212.md#december-15-cart-gift-ownership) are scoped to the reviewing account in this tab. Only explicit guest drafts transfer at sign-in. The cart sends each maker’s note, wrapping choice, reviewed amounts and expected account. The server checks the account against Clerk and prices wrapping from the shop record.
- **[Checkout account changes](docs/analytics-review-20261212.md#december-15-checkout-account-preconditions)** — send the reviewing account in the same-origin `X-Checkout-Viewer` header on cart reads and writes (including guest restore and Undo), address reads and saves, rates, payment recovery, creation and cancellation. Compare with Clerk after authentication. This optional precondition can only reject work. Never use it to choose a buyer, forward it to a provider or include it in analytics.
- **Checkout routes** (`checkout-seller`, `checkout/single`) — if `giftWrapping && giftWrappingPriceCents > 0`, appends "Gift Wrapping" Stripe line item; all three values passed through session metadata
- **Stripe webhook** — reads gift fields from metadata; saves to Order on create
- **Order detail pages** — amber "🎁 Gift order" box shown to both buyer (`/dashboard/orders/[id]`) and seller (`/dashboard/sales/[orderId]`) when `giftNote` or `giftWrapping` is set

## Notify When Back In Stock (complete)

- **`StockNotification` model** — `id`, `listingId`, `userId`, `createdAt`; `@@unique([listingId, userId])`; back-relations on `Listing` and `User`; migration `20260327194638_add_gift_and_stock_notification`
- **`src/lib/stockNotificationAccess.ts` is the application authority boundary.** Do not restore `StockNotification` Prisma delegates or raw base-table SQL elsewhere under `src`. Owner subscription, seller-only aggregate counts, opaque restock discovery, seller/admin cleanup, Block cleanup, owner export, and owner deletion each use their reviewed bounded operation.
- **`POST /api/listings/[id]/notify`** — auth required; calls the actor-bound subscribe authority, which revalidates a public unavailable `IN_STOCK` listing, rejects self-subscription and reciprocal blocks, and converges duplicate requests; returns `{ subscribed: true }` only for `OK`.
- **`DELETE /api/listings/[id]/notify`** — auth required; deletes only the current actor's matching row and returns `{ subscribed: false }`, even if the listing is no longer public.
- **`NotifyMeButton`** — client component; shown for public unavailable `IN_STOCK` listings, including ordinary `SOLD_OUT` listings, when the viewer is not the maker; toggles subscription, redirects to sign-in if needed, and trusts the server's returned `subscribed` state.
- Restock fanout is wired in `PATCH /api/listings/[id]/stock/route.ts`. Candidate discovery returns opaque subscription ids bound to the exact restock audit; the final claim re-checks public listing visibility (`ACTIVE`, non-private, positive stock, seller charges enabled, supported Stripe account version, not vacationing, seller user not banned/deleted), recipient activity/preferences, self-subscription, and reciprocal blocks before consuming the one-shot row or creating an alert. Subscribe, Block creation, and final claim use the shared sorted user-pair lock so the first committed operation wins.
- **RLS release state:** migration `20261026010000_prepare_stock_notification_authorities` is merged as compatible preparation at `968315f775c86d84a547d0a6eb3abaeec4662f49` and live from exact main `857bc94706913a4d5c4368afa99de0a55bb2437c` through protected run `40546465682`. StockNotification is live as owner-policy ENABLE plus FORCE (migration `20261027040000_activate_stock_notification_rls`, run `41006298149`, exact main `a327ddd6c`), with runtime SELECT and DELETE only. The nondurable framework `after()` fanout and email-enqueue recovery remain separate product-reliability work, not reasons to retain direct table access.

## Homepage Personality Upgrades (complete)

`src/app/page.tsx` fully redesigned with 9 sections in order:

1. **Hero** — `min-h-screen` `bg-gradient-to-br from-amber-50 to-stone-100`; large heading; trending tag chips (raw SQL `unnest(tags)` top 5); centered `SearchBar`; "Browse the Workshop" + "Find Makers Near You" CTAs; bouncing chevron scroll indicator (`animate-bounce`, `absolute bottom-8`)
2. **Stats bar** — thin `border-b` strip; makers count fixed to `prisma.sellerProfile.count({ where: { listings: { some: { status: ACTIVE } } } })` (only active-listing sellers); "X pieces listed · X active makers · X orders fulfilled"; wrapped in `ScrollSection` for fade-in
3. **Find Makers Near You** — full-width `bg-stone-50 border-b` section; heading + subheading; `MakersMapSection` (now accepts optional `heading`/`subheading` props, falls back to defaults); replaces old "Made Near You" at bottom
4. **Shop by Category** — 5 categories + "Browse all →" tile; `overflow-x-auto` horizontal scroll on mobile, `grid-cols-6` on desktop; `ScrollSection` fade-in
5. **In the Workshop spotlight** — 3-tier maker selection: (1) admin-featured (`featuredUntil > now()`) takes priority, (2) weekly deterministic rotation among all Guild Members/Masters aligned to Monday-Sunday calendar weeks, (3) most-reviewed seller fallback. The first maker renders as a large image/story spotlight with `Maker of the Week`, GuildBadge, tagline, location, rating, public sold count from `getCachedPublicSellerStats()`, years crafting or member-since year, up to 3 listing thumbnails, and a `FollowButton` hidden for the seller's own account. If a second maker exists, render a slim "Also featured" strip with avatar, rating/location, follow button, and shop link. Follower counts are fetched once for the featured maker ids with `prisma.follow.groupBy`, and viewer follow state is fetched only when signed in.
6. **Fresh from the Workshop 🪵** — horizontal scroll row (`overflow-x-auto flex snap-x snap-mandatory`), 6 cards, `w-56 flex-none` per card; `ScrollSection` fade-in
7. **Collector Favorites ❤️** — same horizontal scroll pattern, 6 cards; `ScrollSection` fade-in
8. **From the Blog** — 3-col grid of blog post cards; `ScrollSection` fade-in. The homepage stops here; it intentionally does not render `NewsletterSignup`.

`RecentlyViewed` removed from homepage (still present on `/browse`).

## Tone & Copy (complete)

- **Sellers → Makers** in all user-facing UI text (map subtitle, listing "Message maker", order pages, pickup coordination text — variable/API/URL names unchanged)
- **Voice (2026-12-11, Drew):** clever and dry, not corporate and not cheerleading. Short lines, at most one joke, still useful, no exclamation marks, no slogan pairs ("Real wood. Real workshops."), no stacked puns. Witty is fine; AI-sounding is not.
- **Order status banners** — neutral card at the top of buyer (`/dashboard/orders/[id]`) and seller (`/dashboard/sales/[orderId]`) order pages:
  - Buyer: "It's in the workshop. Your maker is on it." / "On its way. It's the carrier's turn now." / "Delivered. Go see it in person." / "Ready for pickup. Message the maker to set a time." / "Picked up. It's officially yours."
  - Seller: "New order. Someone's waiting on your handiwork." / "Shipped. It's the carrier's problem now." / "Delivered. It survived the trip." / "Ready for pickup. Over to the buyer." / "Picked up. It has left the workshop."
- **Empty states** follow the same voice, for example "No orders yet. Every shop starts at zero." and "Nothing listed yet. An empty bench doesn't sell much."
- **Custom 404** (`src/app/not-found.tsx`) — "Looks like this page got sanded down." with "Browse the Workshop" + "Go Home" buttons
- **Custom error** (`src/app/error.tsx`) — `"use client"`, "Something splintered." with "Try again" (calls `reset`) + "Go Home" buttons
- **`acceptingNewOrders` indicator** — amber pill "Not accepting new orders" / "Maker currently not accepting new orders" shown on browse cards (grid + list) and listing detail page when `seller.acceptingNewOrders === false`

## Custom Order System (complete)

### Schema additions
- **`Listing`**: `isPrivate Boolean @default(false)`, `reservedForUserId String?` (→ `User @relation("ReservedListings")`), `customOrderConversationId String?` (→ `Conversation @relation("ListingCustomOrderConversation")`, `onDelete: SetNull`, indexed)
- **`Message`**: `kind String?` — structured message type; values: `custom_order_request`, `custom_order_link`
- **`User`**: `reservedListings Listing[] @relation("ReservedListings")` back-relation
- Migration: `20260327204512_add_custom_order_system`

### Entry points (three places to request a custom order)
1. **Seller profile** (`/seller/[id]`) — "🔨 Request a Custom Piece" amber button shown when `seller.acceptsCustomOrders && meId && meId !== seller.userId`; sign-in link if logged out
2. **Listing detail** (`/listing/[id]`) — "Request Something Similar" panel below buy buttons when `seller.acceptsCustomOrders && !isOwnListing && !reservedForOther`; sign-in link if logged out
3. **Message thread** — `custom_order_request` card has "Create Custom Listing →" button for the seller (shown when `m.senderId !== meId`)

### `CustomOrderRequestForm` (`src/components/CustomOrderRequestForm.tsx`)
Self-contained `"use client"` component with trigger button + modal overlay:
- **Fields**: description (required, max 500), dimensions (optional), budget in USD (optional), timeline select (no rush / 2 months / 1 month / 2 weeks)
- **On submit**: `POST /api/messages/custom-order-request` → success state with "View Conversation" button that navigates to `/messages/[conversationId]`
- Accepts `triggerLabel` and `triggerClassName` props so server components can import and render it directly

### `POST /api/messages/custom-order-request`
- Auth required; validates `sellerUserId` and `description`
- Upserts conversation (same canonical sort + race-safe logic as `/messages/new`)
- Creates `Message` with `kind: "custom_order_request"`, `body`: JSON with `description`, `dimensions`, `budget`, `timeline`, `timelineLabel`, `listingId`, `listingTitle`
- Returns `{ conversationId }`

### Custom listing creation (`/dashboard/listings/custom`)

- Reopening a private SOLD piece requires owner evidence of no order items and no open checkout both before review and under the listing lock before ACTIVE or PENDING_REVIEW. Keep manual corrections possible. Never send a reserved piece to followers or retry a committed verdict because a follow-up failed.
URL: `/dashboard/listings/custom?conversationId=[id]&buyerId=[id]`
- Seller-only page (uses `ensureSeller()`)
- Shows buyer's `custom_order_request` details at top (amber reference card)
- Form mirrors new listing form; hidden fields: `conversationId`, `reservedForUserId`
- `createCustomListing` saves a private reservation pending review. Only version-checked activation allows a purchase card. Successful delivery opens the conversation.
- Each mounted custom draft retains a random attempt ID. The server derives a seller-scoped listing key and the existing primary key prevents duplicate inserts. After a lost insert response, confirm the owner, buyer and thread before redirecting. A fresh form starts another attempt. Recover uncertain outcomes via `/dashboard/listings/custom?savedListing=[id]`. Active reserved listings also offer “Check buyer link” in the editor. Retry checks seller ownership and revision, then uses the existing message authority to derive the recipient and reuse a matching card. Only a newly created card triggers optional email. Never retry by creating a second listing.

### ThreadMessages rendering (`src/components/ThreadMessages.tsx`)
- `Msg` type gains `kind?: string | null`
- `custom_order_request` → amber card with description, dimensions, budget, timeline; seller sees "Create Custom Listing →" link
- `custom_order_link` → white card with listing title, price, "Purchase This Piece →" link to `/listing/[id]`
- `kind` added to all message selects: server page, `/api/messages/[id]/list`, `/api/messages/[id]/stream`

### Private listing enforcement
- Browse, homepage, search suggestions, tag counts all add `isPrivate: false` to Prisma queries and raw SQL (`AND "isPrivate" = false`)
- Listing detail page: `reservedForOther` hides buy buttons and shows "custom piece reserved for another buyer" notice; `reservedForMe` shows "🎨 This piece was made just for you!" amber banner and buy buttons display normally
- `/api/listings/[id]/stock` PATCH: private listings are not promoted to `ACTIVE` when restocked

## Guild Verification Program (Phases 1, 2, 3 complete)

Two-tier badge system replacing the old single "Verified Maker" badge.

### Schema additions
- **`GuildLevel` enum** — `NONE | GUILD_MEMBER | GUILD_MASTER`
- **`VerificationStatus` additions** — `GUILD_MASTER_PENDING | GUILD_MASTER_APPROVED | GUILD_MASTER_REJECTED` (keeping existing `PENDING | APPROVED | REJECTED` for Guild Member)
- **`SellerProfile` additions**: `guildLevel GuildLevel @default(NONE)`, `guildMemberApprovedAt DateTime?`, `guildMasterApprovedAt DateTime?`, `guildMasterAppliedAt DateTime?`, `guildMasterReviewNotes String?`
- Migration: `20260330181203_add_guild_levels`
- `isVerifiedMaker` boolean retained on SellerProfile for legacy compatibility; set to `true` on Guild Member approval

### `GuildBadge` component (`src/components/GuildBadge.tsx`)
- `"use client"` — accepts `level: GuildLevelValue`, `showLabel?: boolean` (default `false`), `size?: number` (default `18`)
- Returns `null` if level is `"NONE"`
- `WREATH_D` (full single path from `gold-laurel-wreath.svg`, viewBox 1200x1200), `BADGE_VIEWBOX`, `STAR_POINTS` (5-point polygon, r_out=235, r_in=94, center 600,595 — slightly oversized to fully cover baked-in star) — module-level constants shared by both icons. Star rendered with `strokeWidth={30} strokeLinejoin="round"` for rounded points. No subpath splitting. `useId()` for hydration-safe gradient IDs.
- **Guild Member** — `LaurelWreathIcon`: earthy green wreath (`#5B7553 → #3F5D3A → #1F3A1E`, pine/oak tones) + bronze star polygon overlay (`#E8B86D → #B8860B → #8B6914`). Label text color `#14532d` (green-900).
- **Guild Master** — `StarWreathIcon` (replaces `HammerChiselIcon`): gold wreath (`#FFD700 → #D4AF37 → #B8960C`) + diamond star polygon overlay — cut-gemstone palette (`#FAFBFF → #D8DCE8 → #A0A8BC`). Both polygons same position/size, different gradients. Label text color `#B8960C`.
- Popup descriptions: original legally-reviewed language (profile standing disclaimer for Member; historical performance disclaimer for Master). Popup icon size 48px.
- **Popup**: `createPortal`-based — renders at `document.body` to avoid `overflow:hidden` clipping; positioned below the badge button using `getBoundingClientRect()` + scroll offsets, clamped to viewport width; closes on outside click or Escape; "Learn more about Guild Verification →" link to `/terms#guild-verification-program`. Opacity gating: popup starts at `opacity:0`, transitions to `opacity:1` after position calculated via `getBoundingClientRect` — eliminates top-left flash on open.
- `showLabel={false}` → icon only (used on listing cards); `showLabel={true}` → icon + label text (used on profile/detail pages)
- `GuildLevelValue` type exported from the file

### Badge placement with props

Status badges (Made to order / Ready to ship / Out of stock) removed from listing cards — redundant noise. Only visible on listing detail page. Guild badge: 20px, inline after the maker name in the card's maker row (changed 2026-10-27 from a 40px right column; see Motion Polish Pass). No photo overlay. FavoriteButton heart sits on a solid white circle for visibility on all photo backgrounds (see Motion Pass 2). SimilarItems no longer shows a badge (too cluttered). Browse list-view ListCard keeps an inline 22px badge next to seller name.

LaurelWreathIcon and HammerChiselIcon default sizes both bumped to 32.

| Surface | `showLabel` | `size` |
|---|---|---|
| ListingCard maker row (inline) | `false` | `20` |
| Browse ListCard inline (list view only) | `false` | `22` |
| Commission interested makers | `false` | `22` |
| Makers metro directory | `false` | `22` |
| Listing detail seller section | `true` | `32` |
| Homepage Meet a Maker | `true` | `32` |
| Seller profile header | `true` | `28` |
| Seller shop header | `true` | `36` |
| Dashboard verification page (section headers) | `true` | `28` |

### Seller dashboard (`/dashboard/verification`)
Two sections:
- **Section A (Guild Member)**: Active (green) if `guildLevel !== NONE`; Under Review (amber) if `status === PENDING`; **eligibility checklist** otherwise showing ✓/✗ for each requirement (active listings ≥ 5, completed sales ≥ $250, account age ≥ 30 days, no cases open > 60 days) + profile completeness as ○ recommendation; application form shown only when all 4 criteria met and no 30-day rejected/revoked reapplication cooldown is active
- **Section B (Guild Master)**: Only shown if `isMemberActive`; Active (indigo) if `guildLevel === GUILD_MASTER`; Under Review if `status === GUILD_MASTER_PENDING`; application form otherwise (business description, portfolio, standards checkbox), except while a 30-day Guild Master rejected/revoked cooldown is active
- `applyForGuildMaster` server action updates `MakerVerification.status = GUILD_MASTER_PENDING` and `SellerProfile.guildMasterAppliedAt` in a `$transaction`

### Admin queue (`/admin/verification`)
Four sections:
1. **Guild Member Applications** (PENDING) — visual 8-item review checklist (profile photo, bio, listings, policies, no red flags, craft description authenticity, portfolio check, sales requirement); functional **admin override checkbox** ("Override $250 sales requirement"); `approveGuildMember(formData)` reads `verificationId` + `adminOverride` from form; when override checked, sets `reviewNotes = "Admin override: $250 sales requirement waived"` on approval; Reject with notes
2. **Guild Master Applications** (GUILD_MASTER_PENDING) — Approve (sets `guildLevel = GUILD_MASTER`, `guildMasterApprovedAt`) / Reject (sets `guildMasterReviewNotes`)
3. **Active Guild Members** — Revoke Badge (sets `guildLevel = NONE`, `isVerifiedMaker = false`)
4. **Active Guild Masters** — Revoke Guild Master (sets `guildLevel = GUILD_MEMBER` and `MakerVerification.status = GUILD_MASTER_REJECTED` so the Guild Master reapplication cooldown applies)
- All approve/reject send `VERIFICATION_APPROVED` / `VERIFICATION_REJECTED` notifications and emails

### API route (`/api/verification/apply`)
Server-side eligibility enforcement mirrors dashboard check — returns 400 with specific error messages if any of the 4 criteria fail (e.g. "You need $X more in sales") and 409 when current Guild state or the rejected/revoked cooldown blocks a new application. Use `guildApplicationState.ts` for Guild Member/Master reapplication rules. Portfolio URLs must be normalized through `normalizePublicHttpsUrl()` on every verification write path; do not store or directly link localhost, private-network, link-local, internal-label, or wildcard private-IP DNS hostnames.

### Terms page Section 19.2
Updated to remove "identity verification" language; now lists: completed profile, ≥5 active listings, $250 in completed sales, good account standing, reviewed by Grainline staff.

### Dashboard nav (`/dashboard`)
- `guildLevel === GUILD_MASTER` → indigo "Guild Master" pill
- `guildLevel === GUILD_MEMBER` → amber "Guild Member" pill
- `status === PENDING` → "Guild Badge Pending"
- Otherwise → "Apply for Guild Badge"

### Build fix
`package.json` build script is `"prisma generate && node scripts/prepare-maplibre-assets.mjs && next build"`, so Vercel always regenerates the Prisma client and prepares the MapLibre worker assets before compiling.

### Phase 1 — complete (badge icon images still pending)
- Badge icons are functional SVGs (laurel wreath for Guild Member, hammer+chisel for Guild Master) — user may provide custom image replacements later
- Monogram stamp picker not yet built (see "Still unbuilt" under Phase 3)

### Phase 2 — complete

Migration: `20260330195257_seller_metrics_and_first_response`

- **`shippedAt DateTime?`** on `Order` — was already present from fulfillment work; set in both label route and fulfillment route when order ships
- **`firstResponseAt DateTime?`** on `Conversation` — set in `sendMessage` server action (`messages/[id]/page.tsx`) when the first reply is sent in a conversation where the other person sent the opening message
- **`SellerMetrics` model** — `id`, `sellerProfileId` (unique → SellerProfile cascade), `calculatedAt`, `periodMonths @default(3)`, `averageRating`, `reviewCount`, `onTimeShippingRate`, `responseRate`, `totalSalesCents`, `completedOrderCount`, `activeCaseCount`, `accountAgeDays`; back-relation `sellerMetrics SellerMetrics?` on `SellerProfile`
- **`calculateSellerMetrics(sellerProfileId, periodMonths=3)`** in `src/lib/metrics.ts` — computes all 9 metrics and upserts `SellerMetrics` inside a seller-scoped PostgreSQL advisory transaction lock (`SELLER_METRICS_LOCK_NAMESPACE`) so analytics, verification, and cron refreshes cannot overwrite each other with stale cached rows. Read-only dashboard/analytics surfaces should call `getFreshSellerMetrics()` with `SELLER_METRICS_SELECT`; it reuses a cached row only when the seller id and `periodMonths` match and `isSellerMetricsFresh()` passes. On a cache miss it waits on the same seller-scoped advisory lock, re-reads `SellerMetrics`, and only recomputes aggregates if no other waiting request already refreshed the row. `src/lib/metricsState.ts` exports the pure `metricsPeriodStart()` helper (fixed 30-day-per-month rolling windows, no `setMonth()` rollover), `meetsGuildMasterRequirements(metrics)` returning per-criteria booleans + `allMet`, and `GUILD_MASTER_REQUIREMENTS` constants. `activeCaseCount` is all unresolved cases (`OPEN | IN_DISCUSSION | PENDING_CLOSE | UNDER_REVIEW`) across all time, not just the rolling metrics period; response rate derives buyer-opened conversations and seller replies from `Message` history rather than relying solely on nullable cached timestamps; Guild Master requires zero active disputes.
- Private/custom-order verified purchases intentionally count toward seller ratings, completed-sales totals, on-time shipping, and response metrics for Guild trust calculations. The public-inventory requirement is separate: Guild Member listing-count eligibility still requires five active public listings, so private/reserved custom-order listings do not satisfy the marketplace-presence criterion. Do not switch Guild metrics to public-only listing joins without an explicit product/legal decision and migration/recalculation plan.
- **Guild Master requirements**: averageRating ≥ 4.5, reviewCount ≥ 25, onTimeShippingRate ≥ 95%, responseRate ≥ 90%, accountAgeDays ≥ 180, totalSalesCents ≥ $1,000, activeCaseCount = 0
- **Dashboard verification** (`/dashboard/verification`) — Section B calls `getFreshSellerMetrics()` on load when seller is Guild Member and hasn't been approved yet; it shows the cached-or-refreshed metrics vs requirements checklist (✓/✗ per criterion), renders the application form only when `masterCriteria?.allMet === true`, and falls back to a static requirements list if metrics are unavailable. The Guild Master application server action still calls `calculateSellerMetrics()` immediately before changing application state.
- **Admin verification** (`/admin/verification`) — Guild Master Applications section uses fresh cached `SellerMetrics` rows for applicant cards and approval checks, blocks approval when cached metrics are missing/stale, and shows an indigo cached-metrics panel with 8 metrics (avg rating, reviews, on-time shipping, response rate, account age, total sales, open cases, orders) with ✓/✗ indicators and "All requirements met" / "Some requirements not met" header badge

### Phase 3 — complete

Migration: `20260330201226_guild_phase3_revoke_tracking`

**Schema additions** on `SellerProfile`: `consecutiveMetricFailures Int @default(0)`, `lastMetricCheckAt DateTime?`, `metricWarningSentAt DateTime?`, `listingsBelowThresholdSince DateTime?`

**`vercel.json`** is the only inventory of crons (17, including `order-dispute-recovery` and `order-pii-prune`). The two Guild crons:
- `GET /api/cron/guild-metrics` — `40 15 1 * *` (monthly, 1st at 15:40 UTC)
- `GET /api/cron/guild-member-check` — `10 14 * * *` (daily, 14:10 UTC)

Both routes protected by `Authorization: Bearer CRON_SECRET` header.

**`src/app/api/cron/guild-metrics/route.ts`** — monthly Guild Master revocation:
- Fetches `GUILD_MEMBER` + `GUILD_MASTER` sellers not on vacation (`vacationMode = false`)
- Processes in pages of 50 with concurrency 3
- Guild Master pass: resets `consecutiveMetricFailures = 0`, clears `metricWarningSentAt`
- Guild Master fail (1st time): increments `consecutiveMetricFailures = 1`, sets `metricWarningSentAt`, sends `VERIFICATION_REJECTED` notification + `sendGuildMasterWarningEmail` listing which criteria failed
- Guild Master fail (2nd consecutive): recalculates metrics immediately before revocation and clears the warning state if the seller recovered; otherwise revokes to `GUILD_MEMBER` only if `metricWarningSentAt` is at least 30 days old. The DB update also guards `metricWarningSentAt <= now - 30 days` so short-month monthly cron runs cannot revoke before the promised warning window. Revocation resets counters, stamps `MakerVerification.status = GUILD_MASTER_REJECTED` + `reviewedAt`, and sends notification + `sendGuildMasterRevokedEmail`.
- Guild Member sellers: just updates `lastMetricCheckAt` (revocation handled by daily cron)
- Returns `{ processed, warned, revokedMaster, errors[] }`

**`src/app/api/cron/guild-member-check/route.ts`** — daily Guild Member revocation:
- Two checks per seller, through `grainline_seller_guild_member_revoke`: (1) case `OPEN | IN_DISCUSSION | PENDING_CLOSE | UNDER_REVIEW` with `createdAt < 90 days ago`; (2) `listingsBelowThresholdSince < 30 days ago`
- On revocation: sets `guildLevel = NONE`, `isVerifiedMaker = false`, stamps `MakerVerification.status = REJECTED` + `reviewedAt` for the reapplication cooldown, sends notification + `sendGuildMemberRevokedEmail` with reason
- Returns `{ revokedMember, errors[] }`

**`listingsBelowThresholdSince` tracking** — set/cleared in four places:
- `api/listings/[id]/stock/route.ts` — after quantity update (via `syncGuildMemberListingThreshold()`)
- `dashboard/listings/actions.ts` `setStatus()` — after hide/unhide
- `dashboard/listings/actions.ts` `deleteListing()` — after delete
- `seller/[id]/shop/actions.ts` listing status actions — after publish/hide/delete

**Email functions** added to `src/lib/email.ts`: `sendGuildMasterWarningEmail` (lists failed criteria), `sendGuildMasterRevokedEmail`, `sendGuildMemberRevokedEmail` (includes reason string)

**Dashboard verification** (`/dashboard/verification`) — Guild Master section now shows:
- Amber warning banner with 30-day deadline if `metricWarningSentAt` is set
- Last check date + "Next check: 1st of next month" info block (shown for both Guild Member and Guild Master)

**Remaining infrastructure step:** Add `CRON_SECRET` env var to Vercel (generate with `openssl rand -hex 32`). Both cron routes return 401 without it.

**Guild system additions (complete — 2026-04-01):**
- **Reapplication after revocation** — `guildApplicationState.ts` enforces a 30-day cooldown after Guild Member rejection/revocation and Guild Master rejection/revocation. `dashboard/verification/page.tsx` hides the reapplication forms and shows the cooldown message while active; `/api/verification/apply` returns 409 for blocked Guild Member applications. Guild Master revocation sets `MakerVerification.status = GUILD_MASTER_REJECTED` while keeping `guildLevel = GUILD_MEMBER`.
- **Admin reinstatement** — `admin/verification/page.tsx`: `reinstateGuildMember` sets `guildLevel = "GUILD_MEMBER"`, `isVerifiedMaker = true`, logs `REINSTATE_GUILD_MEMBER` audit entry, sends the seller a `VERIFICATION_APPROVED` notification, and re-checks current Guild Member good-standing blockers before writing: target user is not banned/deleted, no unresolved case older than 90 days (including `UNDER_REVIEW`), and at least 5 active public listings. New "Revoked Guild Members" section shows sellers with `guildMemberApprovedAt` set but `guildLevel = "NONE"`. Revoke/reinstate forms use `ActionForm` and return `ActionState` errors so stale-state races surface to admins instead of silently no-oping.
- **Admin feature maker** — `admin/verification/page.tsx`: `FeatureMakerButton` client component (`src/components/admin/FeatureMakerButton.tsx`) on Active Guild Member and Guild Master rows. `featureMaker` server action writes through `applySellerStaffFeatureTransition()` / `grainline_seller_staff_feature_transition`, so banned/deleted, vacation-mode, Stripe-disabled, unsupported-account-version, or non-Guild sellers cannot be manually spotlighted. On success it sets `featuredUntil = now + 7 days`, logs `FEATURE_MAKER` to AdminAuditLog, revalidates `/admin/verification` and `/`. `unfeatureMaker` clears `featuredUntil`, logs `UNFEATURE_MAKER`. `SellerProfile.featuredUntil DateTime?` — migration `20260414002700_add_seller_featured_until`.

**Still unbuilt (separate from Phases 1–3):**
- Monogram stamp picker (Phase 1 cosmetic): `guildStampStyle String?` on `SellerProfile`; 4 styles (serif/block/script/ornate); unique wax-seal stamp per Guild Master using shop initials + chosen style

## Similar Items (redesigned 2026-04-15)

- **`GET /api/listings/[id]/similar`** — weighted similarity scoring. Fetches up to 20 candidates via raw SQL, scores each with: tag overlap (3 pts/match), same category (5 pts), price proximity (0-3 pts, closer = more), title word overlap (2 pts/shared word). Returns up to 12 sorted by total score. Wide price range (10%-1000%) to fill section even with few listings. Returns full `ListingCardData` shape (id, title, priceCents, currency, status, listingType, stockQuantity, photoUrl, secondPhotoUrl, seller object). For signed-in viewers, the route resolves the local user and excludes reciprocal blocked seller profiles before running candidate SQL; banned/deleted viewers receive 403.
- **`SimilarItems`** (`src/components/SimilarItems.tsx`) — `"use client"` component; fetches on mount; horizontal scroll row using `ScrollFadeRow` + `ListingCard` (same card style as browse/homepage). Skeleton loading shows 4 placeholder cards. Hides section entirely if 0 results.
- **`SimilarMakers`** (`src/components/SimilarMakers.tsx`) — server component rendered on listing detail pages after `SimilarItems`. Scope comes from the listing maker's stored `metroId` / `cityMetroId` first, then same-state fallback; it must not depend on the viewer's location. Query through `sellerPublicSimilarMakers()` / `grainline_seller_public_similar_makers(text,integer)`, which owns seller visibility, the source-seller exclusion and reciprocal blocks, and keep each card as a single seller link. Guild status is a text pill here, not `GuildBadge`, to avoid nested interactive controls.
- **Listing detail page** — `<SimilarItems listingId={id} />` in "You might also like" section

## Blog System (complete)

### Schema
- **`BlogPost`** — `slug` (unique), `title`, `body`, `excerpt?`, `coverImageUrl?`, `videoUrl?`, `authorId` → `User @relation("BlogPostsAuthored")`, `authorType BlogAuthorType` (`STAFF | MAKER`), `sellerProfileId?` → `SellerProfile` (for Maker posts), `type BlogPostType` (`STANDARD | MAKER_SPOTLIGHT | BEHIND_THE_BUILD | GIFT_GUIDE | WOOD_EDUCATION`), `status BlogPostStatus` (`DRAFT | PUBLISHED | ARCHIVED`), `featuredListingIds String[]`, `tags String[]`, `metaDescription?`, `readingTimeMinutes?`, `publishedAt?`; back-relation `comments BlogComment[]`
- **`BlogComment`** — `postId` → `BlogPost` (`onDelete: Restrict`), `authorId` → `User @relation("BlogCommentsAuthored", onDelete: Restrict)`, `body`, `approved Boolean @default(false)` (moderation required before appearing)
- **`NewsletterSubscriber`** — `email` (unique), `name?`, `subscribedAt`, `active Boolean @default(false)`, `confirmedAt?`, `confirmationTokenHash?`, `confirmationExpiresAt?`, `confirmationSentAt?`. Public signup is double opt-in: pending rows stay inactive until confirmation. Migration: `20260530190000_newsletter_double_opt_in`
- Back-relations: `User.blogPosts`, `User.blogComments`, `SellerProfile.blogPosts`; migration `20260327215946_add_blog_system`

### Utilities (`src/lib/blog.ts`)
- `generateSlug(title)` — lowercase, spaces→hyphens, strips special chars; non-ASCII readable slugs append a stable FNV-64 base36 suffix, and fully non-Latin titles fall back to `post-<hash>`
- `calculateReadingTime(body)` — word count ÷ 200, minimum 1
- `BLOG_TYPE_LABELS` — human-readable labels per `BlogPostType`; `WOOD_EDUCATION` label is "Education"
- `BLOG_TYPE_COLORS` — Tailwind badge color classes per type

### APIs
- `POST /api/newsletter` — creates/updates an inactive pending `NewsletterSubscriber`, sends a confirmation email, no auth required
- `GET /api/newsletter/confirm?token=...` — verifies the pending token and renders a confirmation form only; it must not activate a subscription
- `POST /api/newsletter/confirm?token=...` — activates the pending subscriber, stamps `confirmedAt`, and clears confirmation token fields
- `GET /api/blog` — paginated published posts, filterable by `type` and `tag`
- `GET /api/blog/[slug]/comments` — approved comments only
- `GET /api/blog/[slug]/comments` — returns top-level comments (`parentId: null`) with their approved replies nested under `replies[]`
- `POST /api/blog/[slug]/comments` — auth required; creates comment with `approved: false`; accepts optional `parentId`; depth enforced server-side (level 4+ flattens to level 3 by attaching to parent's parent); sends `BLOG_COMMENT_REPLY` notification to effective parent author (if different from replier), or `NEW_BLOG_COMMENT` to post author for top-level comments

### `BlogComment` self-relation (migration `20260413191812_add_blog_comment_replies`)
- `parentId String?`, `parent BlogComment? @relation("CommentReplies", ..., onDelete: SetNull)`, `replies BlogComment[] @relation("CommentReplies")`; `@@index([parentId])`
- **3-level threading** (updated 2026-04-13): depth enforced server-side only — no additional migration needed. Level 1 (root) → Level 2 (reply) → Level 3 (reply to reply). Attempts to reply at level 4+ flatten to level 3 (POST attaches to the level-2 parent instead). GET returns root comments with 2 levels of nested approved replies via `replies: { include: { replies: { ... } } }`.
- **Avatar priority in comments** (2026-04-13): `api/blog/[slug]/comments/route.ts` maps `avatarUrl = authorSellerAvatarUrl ?? authorImageUrl` per comment/reply/level-3-reply, and `blog/[slug]/page.tsx` and `BlogReplyToggle.tsx` apply the same priority when rendering

### Components
- **`NewsletterSignup`** — client component; email + optional name; success state asks the user to check email for confirmation; client-side email format validation
- **`BlogCopyLinkButton`** — Web Share API with clipboard copy fallback
- **`BlogCommentForm`** — `"use client"`; props: `slug`, `parentId?`, `onCancel?`, `placeholder?`; sends parentId in POST body when provided; success state shows "Close" button when `onCancel` provided; button label: "Post reply" vs "Post comment"
- **`BlogReplyToggle`** (`src/components/BlogReplyToggle.tsx`) — `"use client"`; renders level-2 replies indented with `pl-8 border-l border-neutral-100`; each level-2 reply has its own Reply button (separate `showingReplyId` state) and its level-3 replies at `pl-10 border-l border-neutral-100`; no Reply button on level-3 comments; root Reply button adds level-2 replies; hidden entirely if no replies and not signed in
- **`BlogPostForm`** — full create/edit form: title + slug preview, type select (staff: all types; makers: STANDARD + BEHIND_THE_BUILD only), cover image upload, video URL, **TipTap WYSIWYG body editor** (bold appears bold, headings appear as headings — replaced plain markdown textarea), excerpt (200 char counter), meta description (160 char counter), comma-separated tags, featured listing checkboxes, status select. Blog body stored as markdown (`tiptap-markdown` handles rich text ↔ markdown conversion). Dependencies: `@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/extension-link`, `@tiptap/extension-image`, `@tiptap/pm`, `tiptap-markdown`.
- **`MarkdownToolbar`** (`src/components/MarkdownToolbar.tsx`) — TipTap-based WYSIWYG editor with toolbar buttons: Bold, Italic, Strikethrough, H2, H3, Bullet list, Ordered list, Blockquote, Code block, Link, Image, Horizontal rule. Active state highlighting on toolbar buttons. Hidden `<input name="body">` contains markdown for formData submission. `key={defaultValues.body}` on the component forces TipTap re-initialization when editing a different post. CSS placeholder via `data-placeholder` attribute in globals.css.

### Public pages
- **`/blog`** — gradient hero, type filter tab strip, featured post (large card, first result page 1 only), 12-per-page grid with cover image/badge/excerpt/author/date, pagination, `NewsletterSignup` at bottom; `generateMetadata`. Blog listing page card avatars resolve the post's `sellerProfile` first, then `author.sellerProfile`, then `author.imageUrl`.
- **`/blog/[slug]`** — `generateMetadata` (OG image from `coverImageUrl`); breadcrumb; type badge + reading time + date; author card (Maker name links to `/blog/author/[id--slug]`, with separate "Visit shop" link); full-width cover image; YouTube/Vimeo iframe embed (extracts ID from URL); markdown body rendered via `renderBlogMarkdown()` (`marked` + centralized `sanitize-html` policy); social share (Twitter, Facebook, `BlogCopyLinkButton`); "Featured in this post" listing cards; maker posts show a Follow-the-maker card with `FollowButton` and follower count (hidden for the author), staff posts show `NewsletterSignup`; comment list (approved only) + `BlogCommentForm` for signed-in users; related posts (same type or overlapping tags)
- **`/blog/author/[slug]`** — maker blog author landing page. The route extracts the seller profile id with `extractRouteId()`, uses `sellerPublicBlogAuthor()` plus `publicBlogPostWhere()`, applies signed-in block filtering before permanent canonical redirects, paginates 12 posts per page, and links back to the seller shop.

- **`/security` + `/.well-known/security.txt`** — public vulnerability disclosure page and RFC 9116 metadata. Both are middleware-public, terms-gate-exempt, suspended-account-exempt, and geo-block-exempt so security researchers can reach the contact path. `security.txt` points to `security@thegrainline.com` and `/security`; keep the mailbox routing verified before launch.

### Dashboard
- **`/dashboard/blog`** — author's posts list with type/status badges, edit/archive/view actions. Archive sets `BlogPost.status = ARCHIVED`; do not reintroduce `blogPost.delete()` from this dashboard path because comments are retained moderation/community records.
- **`/dashboard/blog/new`** — create form via `BlogPostForm`; `createBlogPost` server action validates status through `parseCreateBlogStatus()`, generates unique slug (appends `-2`, `-3` etc. on collision), calculates reading time, sets `authorType` and `sellerProfileId`, sets `publishedAt` if PUBLISHED. Public publish moderation checks include title, excerpt, body, and normalized tags. Published maker-post follower fanout must call `fanOutBlogPostToFollowers()`, not an inline `take: 10000` follower query.
- **`/dashboard/blog/[id]/edit`** — pre-filled `BlogPostForm`; `updateBlogPost` server action validates status through `parseUpdateBlogStatus()`, sets `publishedAt` only on the first publish transition and preserves it through draft/archive/re-publish cycles. Follower fanout for `FOLLOWED_MAKER_NEW_BLOG` only runs on that first-ever publish, not on archive/re-publish. Public publish moderation checks include title, excerpt, body, and normalized tags. First-publish follower fanout must call `fanOutBlogPostToFollowers()`, not duplicate the follower query inline.

### Admin (`/admin/blog`)
- Pending comments queue at top with approve/delete actions; all posts list with author, status, pending comment count badge; Blog link in admin sidebar with unapproved comment count badge. Approved comment notifications link to `#comment-{commentId}` and pass `dedupScope: commentId` so multiple approved comments on the same post in the same day do not collide on the notification dedup key. Staff comment deletion must delete those source-specific notifications, with a best-effort fallback for older no-fragment links.

### Integrations
- **Seller profile** (`/seller/[id]`) — "From the Workshop" section: up to 3 most recent published posts by this seller, shown as cards with cover image, type badge, title, excerpt, date
- **Homepage** (`/`) — "Stories from the Workshop" section: 3 most recent published posts, fetched in parallel with other homepage data; "Read more stories →" link to `/blog`
- **Sitemap** — `/blog` index at priority 0.8 daily; all published posts at priority 0.7 weekly with `updatedAt`; capped maker author landing pages at priority 0.6 weekly
- **Header nav** — "Blog" link added to main nav

## Icon Library (complete)

`src/components/icons/index.tsx` — 64 named Feather-style outline SVG icon components (63 original + `Rss` added for Following/Feed nav). All icons accept `className?: string` and `size?: number` (default 20) props. Base SVG attrs: `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `strokeWidth={1.5}`, `strokeLinecap="round"`. **No emoji in structural/navigational UI. Category tiles use SVG icons at `size=28`. Section headings use `.font-display` serif text only — the `Logs` and `Heart` icons were removed from "Fresh from the Workshop" and "Buyer Favorites" headings for a cleaner appearance.**

**Exports** (grouped):
- Shopping/Commerce: `ShoppingBag`, `Tag`, `Gift`
- User/Account: `Heart`, `User`, `Store`
- Messaging: `MessageCircle`, `Bell`
- Status: `CheckCircle`, `XCircle`, `Check`, `X`, `AlertTriangle`, `Info`
- Orders/Shipping: `Package`, `Truck`
- Reviews: `Star`
- Config: `Settings`
- Craft/Tools: `Wrench`, `Hammer`, `Leaf`
- Analytics: `BarChart`
- Web/Globe: `Globe`
- Social brands (simplified outline): `Instagram`, `Facebook`, `Pinterest`, `TikTok`
- Navigation: `ArrowLeft`, `ArrowRight`, `ChevronDown`, `ChevronUp`, `ChevronLeft`, `ChevronRight`, `Menu`
- Actions: `Plus`, `Trash`, `Edit`, `Share`, `Copy`, `Download`, `Upload`
- Visibility: `Eye`, `EyeOff`
- Time/Location: `Clock`, `MapPin`
- Trust/Security: `Shield`
- Search/Filter/View: `Search`, `Filter`, `Grid`, `List`
- Media/Files: `Camera`, `Image`, `Video`, `File`
- Special: `Sparkles`, `Repeat`
- **Category icons**: `Armchair` (Furniture), `Utensils` (Kitchen), `Candle` (Decor), `Toy` (Toys), `TreePine` (Outdoor), `Palette` (Art), `Gem` (Jewelry), `Box` (Storage), `Logs` (available but not used in section headers)
- **Feed**: `Rss`

**Used in:**
- `Header.tsx` — `MessageCircle` (signed-out messages link), `ShoppingBag` (cart), `Rss` (feed link)
- `seller/[id]/page.tsx` — `Instagram`, `Facebook`, `Pinterest`, `TikTok`, `Globe` replacing inline filled SVG paths
- `admin/layout.tsx` — `AlertTriangle` (Orders Needing Review, Cases), `Package` (All Orders), `Shield` (Verification), `Edit` (Blog)
- `dashboard/page.tsx` — `Store` (Create listing), `User` (Shop Profile), `Package` (Shipping & Settings, My Orders), `Tag` (My Sales), `Grid` (Inventory), `MessageCircle` (Messages), `Edit` (My Blog), `Bell` (Notifications), `Sparkles` (Verified Maker badge), `BarChart` (Analytics)

## In-Site Notifications (complete)

### Schema
- **`NotificationType`** enum — 26 values (see enum section above)
- **`Notification`** model — `id`, `userId` → `User`, `type`, `title`, `body`, `link String?`, `read Boolean @default(false)`, `createdAt`; `@@index([userId, read])`

### Helper
`src/lib/notifications.ts` — `createNotification(input, client?)` takes one object and inserts a Notification row; `createNotificationOrThrow` is the variant for callers that retry. All calls must be `await`ed (un-awaited calls may be killed before completion in serverless). The main senders:
- Stripe webhook: `NEW_ORDER` (buyer + seller on order created, both cart and single/buy-now paths), `ORDER_SHIPPED` (buyer on manual mark-shipped), `LOW_STOCK` (seller when purchase drops IN_STOCK qty to 1 or 2 — both cart and single paths)
- Fulfillment API: `ORDER_SHIPPED` (buyer on manual mark-shipped/readiness); buyer receipt confirmation sets shipping orders to `DELIVERED` and ready pickup orders to `PICKED_UP`
- Cases API: `CASE_OPENED` (seller), `CASE_MESSAGE` (other party), `CASE_RESOLVED` (buyer)
- Messages thread (`messages/[id]/page.tsx` `sendMessage` action): `NEW_MESSAGE` (recipient)
- Reviews API: `NEW_REVIEW` (seller)
- Custom order request API: `CUSTOM_ORDER_REQUEST` (seller)
- Custom listing creation: `CUSTOM_ORDER_LINK` (buyer)
- Stock restore/update (`api/listings/[id]/stock/route.ts`): `BACK_IN_STOCK` (subscribers via StockNotification), `LOW_STOCK` (seller when manually setting stock to 1 or 2)
- Maker verification approve/reject: `VERIFICATION_APPROVED` / `VERIFICATION_REJECTED` (seller)
- Favorites (`api/favorites/route.ts` POST): `NEW_FAVORITE` (listing owner) — **note**: `FavoriteButton` uses REST routes (`POST /api/favorites`, `DELETE /api/favorites/[listingId]`), not the `toggleFavorite` server action
- Blog comments API: `NEW_BLOG_COMMENT` (post author)

**Full audit completed 2026-03-28**: All 19 call sites confirmed using DB `User.id` (not Clerk session ID), all awaited, all links verified correct from recipient's perspective. 11 missing `await`s fixed across 9 files in earlier audit pass.

**Auto-mark-as-read**: `messages/[id]/page.tsx` server-side load marks any unread `NEW_MESSAGE` notifications whose `link` contains `/messages/[id]` as read, clearing the bell badge when the conversation is opened.

**Notification copy uses real names** (history from 2026-03-28; do not derive display names from email local-parts, see **Cross-user display-name behavior**): All notification titles/bodies used a name fallback chain. Fixed in 8 files: `api/favorites/route.ts`, `actions/toggleFavorite.ts`, `api/cases/route.ts` (CASE_OPENED), `api/cases/[id]/messages/route.ts` (CASE_MESSAGE), `api/messages/custom-order-request/route.ts` (CUSTOM_ORDER_REQUEST), `api/reviews/route.ts` (NEW_REVIEW), `api/blog/[slug]/comments/route.ts` (NEW_BLOG_COMMENT), `messages/[id]/page.tsx` (NEW_MESSAGE). Two files also had their `me` select expanded to include `name` and `email`: `custom-order-request` and `blog/[slug]/comments`.

**`ensureUser` P2002 fix** (2026-03-28): `src/lib/ensureUser.ts` now catches Prisma `P2002` unique constraint on email update and retries without the email field — fixes favorites (and any other `ensureUser` call) for accounts sharing an email with another DB row (e.g. admin accounts).

### API routes
- `GET /api/notifications` — auth required; returns up to 20 unread + 10 recent read notifications for the signed-in user
- `POST /api/notifications/read-all` and `POST /api/notifications/[id]/read` — auth required; update `read = true`

### Components & pages
- **`NotificationBell`** (`src/components/NotificationBell.tsx`) — `"use client"`; uses adaptive 60s/5min/15min/stop polling as documented in the Scalability Optimizations section; shows `Bell` icon with red badge for unread count; dropdown list of recent notifications with title, body, timestamp, and link; "Mark all read" button; accepts `initialUnreadCount` prop (SSR hint). **Mobile positioning**: `fixed inset-x-4 top-14` on mobile (spans full width with 16px margins); `md:absolute md:right-0 md:top-8` on desktop
- **`/dashboard/notifications`** (`src/app/dashboard/notifications/page.tsx`) — full paginated notification history; "Mark all read" server action; grouped by read/unread; links to relevant pages. The server action uses `markReadRatelimit` before the current-user lookup and ignores banned/deleted accounts locally.
- **`UnreadBadge`** (`src/components/UnreadBadge.tsx`) — small red dot/count badge, reused by `NotificationBell`
- `NotificationBell` rendered in `Header.tsx` inside `<Show when="signed-in">`, replacing the static bell placeholder

## Recently Viewed (complete)

- **`src/lib/recentlyViewed.ts`** — client-side cookie utility (`rv` key, 30-day expiry, max 10 IDs, deduped); `getRecentlyViewed(): string[]` and `addRecentlyViewed(listingId: string): void` using `document.cookie` directly
- **`RecentlyViewedTracker`** (`src/components/RecentlyViewedTracker.tsx`) — `"use client"`, calls `addRecentlyViewed` on mount, renders `null`; added to `listing/[id]/page.tsx` alongside `ListingViewTracker`
- **`GET /api/listings/recently-viewed`** — accepts `?ids=id1,id2,...` (max 10), returns only ACTIVE non-private listings in requested order; fields: `id`, `title`, `priceCents`, `currency`, `photoUrl`, `sellerDisplayName`, `sellerAvatarImageUrl`
- **`RecentlyViewed`** (`src/components/RecentlyViewed.tsx`) — `"use client"`, reads cookie on mount, fetches API, horizontal scrollable row of up to 6 cards (photo, title, price, seller chip), animated skeleton loading, hides if empty
- Added to browse page (`/browse`) in `<Suspense>` below listings grid (removed from homepage in restructure)

## Request Custom Order in Thread (complete)

- **`ThreadCustomOrderButton`** (`src/components/ThreadCustomOrderButton.tsx`) — `"use client"` wrapper around `CustomOrderRequestForm` with amber pill styling (`🎨 Request Custom Order`)
- **`messages/[id]/page.tsx`** — fetches `otherSellerProfile` (`acceptsCustomOrders`) alongside conversation query; renders `ThreadCustomOrderButton` in the thread header next to the other participant's name when `otherSellerProfile.acceptsCustomOrders === true`

## Scroll Animations (complete)

- **`src/hooks/useInView.ts`** — `"use client"` hook using `IntersectionObserver` (threshold 0.08); fires once when element enters viewport then disconnects; returns `{ ref, hasObserved, inView }`
- **`src/components/ScrollSection.tsx`** — `"use client"` wrapper; keeps content visible in SSR/no-JS markup, then applies `opacity-0 translate-y-6 → opacity-100 translate-y-0` with `transition-[opacity,transform] duration-700 ease-out` only after client observation; used for every homepage section below the hero

## Email System (complete)

`src/lib/email.ts` — `render*Email` templates and `send*` helpers with one HTML template in the site's look (2026-12-11): cream `#F7F5F0` page, white rounded card, espresso `#2C1F1A` serif wordmark and headings (Georgia, since mail clients can't load Newsreader), espresso pill buttons with cream text, warm gray `#3D3D3A` body text, and a footer with an unsubscribe link for optional mail or an email-preferences link for always-on mail. `RESEND_API_KEY` guard: logs a warning and skips send if env var is missing — never crashes the app.
Live email link generation must have an explicit `NEXT_PUBLIC_APP_URL`. `resolveEmailAppUrl()` only falls back to `http://localhost:3000` for non-production, non-sending local renders; if `RESEND_API_KEY` and `EMAIL_FROM` are configured or production is running, missing `NEXT_PUBLIC_APP_URL` is an error. External absolute links for checkout, Stripe Connect, admin email, case email, private-message email, review email, unsubscribe flows, and same-app post-mutation redirects must use `APP_BASE_URL` or `EMAIL_APP_URL`; do not reintroduce `https://thegrainline.com` as a hard-coded fallback or request-origin fallback in render or redirect paths.

### Email delivery

Order, first-sale, first-listing, fulfillment, refund, case-resolution, restock, follower-listing, seller-broadcast, and new-message mail is rendered with `render*Email` and queued through `EmailOutbox`. Welcome mail sends directly with an outbox fallback. Do not call the unused `send*` wrappers (`sendOrderConfirmedBuyer`, `sendOrderConfirmedSeller`, `sendFirstSaleCongrats`, `sendFirstListingCongrats`, `sendOrderShipped`, `sendReadyForPickup`, `sendOrderDelivered`, `sendCaseResolved`, `sendBackInStock`, `sendRefundIssued`, `sendWelcomeBuyer`, `sendWelcomeSeller`, `sendNewListingFromFollowedMakerEmail`, `sendNewMessageEmail`) from routes; a direct call bypasses outbox dedup, retry and quota.

Direct `send*` callers today: `sendCaseOpened`, `sendCaseMessage`, `sendCustomOrderRequest`, `sendCustomOrderReady`, `sendNewReviewEmail`, `sendNewsletterConfirmationEmail`, `sendVerificationApproved`, `sendVerificationRejected`, and the Guild warning and revocation mails.

**Always-on transactional:** order confirmation, shipped, ready for pickup, case opened, case message, case resolved, refund.

**Optional notification/community:** custom order request and ready, back in stock, verification, followed-maker listing, seller broadcast, new message, new review.

**Lifecycle:** welcome buyer and seller, first listing, first sale.

Case email: Case opened (with a buyer acknowledgement) and Case messages go through the outbox via `caseEmail.ts`. Mark-resolved, escalation, auto-close and the maker's copy of a staff decision use `sendCaseUpdateEmail`. All are always on (C-1897).

### Email/audit behavior future agents must preserve

- New-message email notifications must call `grainline_conversation_enqueue_message_email` inside the same transaction as `grainline_message_send_ordinary`. That authority binds the exact Message, enqueues the optional `new_message` outbox row, and advances `Conversation.lastMessageEmailSentAt` only when a durable job exists. Delivery starts only after commit and remains recoverable by the scheduled worker; do not split the throttle and enqueue into separate calls.
- Admin email audit logs must not store raw recipient email addresses in `AdminAuditLog.targetId`. Use the recipient `userId` when present; otherwise store only a hashed `email:${hashEmailForTelemetry(...)}` target.
- Live Resend sends must include `replyTo`. Optional notification/community sends must also include `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`; if `UNSUBSCRIBE_SECRET`/`EMAIL_UNSUBSCRIBE_SECRET` cannot produce their tokenized one-click URL, `send()` skips or throws. Always-on transactional sends omit one-click headers so mail clients cannot present an action that promises to disable required order, case, or refund delivery.
- Custom/admin-rendered email HTML that is sent through `sendRenderedEmail()` must use `UNSUBSCRIBE_HREF_PLACEHOLDER` from `src/lib/email.ts` for its visible footer destination. Do not hard-code `/unsubscribe`; the send helper replaces only that placeholder with a recipient-specific one-click URL and `Unsubscribe` label for optional mail, or `/account/settings` and `Email preferences` for always-on/uncategorized mail.
- Privacy-sensitive email notifications should link back to Grainline instead of copying user-authored free text into inboxes. Keep case descriptions, case messages, private message previews, custom-order descriptions, and review comments out of email bodies; show order/context IDs and CTA links instead.

### Accessibility behavior future agents must preserve

- Interactive state controls need machine-readable state, not only visible text. `FollowButton` uses `aria-pressed`, unread badges expose an unread-message label while hiding the bare number from AT, compact `GuildBadge` buttons keep `aria-label={label}`, and admin email fields have explicit `htmlFor`/`id` labels plus `role="status"` send feedback.
- Form controls need programmatic labels, not placeholder-only instructions. Blog comments, review composition, shipping rate choices, browse filters, listing-type toggles, and variant option/price rows all use `htmlFor`/`id`, `fieldset`/`legend`, or radio-group ARIA as appropriate.
- Autocomplete and compact icon controls need explicit semantics. `AddressAutocomplete` follows the combobox/listbox/option pattern with arrow-key selection, PDF links include SR-only "opens in a new tab" copy, decorative close/scroll glyphs are `aria-hidden`, and small favorite buttons keep at least a `p-2.5` target.
- Do not use ARIA `role="menu"` unless arrow-key menu behavior is implemented. Plain account popovers should stay plain links/buttons. Rating sliders (`StarInput`) must be keyboard-operable with Arrow/Home/End and expose `aria-valuetext`.
- Character counters must connect the input/textarea to the live counter via `aria-describedby`, and the counter must use `aria-live="polite"` so remaining-length feedback is announced without noisy interruption. Listing photo alt-text modals need explicit textarea labels, attachment links that open new tabs need SR-only "in a new tab" copy, geolocation failure messages in map/filter controls need `role="alert"`, and read-only visual star ratings need `role="img"` plus an "X.X out of 5 stars" label while the decorative glyph layers stay `aria-hidden`.

**Emails are live once `RESEND_API_KEY` + `EMAIL_FROM` env vars are set and the sending domain is verified in Resend.**

### Email Notification Preferences (complete — 2026-04-01)

`shouldSendEmail(userId, prefKey)` in `src/lib/notifications.ts` — centralized preference check before all non-transactional email sends.
- **Default ON**: sends unless user sets `prefs[key] = false`
- **Default OFF** (`EMAIL_SELLER_BROADCAST`): only sends if `prefs[key] = true`
- Unsupported/no-sender `EMAIL_*` keys are not valid preference keys. Do not preserve hidden compatibility keys unless a sender path exists and is gated.

All optional email sends are wrapped with `shouldSendEmail`. Order/new-sale, shipping/pickup/delivery, case opened/message/resolved, and refund emails are always-on transactional mail. `isEmailNotificationEnabled()` must return true for their legacy preference keys, `userEmailDeliveryRecipient()` must map those keys to `NULL` before the database recipient function, and the preferences API must reject attempts to disable them. This central boundary makes historical `false` values ineffective without a data backfill. Welcome/lifecycle emails are also not user-preference gated.

## Clerk User Sync Webhook (complete)

`src/app/api/clerk/webhook/route.ts` — verifies svix signature, handles `user.created`, `user.updated` and `user.deleted` events, upserts `User` record via `ensureUserByClerkId`, and sends the welcome email on `user.created`. Route added to public matcher in `src/middleware.ts`.

**`User.imageUrl` sync**: `imageUrl: image_url ?? null` is passed to `ensureUserByClerkId` before the event-type branch, so `User.imageUrl` stays in sync with Clerk's `image_url` for **both** `user.created` and `user.updated` events. No separate sync logic needed — this is already handled.

**Deployment steps still required:**
1. Add `CLERK_WEBHOOK_SECRET` to Vercel environment variables
2. Clerk Dashboard → **Production** → Developers → Webhooks → Add Endpoint → `https://thegrainline.com/api/clerk/webhook` → events: `user.created`, `user.updated`, `user.deleted` → copy Signing Secret → paste as `CLERK_WEBHOOK_SECRET`

## MobileFilterBar (complete — 2026-04-13)

**Problem**: Making the filter button `sticky` inside the browse page's flex container failed in iOS Safari because listing cards use `rounded-2xl overflow-hidden`, which creates new stacking contexts that render over `position: sticky` elements in the same container.

**Fix**: Extracted all mobile filter UI into a new `src/components/MobileFilterBar.tsx` component, positioned as a **sibling** of the listings flex container (not inside it), so listing card stacking contexts cannot interfere.

- `sticky top-0 z-30 bg-[#F7F5F0] border-b` — always visible at top of viewport on mobile
- Bottom sheet uses `createPortal(sheet, document.body)` to escape all ancestor stacking contexts
- `mounted` state guards `createPortal` against SSR/hydration mismatch
- Accepts `popularTags: string[]` prop; duplicates all form state from `FilterSidebar`
- `md:hidden` on the sticky bar; sheet also has `md:hidden` — desktop unaffected
- **Sort button** added next to Filter button — opens separate small sort-only sheet via `createPortal`; label shows current sort (e.g. "Sort: Newest"); options navigate to `/browse?sort=...` preserving all other params; sort still present inside main Filters sheet too
- **Sheets** (updated 2026-10-27): `max-h-[85dvh]` (filters) and `max-h-[50dvh]` (sort) auto-size to content. Backdrops are `z-[60]` and sheets `z-[61]`, above the site header (`z-[50]`), so the header is dimmed and can't be tapped while a sheet is open. There is no drag handle. Apply/Reset sit in a footer pinned below the scroll area, padded for the iPhone home indicator; Apply submits through `form={filterFormId}`.
- **Sticky wrapper uses `top-[2px]` + `pt-3`** to prevent button outline clip — pulls bar 2px below viewport top; buttons have `mt-[2px]` for additional inset
- **Header stacking context raised to `z-[50]`** (was `z-30`) — the `<header>` element itself creates a CSS stacking context; because the drawer backdrop and panel are children of that context, raising the header's z-index is the only way to make them paint above sticky elements (which are z-30 in the root context). Backdrop raised to `z-[1000]`, panel to `z-[1001]` within the header's stacking context.

**FilterSidebar changes**: Removed mobile button block, mobile sheet, `mobileOpen` state, Escape key effect, body scroll lock effect, and `activeFilterCount`. Desktop `<aside>` unchanged.

**Applied to**: `src/app/browse/page.tsx` — `<MobileFilterBar popularTags={popularTags} />` inserted before the flex container in both the main render and the no-results early return. Metro browse pages not applicable (no FilterSidebar).

## Mobile Audit Round 2 (complete)

Second mobile fix pass (2026-03-29). Zero TypeScript errors.

### FilterSidebar (`src/components/FilterSidebar.tsx`)
- **Apply button fixed** — removed `onClick={() => setMobileOpen(false)}` from the submit button; the premature state update was unmounting the form before the browser could process the `method="get"` submission. Sheet now closes via the existing `searchParams` useEffect when the URL updates after navigation.
- Reset link's `onClick` also removed for the same reason.

### Header (`src/components/Header.tsx`)
- **Logo tap target** — added `flex items-center min-h-[44px]` to the logo `<Link>` for a proper 44px touch target on mobile.
- **Messages drawer row fixed** — the "Messages" text span was not navigable (only the `MessageIconLink` icon was a link). Restructured: `MessageIconLink` (icon + unread badge) stays as the icon, a sibling `<Link href="/messages">` covers the text label. Both elements are now independently navigable.

### Notifications API (`src/app/api/notifications/route.ts`)
- **Auto-cleanup moved to cron** — notification polling no longer performs cleanup writes. `GET /api/cron/notification-prune` deletes read notifications older than 90 days and unread notifications older than 365 days in bounded SQL chunks; account deletion still removes the account's notifications.

### Dashboard listings (`src/app/dashboard/page.tsx`)
- "My Listings" section: `flex overflow-x-auto snap-x snap-mandatory` on mobile → `sm:grid sm:grid-cols-2 lg:grid-cols-3` on desktop. Each card gets `min-w-[220px] flex-none snap-start sm:min-w-0`.
- **Preview → link**: shown next to Edit for DRAFT, HIDDEN, and PENDING_REVIEW listings; links to `/listing/[id]?preview=1` in a new tab

### Seller profile (`src/app/seller/[id]/page.tsx`)
- **Featured Work**, **All Listings**, and **From the Workshop** (blog posts) sections all converted to the same pattern: horizontal scroll row on mobile (`flex overflow-x-auto snap-x snap-mandatory pb-4`), grid on tablet/desktop (`sm:grid` or `md:grid`). Min-width per card: 200–220px.

### Message interface
- **`src/components/MessageComposer.tsx`** — a bar pinned to the bottom of the white thread pane (`border-t border-stone-200/70 bg-white`), with `[padding-bottom:calc(0.75rem+env(safe-area-inset-bottom))]` for iPhone home-bar clearance. The field sits in a cream pill (`rounded-[1.4rem] bg-[#F7F5F0] ring-1 ring-stone-200`) that shows focus with `focus-within:ring-stone-400`; like the search bars, the borderless textarea opts out of the sitewide field-focus treatment, so do not add per-field `focus:border-*` or `focus:ring-*`. Send is a round espresso icon button with `aria-label="Send message"`. Enter sends (blocked while a send is pending), Shift+Enter adds a line, and only the text that was sent is cleared on success. Messages are capped at 2,000 characters with a live counter, and the server action refuses longer ones instead of cutting them.
- **`src/components/ThreadMessages.tsx`** — message bubble max-width changed to `max-w-[85%] sm:max-w-[70%]`. Added `pb-4` to inner `<ul>`. **Scroll fix**: thread auto-scrolls to latest messages on load using direct `boxRef.current.scrollTop = scrollHeight` (not `scrollIntoView`, which scrolled the whole page). `requestAnimationFrame` wraps scroll calls to ensure DOM has settled. **Thread avatars**: other participant's 32px avatar shown to the left of their messages, bottom-aligned (`flex items-end gap-2`). Only the last consecutive message in a run from that person gets the avatar; earlier messages in the run get an invisible `w-8` spacer. System messages (`commission_interest_card`, `custom_order_request`, `custom_order_link`, `isSystemMessage: true`) never get an avatar.
- **`src/app/messages/[id]/page.tsx`** — reduced padding: `p-4 sm:p-8`, `space-y-4 sm:space-y-6`. **Thread header restructured into two rows for mobile**: Row 1 has `← Inbox` back link + participant avatar + name. Row 2 (indented, `flex-wrap`) has action buttons (Request Custom Order, Archive/Unarchive). Archive button changed from `rounded-full` to `rounded-md`. Listing reference card changed from `rounded-xl` to `rounded-lg`.
- **`src/app/messages/page.tsx`** — conversation list timestamp hidden on mobile (`hidden sm:block`).

## Mobile Audit (complete)

Full responsive audit and fix pass across all key pages (2026-03-29). Zero TypeScript errors.

### Header (`src/components/Header.tsx`)
- Mobile (< `md`): shows logo + cart icon + hamburger only
- Hamburger opens a menu (now a floating `w-64` card; see **Mobile drawer** and **Mobile menu popover behavior**): search bar (home/browse only), Browse, Blog, Messages (with `MessageIconLink` unread badge), Notifications link (with count fetched in Header state), Cart with count, Dashboard, Admin (role-gated), `UserButton` at bottom
- Drawer closes on Escape, backdrop click, or navigation (`pathname`/`searchParams` effect)
- Body scroll locked while drawer open

### Filter Sidebar (`src/components/FilterSidebar.tsx`)
- Mobile: sidebar hidden; sticky "Filters (N)" button with `Filter` icon and active-filter count badge
- Clicking opens bottom sheet (`animate-slide-up`, `max-h-[85vh]`, drag handle, Apply/Close buttons)
- Active filter count computed from all current URL params
- Desktop: sidebar unchanged

### Browse page (`src/app/browse/page.tsx`)
- Both main and no-results layouts changed from `flex` row to `flex flex-col md:flex-row` so the filter button stacks above listings on mobile

### Admin panel (`src/app/admin/layout.tsx` + `src/components/AdminMobileNav.tsx`)
- Mobile: sidebar hidden; new `AdminMobileNav` client component renders a horizontal scrollable tab strip above content
- Tabs: Orders, Cases, Flagged, Verify, Blog — active tab highlighted via `usePathname`; amber badge dots for counts
- Layout changed to `flex-col md:flex-row`; content padding `p-4 md:p-8`

### Dashboard nav (`src/app/dashboard/page.tsx`)
- Button container: `grid grid-cols-2 sm:flex sm:flex-wrap`
- Each button: `flex-col sm:flex-row`, larger icon (20px) on mobile, smaller (16px) on desktop, `min-h-[56px]` on mobile for 44px+ tap targets

### Listing detail (`src/app/listing/[id]/page.tsx`)
- Price: bumped to `text-2xl font-semibold`
- Buy buttons: own row, `w-full` on mobile with `py-3 min-h-[44px]`, `sm:w-auto` on desktop
- Additional photo thumbnails: `flex overflow-x-auto snap-x snap-mandatory` on mobile → `sm:grid sm:grid-cols-4` on desktop

### globals.css (`src/app/globals.css`)
- `text-size-adjust: 100%; font-size: max(16px, 1em)` on all `input`, `textarea`, `select` — prevents iOS auto-zoom on focus
- `@keyframes slide-in-right` → `.animate-slide-in-right` for header drawer
- `@keyframes slide-up` → `.animate-slide-up` for filter bottom sheet

## Listing Card Design (complete)

All listing cards share a consistent sharp-edged design:
- **No rounded corners** — `rounded-xl` / `rounded-lg` removed from card containers and list-view thumbnails
- **Light gray border** — `border border-neutral-200` (not plain `border` which renders as black/dark in some Tailwind configs)
- **Warm gray info section** — title/price/seller row has `bg-stone-50` background to visually separate from the photo

Applied in:
- `src/app/browse/page.tsx` — `GridCard` (container + info/seller divs), `ListCard` (container + thumbnail), no-results featured items
- `src/app/page.tsx` — Fresh from the Workshop + Buyer Favorites horizontal scroll cards; blog post cards
- `src/components/SimilarItems.tsx` — card list items + skeleton placeholders

## FavoriteButton Coverage (complete)

`FavoriteButton` is present on every listing card surface. Sign-out is handled: clicking while unauthenticated receives a 401 and redirects to `/sign-in?redirect_url=<current-path>`.

| Surface | File | `initialSaved` source |
|---|---|---|
| Browse grid + list | `src/app/browse/page.tsx` | `savedSet` (server query) |
| Homepage Fresh / Buyer Favorites | `src/app/page.tsx` | `saved` Set (server query) |
| Seller profile — Featured Work | `src/app/seller/[id]/page.tsx` | `savedSet` (server query via `meId`, using the union of preview listings and seller-curated featured listings) |
| Seller profile — All Listings | `src/app/seller/[id]/page.tsx` | `savedSet` (server query via `meId`) |
| Similar Items | `src/components/SimilarItems.tsx` | `false` (client component, no server query) |

Card containers use `<div className="relative">` wrapping the photo Link; `FavoriteButton` sits outside the Link to avoid nested-interactive-element violation. The button's own `absolute right-3 top-3 z-10` handles positioning.

## Seller Shop Page (complete)

`/seller/[id]/shop` — dedicated paginated listing grid for a seller's shop. Deployed 2026-03-29.

- **Files**: `src/app/seller/[id]/shop/page.tsx` (server component), `src/app/seller/[id]/shop/SortSelect.tsx` ("use client" dropdown)
- **URL params**: `?category=` (filter by Category enum), `?sort=newest|price_asc|price_desc|popular`, `?page=` (1-based, 20/page)
- **Category tabs** — "All" + one pill per category the seller actually has ACTIVE listings in (via `groupBy`); active tab is filled espresso (`bg-[#2C1F1A] text-white`); horizontal scroll on mobile
- **Sort dropdown** (`SortSelect.tsx`) — client component; on change, pushes new URL preserving current category; options: Newest / Price: Low to High / Price: High to Low / Most Popular
- **Grid** — `grid-cols-2 md:grid-cols-3 lg:grid-cols-4`; cards: `border border-neutral-200`, `bg-stone-50` info section, `FavoriteButton` with `savedSet` server query
- **Pagination** — Prev / `Page X of Y` / Next links; only shown when `totalPages > 1`
- **Empty state** — category-aware message when no listings match
- **Header bar** — seller avatar + name + "← Back to profile" link + Verified Maker badge
- **`generateMetadata`** — canonical URL, title, description
- **Entry points**:
  - `src/app/seller/[id]/page.tsx` All Listings section: shows first 8, "See all N pieces →" link in header; "See all N pieces →" button below when >8
  - `src/app/dashboard/page.tsx` My Listings section: "View My Shop →" link next to heading
- **Sitemap** — seller profiles now use `flatMap` to emit both `/seller/[id]` and `/seller/[id]/shop` at priority 0.6 monthly
- **FavoriteButton** covered: `savedSet` server query for signed-in users; `initialSaved={false}` fallback for signed-out (401 → redirect)
- **Owner view** (2026-04-13): `isOwner = userId === seller.user.clerkId`; seller query includes `user: { select: { clerkId: true } }`. Owner sees ALL listings regardless of status + chargesEnabled; buyers see ACTIVE + chargesEnabled only (unchanged). Category tabs for owner show categories from all statuses. Each owner-view card shows a status badge below (Draft=gray, Hidden=gray, Under Review=amber, Sold=neutral, Sold Out=neutral) and an "Edit →" link to `/dashboard/listings/[id]/edit`.
- **Owner status filter tabs** (2026-04-13): second row of smaller tabs below category tabs, shown to owner only; tabs: All / Active / Draft / Hidden / Sold Out / Sold / Under Review; `?status=` URL param; status AND'd with category in where clause; category groupBy also filtered by status; empty states have "Create listing →" and "View all listings" links per status
- **`ShopListingActions`** (`src/app/seller/[id]/shop/ShopListingActions.tsx`) — `"use client"` with `useTransition` + inline toast; Publish (DRAFT/HIDDEN → `publishListingAction`, toasts "Published!" or "Sent for review."), Hide (ACTIVE → HIDDEN), Unhide (HIDDEN → ACTIVE, notifies followers; blocked for REJECTED), Resubmit for Review (REJECTED → `publishListingAction`), Mark sold (ACTIVE → SOLD), Withdraw (PENDING_REVIEW → DRAFT), Delete (all except PENDING_REVIEW), Edit link hidden while PENDING_REVIEW owns the review state
- **`src/app/seller/[id]/shop/actions.ts`** — server actions: `hideListingAction`, `unhideListingAction`, `markSoldAction`, `markAvailableAction`, `deleteListingAction`, `withdrawListingReviewAction`, `publishListingAction`; all verify ownership via `getOwnedListing`; `syncThreshold` mirrors dashboard Guild Member tracking; `publishListingAction` runs `reviewListingWithAI` + `logAdminAction` identically to new listing creation flow; returns `{ status: "ACTIVE" | "PENDING_REVIEW" } | { error: string }` — returns `{ error }` instead of throwing on chargesEnabled failure because Next.js server actions mask thrown error messages in production. Client checks `"error" in result` before checking `result.status`.

## Security Audit (complete — 2026-03-30)

Full audit of all 51 API routes. 49/51 already secure; 2 vulnerabilities fixed and deployed.

### Fixes applied

**`/api/shipping/quote` (POST)** — Added `auth()` + cart ownership verification
- Previously: no authentication required; cart looked up by opaque UUID with no ownership check
- Fix: `auth()` returns 401 for unauthenticated callers; in cart mode, added `if (cart.userId !== me.id) return 403`
- Risk mitigated: unauthenticated Shippo API abuse (cost), and theoretically reading another user's cart-linked data

**`/api/checkout` (POST)** — Added three missing guards on the legacy direct-checkout route
- `listing.status !== "ACTIVE"` → 400 (blocked buying drafts, sold, hidden listings)
- `listing.isPrivate && listing.reservedForUserId !== me.id` → 400 (private/reserved listings only for intended buyer)
- `listing.seller.userId === me.id` → 400 (blocked self-purchase, a Stripe ToS violation and fraud vector)
- Note: the main cart checkout routes (`/api/cart/checkout`, `/api/cart/checkout/single`) already had these checks

### Security posture

Launch status lives only in `docs/launch-checklist.md` and `docs/deferred-launch-backlog.md`. A control counts as done only with a dated retained artifact.

### Remaining security improvements (not urgent)

- **Rate limiting** — ✅ Complete — `@upstash/ratelimit` with sliding windows across checkout, cart, messages, reviews, listing mutations, uploads, admin actions, cases, shipping, newsletter, and other mutation paths.
- **Security headers** — ✅ Complete — CSP, HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, COOP, and CORP are configured in `next.config.ts`.
- **Input validation** — ✅ Broad coverage — API request bodies use Zod schemas on audited mutation routes; keep this as a checklist item for any new route.

## Logo & Branding (complete)

- **`public/logo.svg`** — original designer SVG; cream fill `#F2E6D8`; kept unmodified as source
- **`public/logo-espresso.svg`** — production logo with `fill="#2C1F1A"` (espresso) baked directly into the SVG path; no CSS filter needed. Created via `sed` from `logo.svg`. CSS filter approach abandoned — unreliable across browsers/contexts.
- **`public/logo-mark.svg`** — grain lines swoosh mark only (4 curved fanning paths, `fill="currentColor"`); for use in Guild Master wax seal badge and other compact branding contexts
- **Espresso brand color**: `#2C1F1A` — used on logos (`logo-espresso.svg`), hero primary CTA (`bg-[#2C1F1A]`), and hero secondary CTA border/text. Hover variant: `#3A2A24`. Applied only to brand moments (logos, hero CTAs); body text and UI elements remain neutral-900.
- **Header** (`src/components/Header.tsx`): desktop logo `h-8`, mobile logo `h-7`, hamburger drawer logo `h-7` — all use `src="/logo-espresso.svg"` with no filter
- **Footer** (`src/app/layout.tsx`): `h-5` logo using `logo-espresso.svg` with `opacity-40` Tailwind class
- **Hero CTAs** (`src/app/page.tsx`): primary "Browse the Workshop" — `bg-[#2C1F1A] hover:bg-[#3A2A24] text-white rounded-full`; secondary "Find Makers Near You" — `border-2 border-[#2C1F1A] bg-transparent text-[#2C1F1A] hover:bg-[#2C1F1A] hover:text-white rounded-full`

## Rate Limiting (complete)

`src/lib/ratelimit.ts` — Upstash Redis sliding-window rate limiters via `@upstash/ratelimit`. `src/lib/ratelimit.ts` is the only inventory of limits. Mutations and database-backed public reads use `safeRateLimit`. Only view, click and health telemetry use `safeRateLimitOpen`.

**Upstash database**: `major-toad-67912.upstash.io`
**Required env vars**: `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (set in Vercel production + preview + development + `.env.local`)

IP-keyed routes use `getIP(request)` (reads `x-forwarded-for`, falls back to `127.0.0.1`). User-keyed routes use Clerk `userId` or local user ids directly at the route boundary. `safeRateLimit()` / `safeRateLimitOpen()` hash every provider key before calling Upstash, so Upstash receives deterministic hashed request identifiers rather than raw IPs or raw user ids. All return HTTP 429 on limit exceeded.

### Redis failover strategy

All `.limit()` calls are wrapped in one of two helpers from `src/lib/ratelimit.ts` — never the raw `.limit()` method directly:

- **`safeRateLimit(limiter, key)`** — **fail closed**: if Redis is unavailable, the request is rejected (returns `{ success: false }`). Used for all state-mutating routes where abuse has real cost, plus public search/list reads that hit Prisma or raw SQL: checkout, reviews, favorites, blog save, follow/unfollow, commission create/interest, broadcast, listing creation, messages stream, newsletter signup, account feed, blog/search APIs, global search suggestions, recently viewed, and public commission reads.
- **`safeRateLimitOpen(limiter, key)`** — **fail open**: if Redis is unavailable, the request is allowed through. Used only for non-critical telemetry/diagnostic paths where outage should not remove access: view tracking (both global IP limiter and per-IP+listing dedup), click tracking, seller profile view dedup, and health diagnostics. `/api/csp-report` is fail-closed. Public support and legal data requests use fail-closed `safeRateLimit()` because they create durable support rows and outbound email.
- `src/lib/ratelimitPolicy.ts` owns the pure fail-open/fail-closed fallback behavior for those helpers and has direct regression coverage. Do not inline separate Redis-error behavior in route code.

**Server-action rate-limit behavior** (2026-05-14): seller profile, shop settings, onboarding step, FAQ, profile-media, and featured-listing server actions use `sellerProfileRatelimit` before seller/profile DB work. Dashboard notification "mark all read" uses `markReadRatelimit` before the current-user lookup and locally ignores banned/deleted accounts. Do not rely on middleware alone for these forged server-action POST surfaces.

**Server-action mutation sweep** (2026-05-18): blocked-user unblocks, dashboard blog deletes, custom-listing creation, listing edit saves, and dashboard Guild applications run fail-closed rate limits before current-user, seller, conversation, ownership, metrics, or high-cost form work. Guardrail coverage lives in `tests/server-action-rate-limit-sweep.test.mjs`.

**Admin server-action rate-limit behavior** (2026-05-18): admin order/support/blog/broadcast/verification server actions run `adminActionRatelimit` before the local admin `prisma.user.findUnique()` lookup. Middleware and Admin PIN still remain the primary entry gates, but high-privilege server actions must keep this local cost-control layer.

## Seller Onboarding Flow (complete)

A 5-step guided wizard at `/dashboard/onboarding` that walks new makers through shop setup.

### Schema additions (migration `20260330222832_seller_onboarding`)
- **`SellerProfile.onboardingStep Int @default(0)`** — tracks the wizard step the seller is on (0–5)
- **`SellerProfile.onboardingComplete Boolean @default(false)`** — when `true`, the wizard is skipped; all existing sellers were backfilled to `true` in the migration

### Auto-redirect
`src/app/dashboard/page.tsx` fetches `onboardingComplete` and renders a dismissible "Finish setup to start selling" banner when `!onboardingComplete`. Incomplete sellers keep read/draft access to the workshop dashboard and listing/shop/profile setup surfaces; public publishing and paid-order flows remain gated by `chargesEnabled`.

### Onboarding page (`/dashboard/onboarding`)
Server component (`src/app/dashboard/onboarding/page.tsx`) — calls `ensureSeller()`, queries full seller fields, redirects back to `/dashboard` if already complete, then renders `<OnboardingWizard>` with props.

### Wizard steps
- **Step 0 — Welcome**: greeting with maker name, "Get Started →" button
- **Step 1 — Your Profile (20%)**: display name, tagline, bio, avatar upload (uses `ProfileAvatarUploader`)
- **Step 2 — Your Shop (40%)**: city, state, years in business, return policy, shipping policy, accepts custom orders toggle
- **Step 3 — Get Paid (60%)**: Stripe Connect button (green checkmark if already connected); "Connect Stripe →" calls `/api/stripe/connect/create` with `{ returnUrl: "/dashboard/onboarding?stripe_return=1" }` so the wizard refreshes Stripe account status after the external redirect
- **Step 4 — Your First Listing (80%)**: "Create a Listing →" link to `/dashboard/listings/new`; shows green checkmark if listings already exist
- **Step 5 — Done! (100%)**: checklist summary of completed vs skipped steps; if Stripe is still incomplete, "Connect Stripe Payouts →" re-runs `/api/stripe/connect/create` with `{ returnUrl: "/dashboard/onboarding?stripe_return=1" }`; "Go to My Dashboard →" stays disabled until `chargesEnabled` and calls `completeOnboarding()` only after the server invariant can pass

### Files
- `src/app/dashboard/onboarding/actions.ts` — `saveStep1`, `saveStep2`, `advanceStep(targetStep)`, `completeOnboarding`
- `src/app/dashboard/onboarding/OnboardingWizard.tsx` — `"use client"` wizard; local `step` state starts at `initialStep`; each step uses `onSubmit` handlers calling server actions
- `src/app/dashboard/onboarding/page.tsx` — server component wrapper

Onboarding action mutations share `sellerProfileRatelimit` with `/dashboard/profile` and `/dashboard/seller` before loading the seller row. Rate-limit failures must return the explicit "Too many profile updates" message instead of the generic save failure copy.

### Stripe connect route update
`POST /api/stripe/connect/create` now accepts optional `{ returnUrl: "/path" }` in the request body (relative paths only for security). Falls back to `/dashboard/seller?onboarded=1` if not provided.

### Progress persistence
Each "Save & Continue" or "Skip" calls `advanceStep(n)` which writes `onboardingStep` to the DB. If the seller navigates away and returns to `/dashboard/onboarding`, they resume at their saved step.

## Sentry Error Tracking (complete)

Installed via Sentry wizard. Session replay disabled (bundle size trade-off).

### Files created by wizard
- `sentry.server.config.ts` — Node.js server-side Sentry init
- `sentry.edge.config.ts` — Edge runtime Sentry init
- `src/instrumentation.ts` — Next.js instrumentation hook (imports server/edge configs)
- `src/instrumentation-client.ts` — browser-side Sentry init (Next.js client instrumentation hook)
- `src/app/global-error.tsx` — top-level error boundary that reports to Sentry

### Features enabled
- Error tracking (unhandled exceptions + manual `Sentry.captureException`)
- Tracing / performance monitoring
- Logs integration
- `src/lib/sentryFilter.ts` owns the Sentry privacy scrubber. It drops noisy
  browser/network failures before upload, strips raw emails and tokenized query
  params from request URLs, breadcrumbs, top-level `event.message`,
  `event.transaction`, and `event.exception.values[*].value`, and recursively
  scrubs `extra`, `contexts`, `tags`, and exception stack-frame vars. Retained
  request header values must also be scrubbed for tokenized URLs, and IP-bearing
  forwarding headers must be redacted. Do not add
  raw emails, addresses, message bodies, checkout session IDs, Stripe client
  secrets, or unsubscribe/signature tokens to Sentry payloads. The scrubber may
  preserve `emailHash` only when the value matches `sha256:<24 hex>`; malformed
  hash values and raw `email` fields must still redact.

### Environment variables
- `NEXT_PUBLIC_SENTRY_DSN` — public DSN, set in Vercel
- `SENTRY_AUTH_TOKEN` — build-time source map upload token, set in Vercel
- `.env.sentry-build-plugin` — local auth token file (gitignored)

### Tooling
- Sentry MCP configured for Claude Code and VS Code — enables AI-assisted error investigation directly from the Sentry dashboard

## Legal Pages (complete — updated 2026-04-01)

`/terms` and `/privacy` — both server components, publicly accessible (added to middleware public matcher), linked in site footer (`src/app/layout.tsx`). Both display a red **DRAFT — Under Attorney Review** banner. Both have a Table of Contents with anchor links and are mobile responsive / print-friendly.

### Terms of Service (`/terms`) — 33 sections, 60+ subsections

Comprehensive legal update deployed 2026-04-01 (commit 6537bf6). 426 insertions across both files. 40+ changes covering payment infrastructure, federal compliance, consumer protection, product safety, and general provisions.

**Section 4 — Maker Terms (25 subsections):**
- 4.4 — AI review acknowledgment (review ≠ verification of claims/safety/accuracy)
- 4.5 — Fee grandfathering (changes apply only to orders placed after effective date)
- 4.15 — Content license expanded to cover paid advertising, social media, email campaigns, third-party marketing
- 4.18 — Product liability: insurance required for Toys/Kitchen categories, recommended for all others; CPSIA compliance for children's products; food-safe finish disclosure for Kitchen; Prop 65 warnings for California shipments; recall notification obligation
- 4.19 — Public profile data disclosure
- 4.20 — Makers Map location handling
- 4.21 — IP warranty (no infringement of patents/copyrights/trademarks/trade secrets/rights of publicity; likeness consent for identifiable persons)
- 4.22 — Identity verification (Grainline's right to verify via third-party services, public records, or document requests)
- 4.23 — Business licenses and compliance (seller's responsibility for all permits/registrations)
- 4.24 — Listing content requirements (original photography only; FTC Made in USA Labeling Rule compliance)
- 4.25 — Seller warranties (Magnuson-Moss Warranty Act compliance for any written warranty)

**Section 5 — Buyer Terms:**
- 5.6 — FCBA-compliant chargeback language (softened from "must use Case System first" to "agree to attempt resolution"; explicit FCBA rights acknowledgment)
- 5.8 — Chargeback Rights (new — explicit FCBA and state consumer protection law acknowledgment)

**Section 6 — Payments:**
- 6.3 — Payout timing defers to Stripe's schedule (not Grainline's guarantee)
- 6.5 — Tax disclaimer (no accuracy guarantee; not liable for underpayment/overpayment)
- 6.8 — Payment Collection Agent (Grainline as limited agent via Stripe Connect; buyer payment to Stripe = payment to Maker; no fiduciary relationship)
- 6.9 — Payment Reserves and Holds (right to delay/hold payouts for risk, fraud, chargebacks)

**Section 7 — Shipping:**
- 7.10 — Domestic Shipping Only (replaced Cross-Border Orders; US-only)
- 7.11 — Package Theft and Delivery Confirmation (carrier-confirmed delivery = fulfilled; Case System for disputes)
- 7.12 — Hazardous Materials in Shipping (DOT 49 CFR compliance for regulated materials)

**Section 8 — Returns/Refunds:**
- 8.4 — Chargeback fee ($15) allocation + FCBA rights acknowledgment
- 8.6 — Liability cap harmonized with Section 13.4 (removed conflicting "transaction amount" cap)

**Section 9 — Disputes:**
- 9.4 — Case re-review process (7-day request window, 14-day response, re-review decision final and binding)
- 9.8 — Time Calculations (calendar time default; business days = Mon–Fri excl. federal holidays; UTC for server-side deadlines)

**Section 14 — Indemnification:** Data protection indemnification bullet added (misuse of buyer personal data)

**Section 15 — Governing Law:** 15.3 — Injunctive relief carve-out (public injunctive relief not waived by class action waiver)

**Section 16 — Termination:**
- Voluntary deletion with pending obligations (must fulfill orders, pending payouts processed)
- Surviving sections updated: 4.15, 4.21, 6, 9, 10, 11, 13, 14, 15, 20, 22.6, 25.5, 27.8, 33
- Account Dormancy (24-month inactivity → 60-day notice → archive/restrict/delete; unclaimed property law compliance)

**Section 24 — Blog:** 24.1 — FTC Endorsement Guides disclosure requirement for blog posts with material connections

**Section 27 — Reviews:** 27.6 — CRFA-compliant review removal (removed "or for any other reason" catch-all; now limited to Terms violations, prohibited content, or valid legal complaints)

**Section 28 — Messaging:** 28.6 — Gift Notes (content standards apply; no pre-moderation)

**Section 31 — Geographic Restrictions:** US-only (Canada removed)

**Section 33 — General Provisions:**
- 33.4 — Full E-SIGN Act compliance (hardware/software requirements, right to withdraw consent, right to paper copies, withdrawal doesn't invalidate prior communications)
- 33.7 — Notices (email delivery, 24-hour deemed receipt, legal process address)
- 33.8 — Limitation Period (1-year statute of limitations)
- 33.9 — Third-Party Beneficiaries (none)
- 33.10 — Construction (no contra proferentem; "including" = "without limitation")
- 33.11 — Feedback and Suggestions (IP assignment to Grainline)
- 33.12 — Arbitration Fees (AAA Consumer Rules; Grainline pays if costs prohibitive)
- 33.13 — INFORM Consumers Act (conditional high-volume seller verification/disclosure language; dedicated threshold tracker, 10-day verification queue, annual recertification, and buyer-facing INFORM workflow remain unbuilt and tracked in `STRATEGY.md`)

### Privacy Policy (`/privacy`) — 13 sections

**Section 4 — Sharing:**
- 4.1 — Shippo sub-processor disclosure (carriers: USPS, UPS, FedEx)
- 4.1 — Resend email tracking pixel disclosure (open tracking, click tracking, disable via image loading)
- 4.3 — Law enforcement procedures (compliance with valid legal process; user notification when permitted; right to challenge overbroad requests)
- 4.4 — Business transfer 30-day advance notice + deletion opt-out during notice period
- 4.9 — Data Visible Between Sellers (commission interest visibility, follower counts, cross-purchase reviews)

**Section 5 — Cookies:**
- 5.1 — Individual cookie inventory by name: Clerk auth, Cloudflare __cf_bm, Stripe, rate-limiting, recently-viewed (with purpose, provider, expiry)
- 5.3 — Do Not Track vs. Global Privacy Control: DNT not honored (no standard); current product does not sell/share personal information or run third-party behavioral advertising, so GPC does not change current behavior; implement first-class `Sec-GPC` persistence before any future sale/sharing feature

**Section 7 — Rights:**
- Seller data portability expanded to match the automated account export (shop profile, listings, seller-side order fulfillment history, commission-interest records, and Guild/profile data; buyer PII excluded except as legally required)
- 7.5 — Additional US State Privacy Rights (17 states listed: VA, CO, CT, UT, IA, TN, MT, OR, DE, MD, MN, NE, NH, NJ, IN, KY, RI; 30–45 day response; appeal rights)

**Section 9 — Security:** Data breach notification timing harmonized: Texas "as quickly as possible"; California 72-hour AG notification for 500+ affected; most stringent applicable timeline

**Section 10 — International Transfers:** US-only framing ("Platform is intended for use within the United States")

### Known Issues (to fix before launch)

- **Terms 6.3 redundant sentence** — "Payout timing is governed by Stripe's standard payout schedule." appears before the replacement sentence. Delete the first sentence. *(Commit c7bde34 fixed this)*
- **Privacy Section 10 duplicate paragraph** — "By using the Platform, you consent..." and "If you access the Platform from outside the United States, you consent..." were back to back. First deleted. *(Commit c7bde34 fixed this)*
- **TOC clutter** — Both TOCs showed inline subsection names next to main section titles. Simplified to main section titles only. *(Commit c7bde34 fixed this)*
- **Duplicate Feedback clause** — Section 11.6 and Section 33.11 both assign user feedback IP to Grainline. Attorney should decide which to keep (recommend keeping 33.11, removing 11.6).
- **Section 8.3 vs 9.4 inconsistency** — 8.3 said case decisions are "final and binding on both parties"; 9.4 allows a 7-day re-review. *(Fixed — 8.3 now reads "final, subject to the re-review process described in Section 9.4")*

### Phase 2 — Deferred Items (after attorney review)

These items were identified in a comprehensive 196-item attorney discussion list but deferred from the implementation round. They should be addressed after the attorney meeting:

**Terms additions (medium priority):** seller death/incapacitation, seller bankruptcy, platform shutdown/wind-down, commission room expiration timeframe, maker-to-maker transaction roles, cooperative/multi-person shop definition, minimum/maximum listing price, seller non-compete/price parity, seller-to-seller dispute mechanism, recall obligation framework, local pickup liability confirmation, CITES/Lacey Act for protected wood, food contact surface self-certification field, seller return policy as binding contract clarification

**Attorney judgment calls (critical):** money transmitter licensing (federal felony risk — must confirm Stripe Connect exemption), arbitration venue (Travis vs. Brazos County), "venue only" defense strength given AI review/Guild badges/recommendations, clickwrap vs. browsewrap (enforceability of arbitration clause), IC classification risk level, Section 230 and AI review liability, product liability as marketplace (Amazon precedent), unlimited one-way indemnification (unconscionability risk), UCC Article 2 gap (seller warranties to buyer)

### Pre-Launch Blockers (legal/business)

- ✅ Texas LLC filed
- ✅ EIN obtained
- ✅ Business bank account opened
- ✅ Business address — Registered Agents Inc., 5900 Balcones Drive STE 100, Austin, TX 78731 (filled in Terms + Privacy)
- ✅ DMCA agent registration — DMCA-1071504, registered 2026-04-14, designated agent Joseph Young c/o Registered Agents Inc.
- ✅ Neon database password rotation
- ✅ Texas marketplace facilitator registration — completed 2026-04-18. Taxpayer number assigned. Quarterly filing; first return due 2026-07-20. Must file even with zero sales.
- ✅ Apple Pay domain registration — `thegrainline.com` added to Stripe Payment method domains. Console warning resolved.
- ✅ `www.thegrainline.com` — 308 permanent redirect to bare domain configured in Vercel. SSL certificate provisioned.
- ✅ Operating agreement — not legally required for single-member LLC in Texas but recommended. Template sufficient for solo launch.
- ✅ Stripe Connect v2 migration — implemented on `main` with Accounts v2 creation, split thin-event webhook destination, nullable legacy account-version support, and Express-dashboard access preserved. The stale `feature/stripe-connect-v2` branch must not be merged as-is; rebase or cherry-pick any future v2 work onto current `main` and re-audit first.
- Attorney sign-off on Terms and Privacy Policy (remove DRAFT banner)
- ✅ Clickwrap/age-gate server enforcement — middleware requires durable `User.termsAcceptedAt` + current `termsVersion` + `ageAttestedAt`; `/sign-up` metadata alone is not the enforcement boundary. Attorney still reviews wording/enforceability.
- Money transmitter licensing confirmation from attorney
- Stripe live mode webhook (after switching to live mode)
- Clerk webhook production setup (`CLERK_WEBHOOK_SECRET` + register endpoint)
- Trademark Class 035 filing (post-launch optional, ~$350)
- Business insurance — general liability + cyber liability + marketplace product liability (post-launch)

### Canada Expansion Guide

A standalone guide exists for re-adding Canada when demand justifies it (~1–2 days of work, requires attorney meeting first). Key items: PIPEDA cookie consent, Quebec French language requirements (Bill 96), Canadian provincial consumer protection conflicts with arbitration clause, GST/HST registration, cross-border shipping/customs, currency conversion. Middleware change is one line; legal and compliance changes are the bulk of the work.

## UptimeRobot Monitoring (complete)

UptimeRobot configured to ping `https://thegrainline.com/api/health` every 10 minutes. `/api/health` is a dynamic deep health endpoint (`force-dynamic`) that checks PostgreSQL with `SELECT 1`, Upstash Redis with `redis.ping()`, and Cloudflare R2 with `HeadBucketCommand`. It returns 200 when dependency checks are healthy and 503 when any check fails. `NotificationBell` polls adaptively (see Scalability Optimizations). `UnreadBadge` polls every 10 minutes (600000ms).

## UX Restructuring (complete — 2026-03-30)

### Navigation changes
- **"Dashboard" → "Workshop"** in all nav links and the dashboard page heading
- **Workshop link** only shown in header for users with a seller profile (`hasSeller` flag from `GET /api/me`)
- **"My Account" link** added to both desktop and mobile nav for all signed-in users → `/account`
- **Cart icon** always visible (signed-out users go to `/cart` which shows a sign-in prompt)
- **`GET /api/me`** now returns `{ role, hasSeller }` — `hasSeller` is `true` if the user has a `SellerProfile` row

### Mobile drawer fixes
- **X close button** — added `relative z-[60]` so it sits above the backdrop overlay
- **Messages row** — replaced the complex div/MessageIconLink combo with a single `<Link href="/messages">` wrapping a `MessageCircle` icon + "Messages" text. The unread badge is still available on the desktop `MessageIconLink` icon
- **Drawer styling** (2026-04-02) — `rounded-l-2xl overflow-hidden` on drawer panel; `pb-[calc(1rem+env(safe-area-inset-bottom))]` on bottom avatar container for iPhone home indicator clearance
- **Signed-out fetch cleanup** (2026-04-02, tightened 2026-10-27) — `loadAll` waits for Clerk `isLoaded`, shows the guest state (anonymous cart count) without any API call when `isSignedIn` is false, and also treats an `/api/me` 200 with a null `role` as signed out. `/api/me` answers 200 for guests, so its status alone cannot gate the signed-in-only `/api/cart` and `/api/notifications` requests. Closing the mobile menu returns focus to the hamburger when focus was inside the menu or had dropped to `<body>`.

### Blog now public
- `/blog` and `/blog/(.*)` added to `isPublic` in `src/middleware.ts`
- `/api/blog(.*)` and `/api/search(.*)` also added as public — blog viewing + search suggestions require no auth
- Writing requires `ensureSeller()` (unchanged); commenting requires auth (handled in API route, unchanged)

### Onboarding dashboard access
- `dashboard/page.tsx` no longer redirects incomplete sellers to `/dashboard/onboarding`; it renders a dismissible setup banner plus draft/read access.
- Pure buyers who land on `/dashboard` still get a `SellerProfile` through `ensureSeller()`, but the page now makes the setup requirement explicit instead of stranding saved draft listings behind the wizard.

### Stripe Connect — real account status check
- New Connect accounts are created through Accounts v2 `/v2/core/accounts` in `src/lib/stripeConnectV2.ts` because Stripe SDK 19.3 exposes v2 core events but not a typed v2 accounts resource yet.
- Accounts v2 configuration preserves the legacy Express UX explicitly: `dashboard: "express"`, `defaults.responsibilities.fees_collector: "application"`, `defaults.responsibilities.losses_collector: "application"`, `configuration.merchant.capabilities.card_payments.requested: true`, and `configuration.recipient.capabilities.stripe_balance.stripe_transfers.requested: true`.
- `SellerProfilePrivate.stripeAccountVersion` and `stripeControllerType` are nullable migration diagnostics; `null` means a pre-diagnostics legacy Connect account and `"v2"` means the Accounts v2 flow. Runtime guards accept `null` and `"v2"` while still blocking explicit unsupported strings. `stripeAccountId` and `chargesEnabled` remain the primary payout/orderability gates. Connect v2 thin webhooks require the separate `STRIPE_V2_WEBHOOK_SECRET`, and classic connected-account payout events require `STRIPE_CONNECT_WEBHOOK_SECRET`; do not treat any of the three webhook secrets as interchangeable.
- `/api/stripe/connect/status`, existing-account `/api/stripe/connect/create`, Stripe snapshot `account.updated`, Stripe v2 account notifications, and `/api/cron/stripe-connect-reconcile` must route Stripe account status writes through `mirrorStripeChargesEnabled()`. The helper owns local banned/deleted-account suppression, public seller/listing cache invalidation, checkout-session expiry when orderability is disabled, and `SystemAuditLog` evidence for `STRIPE_ACCOUNT_CHARGES_UPDATED`.
- `/api/cron/stripe-connect-reconcile` runs every six hours as a missed-event backstop for Stripe account state drift. It reduces stale `chargesEnabled` risk but does not replace live Stripe Dashboard webhook subscription evidence or Connect v2 loss-liability/legal review.
- `account.application.deauthorized` clears local Stripe account state inside a transaction with `STRIPE_ACCOUNT_DEAUTHORIZED` audit rows, then invalidates public caches, flags open seller orders, and expires open checkout sessions.
- `dashboard/onboarding/page.tsx` calls `stripe.accounts.retrieve(stripeAccountId)` when a Stripe account ID exists
- Passes `hasStripeAccount: boolean` and `chargesEnabled: boolean` to `OnboardingWizard`
- Wizard Step 3 now shows three states:
  1. **No account** → "Connect Stripe →" button
  2. **Account exists but `charges_enabled = false`** → amber warning card + "Continue Stripe Setup →" button
  3. **Account fully connected (`charges_enabled = true`)** → green "Stripe Connected ✓" banner

### `/account` page (new)
`src/app/account/page.tsx` — server component for all signed-in users, rendered inside the workspace frame (`account/layout.tsx`, see **Workshop and My account frame**). The original sections:
- **Header** — avatar, name, email
- **My Orders** — 5 most recent orders with thumbnail, title, total, status badge, "View" link; "View all orders →" to `/account/orders`
- **Saved Items** — horizontal scroll row of 6 most recently favorited listings
- **Account Settings** — shows name/email with note to update via Clerk
- **Your Workshop** (sellers only) — active listing count, completed order count, links to `/dashboard`, `/dashboard/blog`, `/dashboard/blog/new`

### `/account/orders` page (new)
`src/app/account/orders/page.tsx` — paginated full order history (20/page) with order items, totals, tracking numbers, status badges, and per-order detail links.

## Vacation Mode (complete — 2026-03-31)

Sellers can pause their shop while away. Migration: `20260331000843_vacation_mode`

### Schema additions on `SellerProfile`
- `vacationMode Boolean @default(false)` — whether vacation mode is currently active
- `vacationReturnDate DateTime?` — optional expected return date shown to buyers
- `vacationMessage String?` — optional message to buyers (max 200 chars)

### Dashboard seller settings (`/dashboard/seller`)
- New **Vacation Mode** card at top of page, rendered by `VacationModeForm` (`"use client"` component)
- Toggle switch to enable/disable vacation mode
- Enabling shows a warning banner (existing orders unaffected, buyers can still message you) with confirm/cancel
- When ON: optional return date picker + optional vacation message textarea (200 char limit)
- Save calls `POST /api/seller/vacation` which updates the three fields

### Dashboard home (`/dashboard`)
- Amber banner when vacation mode is active: "Your listings are hidden and new orders are blocked." + return date (if set) + "Turn off vacation mode →" link to `/dashboard/seller`

### Listing suppression
- Browse, homepage and other public listing reads filter through `publicListingWhere()`; the database-maintained `Listing.sellerPubliclyOrderable` mirror goes false while the seller is on vacation
- **Similar items** (`/api/listings/[id]/similar`): `grainline_seller_actor_similar_listing_candidates(text)` owns candidate seller eligibility

### Checkout + cart blocking
- **`POST /api/cart/add`** — returns 400 if `listing.seller.vacationMode` is true
- **`POST /api/cart/checkout-seller`** — returns 400 if the seller is on vacation
- **`POST /api/cart/checkout/single`** — returns 400 if the seller is on vacation

### Public profile notices
- **`/seller/[id]`** — amber banner above the banner image when `seller.vacationMode === true`; shows return date and vacation message if set; "Browse other makers →" link
- **`/seller/[id]/shop`** — same amber banner above the header bar

## Seller Analytics Dashboard (complete — 2026-03-31, metrics cleanup 2026-03-31)

`/dashboard/analytics` — **client component** (`"use client"`). Fetches data from `GET /api/seller/analytics?range=` on mount and on range change. Shows loading skeletons while fetching.

### Schema addition
- **`SellerProfile.profileViews Int @default(0)`** — incremented fire-and-forget on every `GET /seller/[id]` page load; migration `20260331010407_seller_profile_views`
- **`SellerProfileViewDaily`** — `id`, `sellerProfileId` → `SellerProfile`, `date DateTime` (midnight UTC), `views Int @default(0)`; `@@unique([sellerProfileId, date])`, `@@index([sellerProfileId, date])`, `@@index([date])`; added by migration `20260716024500_add_seller_profile_view_daily`. This is the range-aware profile-visit aggregate; `SellerProfile.profileViews` remains the legacy all-time counter for the `alltime` analytics range.

### Schema addition (migration `20260331022628_listing_view_daily`)
- **`ListingViewDaily`** — `id`, `listingId` → `Listing`, `sellerProfileId` → `SellerProfile`, `date DateTime` (midnight UTC), `views Int @default(0)`, `clicks Int @default(0)`; `@@unique([listingId, date])`, `@@index([sellerProfileId, date])`, `@@index([date])`; back-relations `viewDailies ListingViewDaily[]` on both `Listing` and `SellerProfile`

### View/click tracking (updated)
- **`POST /api/listings/[id]/view`** — after incrementing `listing.viewCount`, fire-and-forgets an upsert on `ListingViewDaily` for today's bucket (increment `views`). **Listing views = times listing detail page was opened** (not card impressions).
- **`POST /api/listings/[id]/click`** — same pattern for `clicks`; `clicks` field retained on `ListingViewDaily` for future use but no longer surfaced in analytics UI
- **`POST /api/seller/[id]/view`** — after visible-seller, bot, owner-self-view, rate-limit, and tracking-cookie checks pass, transactionally increments `SellerProfile.profileViews` and upserts `SellerProfileViewDaily` for today's UTC bucket.
- The listing view/click routes first `findUnique` to get `sellerId` (needed for `sellerProfileId` on create)
- **Impression tracking (Intersection Observer) intentionally deferred** — not worth the complexity until sellers request it

### API routes
- **`GET /api/seller/analytics`** — accepts `?range=today|yesterday|week|last7|month|last30|year|last365|alltime`; returns full analytics JSON including overview, engagement, chart data (with all time buckets), top listings, rating over time, guild metrics; `chartGrouping` is `'hour'` for today/yesterday, `'day'` for week/last7/month/last30, `'month'` for year/last365, `'year'` for alltime; all DB queries use raw SQL for bucketing; independent analytics reads should start before the broad `Promise.all` await, and favorites/watchers should use seller-scoped relation filters rather than a separate listing-id prefetch. Closed calendar ranges such as `yesterday` use a half-open end bound (`< todayStart`) so midnight UTC daily rows for today do not leak into yesterday totals. Guild metrics freshness must use `isSellerMetricsFresh()` from `src/lib/metricsFreshness.ts`; when cached metrics are fresh, reuse the already-fetched row rather than doing a second `SellerMetrics` read. Rating-over-time SQL uses `AVG(r."ratingX2") / 2.0` (Review stores `ratingX2` not `rating`) and must apply the same selected range bounds as the rest of the analytics response. `alltime` start date uses seller's `createdAt` so year buckets are accurate.
- Engagement stats are **range-aware** — uses `ListingViewDaily.aggregate` and `SellerProfileViewDaily.aggregate` with the route's shared date-range filter; Listing Clicks + Click-through Rate (clicks/views, null when tracked views are absent) restored to UI. `Profile Visits` uses `SellerProfileViewDaily` for scoped ranges and the legacy `SellerProfile.profileViews` counter only for `alltime`.
- **Conversion rate**: `number | null` — `null` when `totalViews === 0` but orders exist (tracking wasn't active yet); capped at 100%; `0` when both are 0. Frontend displays "—" for null
- **Click-through Rate** (CTR): clicks ÷ views — `null` when no view data exists but clicks exist; capped at 100%; frontend displays "—" for null
- Cart abandonment is range-aware: the analytics route counts seller cart items in the same date range and excludes listings with paid, non-refunded orders in that range through SQL `NOT EXISTS`, avoiding a separate seller listing-id prefetch.
- Chart `views` buckets populated from real `ListingViewDaily` data: day grouping by YYYY-MM-DD; month grouping by YYYY-MM; year grouping by YYYY; hour grouping distributes daily total evenly across elapsed hours (today: hours 0–currentHour; yesterday: all 24)
- **`GET /api/seller/analytics/recent-sales`** — returns last 10 paid orders for this seller's items (split from main route to keep range-change responses fast)

### Data retention
- Monthly guild-metrics cron (`/api/cron/guild-metrics`) deletes `ListingViewDaily` and `SellerProfileViewDaily` records older than 2 years at the end of each run

### Bucket generation (API)
- **`generateHourBuckets`** — always generates all 24 hours (0–23); views/clicks distributed evenly across elapsed hours (today: currentHour+1; yesterday: 24)
- **`generateWeekBuckets`** — "week" range only; always 7 buckets Mon–Sun with labels 'Mon', 'Tue', …, 'Sun'
- **`generateDayBuckets`** — used for last7/month/last30; uses actual date range with 'Mar 15' style labels
- **`generateMonthBuckets`** — short month labels only ('Jan', 'Feb', etc.) — used for year/last365
- **`generateYearBuckets`** — used for alltime; yields one bucket per calendar year labeled '2025', '2026', etc.
- All bucket generators produce the full set of buckets first, then merge DB results in — zero values fill gaps

### Analytics nav
- "Analytics" button in Workshop nav (BarChart icon, links to `/dashboard/analytics`)

### Page sections (A–G)

**A — Overview (4 stat cards)**: Total Revenue, Total Orders, Avg Order Value, Active Listings — all range-aware except Active Listings (always current)

**B — Engagement (10 stat cards)**: Listing Views, Listing Clicks (range-aware), Click-through Rate (views÷clicks, "—" when null), Conversion Rate (orders÷views, "—" when null — null when view tracking wasn't yet active), Profile Visits (range-aware from `SellerProfileViewDaily`, all-time from legacy `profileViews` only on `alltime`), Cart Abandoned (range-aware), Saved/Favorites (range-filtered, label "new saves this period"), Watching (range-filtered, label "new watchers this period"), Repeat Buyer Rate (all-time), Avg Processing Time (range-filtered via `createdAt`, label "order to shipped · this period"). `repeatBuyerRate` intentionally remains all-time. Listing and seller-profile daily analytics populate going forward only — no historical date-range data exists before their daily aggregate tables were added.

**C — Performance Chart**: SVG line chart (inline, no external lib); 9 time range pill selectors; metric selector tabs (Revenue / Orders / Views); colors: revenue `#D97706` (amber-600), orders `#4F46E5` (indigo-600), views `#0D9488` (teal-600); gradient area fill via `<linearGradient>` (15% → 0% opacity); dashed gridlines (`strokeDasharray="4 4"`, `opacity={0.5}`); hollow dots for ≤20 points (white fill, colored stroke, strokeWidth=2); a single large transparent pointer surface covers the plot area for hover, tap, and drag selection; **interactive active data point**: on hover/tap/drag, shows a vertical dashed guide line (stone-300, `strokeDasharray="3 3"`) + enlarged hollow dot (r=6, white fill, colored stroke) at the nearest point; white card tooltip (`bg-white border border-stone-200/60 rounded-lg shadow-md`); Y-axis uses `getYTicks(maxVal)`; X-axis label thinning with rotation when >14 buckets; "No data for this period" overlay when all values are zero

**D — Top Listings (top 8 by all-time revenue, showing 5)**: photo (80×80) + title + revenue/units row (no avg price) + engagement row (👁 views · 🖱 clicks · ♥ favorites · 🔔 watching · $/day)

**E — Guild Metrics**: range-independent metrics table (avg rating, on-time shipping, response rate, account age, open cases, completed sales); color-coded rates; Guild Master eligibility panel with human-readable failure descriptions

**F — Rating Over Time** (only shown if data exists): monthly list — `"Nov 2025: 4.8 ★ (3 reviews)"`

**G — Recent Sales**: last 10 paid orders table (date, item, buyer first name, amount, status badge); fetched from separate `/recent-sales` endpoint

### Dashboard + inventory listing stats
- **`/dashboard/page.tsx`** listings query: added `_count: { select: { favorites: true, stockNotifications: true } }` to include; each card shows `👁 X · 🖱 X · ♥ X · 🔔 X` below the status badge; `take: 6` (most recently updated) added (2026-04-13)
- **`/dashboard/inventory/page.tsx`** query: same `_count` addition; `InventoryRow.tsx` type extended with `viewCount`, `clickCount`, `_count`; stats row shown below price

## Following System (complete — 2026-03-31)

Migration: `20260331053935_following_system`

### Schema additions
- **`Follow`** — `id`, `followerId` → `User @relation("UserFollows")`, `sellerProfileId` → `SellerProfile`; `@@unique([followerId, sellerProfileId])`, `@@index([sellerProfileId])`, `@@index([followerId])`; back-relations `follows Follow[] @relation("UserFollows")` on `User`, `followers Follow[]` on `SellerProfile`
- **`SavedBlogPost`** — `id`, `userId` → `User`, `blogPostId` → `BlogPost`; `@@unique([userId, blogPostId])`, `@@index([userId])`, `@@index([blogPostId])`; back-relations `savedBlogPosts SavedBlogPost[]` on `User`, `savedBy SavedBlogPost[]` on `BlogPost`
- **`SellerBroadcast`** — `id`, `sellerProfileId` → `SellerProfile`, `message`, `imageUrl?`, `sentAt`, `recipientCount`; `@@index([sellerProfileId])`, `@@index([sentAt])`; back-relation `broadcasts SellerBroadcast[]` on `SellerProfile`
- **`NotificationType` additions**: `FOLLOWED_MAKER_NEW_LISTING`, `FOLLOWED_MAKER_NEW_BLOG`, `SELLER_BROADCAST`

### API routes
- **`GET/POST/DELETE /api/follow/[sellerId]`** — GET: returns `{ following, followerCount }` (auth optional); POST: upserts Follow, sends `NEW_FOLLOWER` notification to seller, returns `{ following: true, followerCount }`; DELETE: removes Follow. Added to middleware public list for GET.
- **`GET/POST /api/seller/broadcast`** — POST: creates `SellerBroadcast`, fire-and-forgets `SELLER_BROADCAST` notifications to opted-in in-app followers, and enqueues `EMAIL_SELLER_BROADCAST` only for followers who explicitly enabled that default-off email preference; GET: fail-closed rate-limited, bounded pagination for the seller's broadcast history (10/page)
- **`GET/POST/DELETE /api/blog/[slug]/save`** — GET: returns `{ saved }` (auth optional); POST/DELETE: upserts/deletes `SavedBlogPost`

### Components
- **`FollowButton`** (`src/components/FollowButton.tsx`) — `"use client"`; props: `sellerProfileId`, `initialFollowing`, `initialCount`, `size?: 'sm'|'md'`; optimistic toggle; 401 → redirect to sign-in; shows "Follow · N" or "Following ✓ · N". Do not pass seller `userId` into this client component; the follow API derives the seller user server-side from `sellerProfileId`.
- **`SaveBlogButton`** (`src/components/SaveBlogButton.tsx`) — `"use client"`; bookmark icon (filled amber when saved, outline when not); props: `slug`, `initialSaved`; 401 → redirect to sign-in
- **`BroadcastComposer`** (`src/components/BroadcastComposer.tsx`) — `"use client"`; textarea + send button; fetches/displays past broadcasts on mount; shows follower count

### FollowButton placement
- `/seller/[id]` — in the maker's name row (hidden for own profile)
- `/seller/[id]/shop` — in the shop header bar (`size="sm"`)
- `/listing/[id]` — below the seller's acceptingNewOrders badge (hidden for own listing)
- `/account/following` — on each followed-maker card (`size="sm"`)

### SaveBlogButton placement
- `/blog` — overlaid on each grid card (`absolute top-2 right-2 z-10`)
- `/blog/[slug]` — next to the post title (`flex items-start gap-3`)
- `/account/saved?tab=posts` — overlaid on each saved post card

### Notifications sent
- New listing from followed maker → `FOLLOWED_MAKER_NEW_LISTING` to all followers (fire-and-forget in `dashboard/listings/new/page.tsx`; opted-in followers also receive `followed_maker_new_listing` outbox jobs)
- New published blog post from followed maker → `FOLLOWED_MAKER_NEW_BLOG` to all followers through `fanOutBlogPostToFollowers()` from the create action and first-publish edit action. The helper re-checks `publicBlogPostWhere({ id: postId, sellerProfileId })`, excludes reciprocal blocks and inactive users, pages followers by `Follow.id`, and writes `sourceType/sourceId = followed_maker_new_blog/{blogPostId}`.
- Seller broadcast → `SELLER_BROADCAST` to in-app opted-in followers plus `EMAIL_SELLER_BROADCAST` email outbox jobs only for explicit email opt-ins (fire-and-forget in `/api/seller/broadcast`). Notification links include `?broadcast={broadcastId}` so admin deletion can remove source-specific notifications; admin broadcast deletion also deletes pending/failed broadcast email outbox rows by the exact durable `sourceType/sourceId = seller_broadcast/{broadcastId}` pair.
- Maker fanout rows must carry source metadata for future deletion/retention cleanup: `sourceType/sourceId = seller_broadcast/{broadcastId}`, `followed_maker_new_listing/{listingId}`, or `followed_maker_new_blog/{blogPostId}` on both `Notification` and `EmailOutbox` where applicable. Account deletion uses this metadata plus legacy link/dedup-prefix fallbacks to delete follower-owned fanout notifications and skip/scrub source-matched unsent outbox jobs before seller broadcasts/listings/blog posts are deleted or anonymized.

### Pages
- **`/account/feed`** — unified feed of listings, blog posts, and broadcasts from followed sellers (last 90 days); sorted newest-first; paginated 20/page; empty state with "Find Makers to Follow" CTA
- **`/account/following`** — list of all followed makers with avatar, tagline, location, follower/listing counts, follow date, and inline `FollowButton` to unfollow
- **`/account/saved`** — tabbed page (Listings | Blog Posts); replaces `/dashboard/saved` (which now redirects here); listings tab mirrors old saved page; posts tab shows `SavedBlogPost` records with `SaveBlogButton` for unsaving
- **`/dashboard/seller`** — "Shop Updates" section at bottom with `BroadcastComposer`
- **`/admin/broadcasts`** — paginated list of all broadcasts with text search, delete action, seller name/email, recipient count, timestamp

### Homepage "From Your Makers"
Shown only when the signed-in user follows ≥ 3 makers. Fetches up to 6 recent listings + blog posts from followed sellers (last 30 days). Horizontal scroll row identical to Fresh/Favorites sections. "See full feed →" link to `/account/feed`. Section renders before "Stories from the Workshop".

### Nav additions
- `Rss` icon added to `src/components/icons/index.tsx`
- Desktop header: RSS icon link to `/account/feed` (signed-in only), between "My Account" and notification bell
- Mobile drawer: "Your Feed" link with `Rss` icon between "Messages" and "Workshop"

## Following System Bug Fixes (complete — 2026-03-31)

Post-deployment bug fixes and gap fills:

### Crash fix — `/account/feed`
- Root cause: nested `<Link>` (anchor) elements inside listing/blog feed cards caused React 19 hydration errors ("something splintered")
- Fix: restructured listing/blog cards — outer `<Link>` wraps photo only; title/price/date in a second sibling `<Link>`; seller chip is an independent `<Link>` (no nesting)
- Broadcast cards were unaffected (already used a `<div>` wrapper)

### `/account/page.tsx` additions
- Added `followCount` to parallel `Promise.all` query
- New "Following" section showing maker count + "View feed →" + "Manage →" links
- "View all saved →" link corrected from `/dashboard/saved` to `/account/saved`
- Sections renumbered 1–6

### Broadcast rate limiting (`/api/seller/broadcast/route.ts`)
- Broadcast attempts use a short 10-per-10-minute limiter before JSON parsing. The weekly `broadcastRatelimit` token is consumed only after bounded JSON parsing, schema validation, first-party media ownership validation, profanity telemetry, and the DB 7-day cooldown check. If last broadcast < 7 days ago, the route returns 429 with `nextAvailableAt` as an ISO timestamp; `BroadcastComposer` formats that timestamp client-side so the date follows the seller's local timezone instead of Vercel UTC.
- Notification link changed from `/seller/[id]` to `/account/feed` (followers land on feed)
- Added `sellersOnly` body param: filters `Follow` query to followers who have a `sellerProfile`

### `BroadcastComposer.tsx` updates
- Shows 429 rate limit error message with date
- Added "Send to: All followers / Sellers only" radio toggle

### `SaveBlogButton.tsx` — icon visibility
- Both saved/unsaved states now use white icon with `drop-shadow(0 1px 2px rgba(0,0,0,0.5))` so bookmark is visible on dark cover images

### Homepage "From Your Makers" position
- Moved from before "Stories from the Workshop" to the TOP of the main content section (first item after the map, before Shop by Category)

### Follower notifications on status change (now `dashboard/listings/actions.ts`)
- `setStatus` now notifies followers via `FOLLOWED_MAKER_NEW_LISTING` when a listing transitions from non-ACTIVE → ACTIVE (fire-and-forget)
- `createNotification` import added

### Follower notifications on blog publish (`dashboard/blog/[id]/edit/page.tsx`)
- `updateBlogPost` now notifies followers via `FOLLOWED_MAKER_NEW_BLOG` on first publish (non-PUBLISHED → PUBLISHED) for maker posts with a `sellerProfileId` through the shared paginated `fanOutBlogPostToFollowers()` helper.
- `fanOutBlogPostToFollowers` import added

### `/account/following/page.tsx` — latest listing
- Added `listings` to Prisma select: top 1 ACTIVE non-private listing with photo, title, price
- Renders a small thumbnail (40×40) + title + price below stats row; shows "No active listings" when empty

### `/seller/[id]/page.tsx` — latest broadcast card
- Queries `prisma.sellerBroadcast.findFirst` for most recent broadcast
- Shows a teal "📢 Shop Update" card above Featured Work if broadcast is < 30 days old

## Search Bar, Blog Search & Commission Room (complete — 2026-03-31)

### Header search bar — always visible on desktop
- Removed `showSearch` condition that limited the search bar to `/` and `/browse`
- Rendered on every page in the desktop header (`min-w-[220px] max-w-[640px] flex-1`)

### Header declutter + avatar sync (complete — 2026-04-01)
- **Desktop nav reduced** from 12+ items to: Logo, Search, Browse, Blog, Commission Room, bell, messages, cart, avatar dropdown
- **`UserButton` replaced** with `UserAvatarMenu` (`src/components/UserAvatarMenu.tsx`) — custom click-to-open dropdown; avatar uses `avatarImageUrl ?? imageUrl ?? clerkUser.imageUrl` priority (seller custom avatar, Clerk fallback); avatar img has `rounded-full` on both trigger button and dropdown header avatar
- **Fallback initials** — all fallback avatar initials route through `src/lib/avatarInitials.ts` so names are sanitized and read by Unicode code point. Do not restore `charAt(0)`/`[0]` initials for user-controlled names.
- **Items in avatar dropdown**: My Account, Workshop (sellers only), Your Feed, Admin (admin/employee only), Manage Account (opens Clerk profile modal via `openUserProfile()`), Sign Out. Dropdown shows avatar + name at top.
- **Settings removed from dropdown** — accessible via "Notification preferences →" link on `/account` page instead
- **Clerk account access**: "Manage Account" button calls `openUserProfile()` from `useClerk()` — gives full Clerk profile modal (password, email, connected accounts)
- **Clerk modal z-index** (2026-04-02): `globals.css` adds `z-index: 9999 !important` on `.cl-modalContent`, `.cl-userProfileModal`, `[data-clerk-portal]` and `min-width: min(90vw, 800px)` on `.cl-userProfile-root` — fixes modal rendering behind site UI and left-sidebar clipping. `UserAvatarMenu` dropdown changed from `z-50` to `z-[200]`.
- **`/api/me`** now returns `name`, `imageUrl`, `avatarImageUrl` so the header dropdown renders the correct avatar without an extra Clerk API call
- Mobile drawer unchanged — My Account, Messages, Your Feed, Workshop, Admin remain as drawer links; drawer footer now shows `UserAvatarMenu` + name
- **`UserAvatarMenu` `dropDirection` prop** — `"down"` (default, desktop) or `"up"`; prop still exists but drawer no longer uses it
- **Mobile drawer bottom** — replaced `UserAvatarMenu` with inline avatar display + "Manage Account" and "Sign Out" buttons; `openUserProfile()` and `signOut()` called directly via `useClerk()` — avoids dropdown clipping by `overflow-hidden` on the drawer panel; Clerk modal opens as a portal above everything

### Search submit buttons (complete — 2026-04-02)
- **`SearchBar.tsx`** and **`BlogSearchBar.tsx`**: pill shape uses an **outer div** approach — `rounded-full overflow-hidden border bg-white focus-within:ring-2 focus-within:ring-neutral-300` clips both the input and button into the pill naturally. The `<input>` has **no border, no border-radius, no focus ring** of its own (`bg-transparent flex-1 focus:outline-none`). The submit button uses `rounded-none`; the outer `overflow-hidden` clips it into the right cap and prevents double-border or broken pill shape. `BlogSearchBar` keeps the clear affordance inside the input area rather than between the input and submit button so it cannot create a right-edge vertical artifact.
- **Button height**: outer div uses `items-stretch` (not `items-center`) so the submit button fills the full height of the pill without needing fixed `py-` padding — button has `px-4` only.
- **User avatar button** (`UserAvatarMenu.tsx`): `rounded-full overflow-hidden bg-transparent border-0 p-0 cursor-pointer` — eliminates grey square/border artifact behind profile picture. `<img>` has `block` to remove inline baseline gap.
- Mobile search icon dropdown unchanged

### Blog Search System

#### GIN full-text indexes (migration `20260331171540_blog_search_indexes`)
- `@@index([title])` and `@@index([tags])` added to `BlogPost` schema (standard B-tree)
- Raw SQL GIN indexes added manually to migration: `BlogPost_search_idx` on `to_tsvector('english', title || excerpt || body)` for `ts_rank` relevance sorting; `BlogPost_tags_gin_idx` on `tags` array.
- **Raw-managed index behavior**: Prisma does not model expression, trigram, partial, or some array GIN indexes in `schema.prisma`. Keep raw-managed indexes in migrations, document their purpose here, and keep `tests/schema-drift-followups.test.mjs` guarding that later Prisma-generated migrations do not silently drop them. Guarded raw indexes include `BlogPost_tags_gin_idx`, listing title/description trigram and tags GIN indexes, seller display-name trigram indexes, `Listing_qualityScore_visible_idx`, `Order_buyerId_paidAt_idx`, `Message_conversationId_createdAt_desc_idx`, `User_banned_deletedAt_idx`, `OrderPaymentEvent_orderId_eventType_createdAt_idx`, and `BlogPost_title_trgm_published_idx`. `20260521154500_schema_drift_and_raw_index_followups` re-created `BlogPost_tags_gin_idx` after a prior Prisma migration dropped it.

#### `GET /api/blog/search` (`src/app/api/blog/search/route.ts`)
- Query params: `?q=`, `?type=`, `?tags=` (comma-separated), `?sort=newest|relevant|alpha`, `?page=`, `?limit=12`
- Input bounds: `bq`/query text is capped at 200 chars, tags are normalized/capped through `normalizeTags(..., 20)`, `page` falls back to 1 and is capped at 1000, and `limit` falls back to 12 and is capped at 50. Keep these bounds before Prisma/raw SQL.
- When `q` + `sort=relevant`: raw SQL GIN `ts_rank` search returns ranked IDs, then Prisma fetches full records with type/tag filter; re-ordered by rank
- Otherwise: standard Prisma `contains` + `hasSome` query; `publishedAt desc` or `title asc`
- Returns `{ posts, total, page, totalPages, relatedTags }`

#### `GET /api/blog/search/suggestions` (`src/app/api/blog/search/suggestions/route.ts`)
- Three parallel queries: post titles via `similarity() > BLOG_FUZZY_SUGGESTION_MIN_SIMILARITY`, tags via `unnest ILIKE`, seller display names via `contains`; query input uses `normalizeSearchSuggestionQuery()` so the suggestion search cap matches the global search helper.
- **Blog search suggestions tag query**: uses `unnest(tags) AS tag` in the `FROM` clause, then filters on the `tag` column in `WHERE` — PostgreSQL does not allow `unnest()` directly in a `WHERE` clause
- Returns `{ suggestions: Array<{ type: "post"|"tag"|"author", label, slug?, tag? }> }` up to 8 items

#### `BlogSearchBar` component (`src/components/BlogSearchBar.tsx`)
- `"use client"` — full-width search input with magnifying glass icon, 300ms debounce, dropdown with Post/Topic/Maker labels
- Clicking a post suggestion navigates to `/blog/[slug]`; tag → `/blog?tags=...`; author → `/blog?bq=...`
- On submit: pushes `/blog?bq=...&sort=relevant`; clear button when value non-empty
- **Uses `?bq=` URL param** (not `?q=`) to avoid collision with header `SearchBar` which uses `?q=`. Suggestions fetch uses `?bq=`. Affected files: `BlogSearchBar.tsx`, `blog/page.tsx` (`sp.bq`), `api/blog/search/route.ts`, `api/blog/search/suggestions/route.ts`.

#### `/blog` page rewrite (`src/app/blog/page.tsx`)
- **searchParams**: now handles `bq` (blog search query), `type`, `tags` (comma-separated), `sort`, `page`
- `BlogSearchBar` rendered inside hero section
- **Sort tabs**: "Most Relevant" / "Newest" / "A–Z" shown only when `bq` is active
- **Active tag chips**: shown below tabs with × to remove individual tags
- **Search results header**: "X results for 'oak' in Maker Spotlights" composite label
- **"Browse by Topic" tag cloud**: shown below newsletter when no active search; 20 most-used tags via raw SQL `unnest`; 3 size tiers based on count ratio
- **No results state**: shows fallback tag cloud for discovery
- Featured post suppressed when searching

#### Blog post detail — related posts (`src/app/blog/[slug]/page.tsx`)
- **"More from the Workshop"** — 3-column grid of related posts (same type or overlapping tags, excluding current post); already implemented

#### Main site search updated (`SearchBar.tsx` + `src/app/api/search/suggestions/route.ts`)
- `/api/search/suggestions` now runs a 4th parallel query: blog title trigram similarity (`> 0.15`, limit 3); returns `{ suggestions: string[], blogs: [{slug, title}] }`
- `SearchBar.tsx` updated: handles new response shape; renders blog results below a divider with amber **"Post"** badge; clicking navigates to `/blog/[slug]`

### Commission Room (complete — nav-active as of 2026-03-31)

#### Schema (migration `20260331172348_commission_room`)
- **`CommissionStatus` enum**: `OPEN | IN_PROGRESS | FULFILLED | CLOSED | EXPIRED`
- **`CommissionRequest`** — `id`, `buyerId` → `User @relation("CommissionRequests")`, `title`, `description`, `category Category?`, `budgetMinCents?`, `budgetMaxCents?`, `timeline?`, `referenceImageUrls String[]`, `status CommissionStatus @default(OPEN)`, `interestedCount`, `expiresAt?`, `createdAt`, `updatedAt`; `@@index([buyerId])`, `@@index([status, createdAt])`, `@@index([category])`
- **`CommissionInterest`** — `id`, `commissionRequestId`, `sellerProfileId`, `conversationId?` → `Conversation @relation("CommissionInterestConversation", onDelete: SetNull)`, `createdAt`; `@@unique([commissionRequestId, sellerProfileId])`; `@@index([sellerProfileId])`; `@@index([conversationId])`
- **`COMMISSION_INTEREST`** added to `NotificationType` enum
- Back-relations: `commissionRequests CommissionRequest[] @relation("CommissionRequests")` on `User`; `commissionInterests CommissionInterest[]` on `SellerProfile`
- **Account-state cleanup and counts**: banning or deleting a seller calls `removeSellerCommissionInterests()` inside the same transaction, deletes that seller's `CommissionInterest` rows, and recomputes each affected request's `interestedCount`. Public commission/API/detail count displays should use `publicCommissionInterestCounts()` so inactive, disconnected, vacationing, banned, or deleted sellers do not inflate visible interested-maker counts. Do not leave banned/deleted sellers in public interest counts.

#### API routes
- **`GET/POST /api/commission`** — GET: paginated OPEN requests with category filter; POST: auth required, creates request (validates title ≤100, description ≤1000)
- **`GET/PATCH /api/commission/[id]`** — GET: full detail with interests; PATCH: owner-only status update to FULFILLED or CLOSED
- **`POST /api/commission/[id]/interest`** — seller auth required; creates `CommissionInterest`, upserts conversation (canonical sort, race-safe), increments `interestedCount`, sends `COMMISSION_INTEREST` notification to buyer; returns `{ conversationId, alreadyInterested }`

#### Pages
- **`/commission`** — public board; category filter tabs; request cards with title, truncated description, budget, timeline, first reference image thumbnail, buyer first name + avatar, time ago, interest count; `CommissionInterestButton` for sellers; "Post a Request" button
- **`/commission/new`** — client component; form: title (100 chars), description (1000 chars + counter), category dropdown, budget min/max dollar inputs, timeline text, reference image upload (UploadButton, up to 3); redirects to `/commission` on success
- **`/commission/[id]`** — full description, reference images gallery, budget/timeline/category meta, buyer first name + avatar, interested makers list (avatar + name + GuildBadge + seller profile link), owner "Mark as Fulfilled" / "Close Request" buttons (via `MarkStatusButtons` client component); sign-in prompt for unsigned-out sellers
- **`/account/commissions`** — buyer's requests list with status badges, interest counts, edit/view links; "Post a Request" CTA

#### Client components
- **`CommissionInterestButton`** — optimistic toggle; 401 → redirect sign-in; redirects to `/messages/[conversationId]` on success
- **`MarkStatusButtons`** — owner-only FULFILLED / CLOSED buttons using PATCH API

#### Navigation & discoverability
- Commission Room nav links shown in both desktop nav and mobile drawer
- **Middleware**: `/commission` and `/commission/((?!new)[^/]+)` added as public routes; `/commission/new` and `/account/commissions` require auth (default protected matcher)
- **Sitemap**: `/commission` at priority 0.7 daily; individual open commission request pages at priority 0.5 weekly with `updatedAt`

#### SEO (complete — 2026-04-01)
- **Commission index** (`/commission`): `metadata` updated to `title: "Custom Woodworking Commissions — Find a Maker | Grainline"` with a description mentioning posting requests and matching with local/national makers
- **Commission detail** (`/commission/[id]`): `generateMetadata` updated with:
  - Title pattern: `[Title] — [City, State] | Custom Woodworking Commission` (or "Ships Anywhere" for national requests)
  - Description: first 120 chars of description + budget range + interested count (capped at 160 chars)
  - `alternates.canonical` and OpenGraph tags
  - JSON-LD `Service` schema injected via `<script type="application/ld+json">`: includes `name`, `description` (first 160 chars), `url`, `provider` (Grainline org), `areaServed` (city/state from buyer's seller profile, or "United States" for national), `category: "Custom Woodworking"`, `offers.@type: "AggregateOffer"` with `lowPrice`/`highPrice` (when set), `priceCurrency: "USD"`, `offerCount: interestedCount`
- Main query now selects `isNational` and `buyer.sellerProfile.{ city, state }` for location resolution

#### Improvements (2026-03-31)
- **Explainer banner** always shown at top of commission board: "How the Commission Room works" (amber card)
- **Better empty state**: heading + description + filled "Post a Request →" button
- **`ImageLightbox` component** (`src/components/ImageLightbox.tsx`) — `"use client"`; thumbnail grid (96×96) + fullscreen modal with keyboard navigation (Arrow keys, Escape), body scroll lock, prev/next buttons, counter; used on commission detail page
- **Interested seller notifications** — PATCH handler in `api/commission/[id]/route.ts` now notifies all sellers who expressed interest when buyer marks FULFILLED or CLOSED; uses `COMMISSION_INTEREST` notification type
- **Interested seller avatars** — `/account/commissions` shows up to 3 stacked avatars + count on each request card
- **Commission Room link** on listing detail page — inside the "Want something custom?" panel, adds "post a request in the Commission Room" link
- **`/account/page.tsx`** — new "Commission Requests" section linking to `/account/commissions` and `/commission`
- **`/account/commissions`** — query expanded to include up to 3 interested seller avatars per request

## Feed Improvements (complete — 2026-03-31)

Post-deployment round 2 fixes and enhancements:

### `/admin/broadcasts` crash fix
- Root cause: inline `onClick={(e) => { if (!confirm(...)) e.preventDefault() }}` on a `<button>` inside a server component — React 19 RSC cannot serialize inline event handler functions
- Fix: extracted delete button into `src/app/admin/broadcasts/DeleteBroadcastButton.tsx` (`"use client"` component); receives `id` and `action` (server action) as props; `page.tsx` passes `deleteBroadcast` server action as a prop

### `SaveBlogButton.tsx` — amber fill when saved
- Saved state now uses amber fill (`fill="#F59E0B"`, `stroke="#D97706"`) with drop shadow — visually distinct from the white unsaved outline on any background
- Unsaved state keeps white outline with drop shadow (unchanged)

### `/account/feed` — infinite scroll with cursor-based API
- **`src/app/api/account/feed/route.ts`** — new protected API route; cursor-based pagination (`?cursor=[ISO timestamp]&limit=20`, 20 items per batch); fetches listings + blog posts + broadcasts from followed sellers in parallel; merges and sorts by date desc; returns `{ items: FeedItem[], nextCursor: string | null, hasMore: boolean }`; 90-day cutoff on first load, cursor filter on subsequent pages; `guildLevel` included on listing/blog items; broadcasts mapped to `broadcastImageUrl` to avoid collision with listing `imageUrl`
- **`src/app/account/feed/FeedClient.tsx`** — new `"use client"` component; `IntersectionObserver` with `rootMargin: "300px"` sentinel triggers next page load before user reaches bottom; skeleton loading state (5 animated placeholder cards); empty state with "Browse Makers →" CTA; error banner with retry; "You're all caught up!" end-of-feed message; `FeedCard` renders listing (amber "New Listing" badge), blog (indigo "New Post" badge), and broadcast (teal "📢 Shop Update") cards with `timeAgo()` relative timestamp helper. Feed and notification relative-time helpers must not render future timestamps as "just now"; if a timestamp is more than 60 seconds in the future, render a calendar date instead of pretending it already happened.
- **`src/app/account/feed/page.tsx`** — rewritten as thin server auth wrapper; checks Clerk session, redirects to sign-in if unauthenticated, renders `<FeedClient />`; all data fetching moved client-side

## Listing Page Overhaul (complete — 2026-03-31)

Full redesign of `src/app/listing/[id]/page.tsx`. Zero TypeScript errors. Deployed.

### Layout changes
- **Breadcrumb** at top: Browse › Category › Title (each segment is a link)
- **`max-w-6xl`** container (wider than before)
- **`lg:grid-cols-2`** two-column layout (left = gallery, right = purchase panel)
- **Description** moved below the two-column area into its own `"About this piece"` section
- **Details table** below description: category (linked), listing type, processing, ships from
- **Map** moved below details (still shows pickup area)
- **"You might also like"** heading added above `SimilarItems`

### `ListingGallery` component (`src/components/ListingGallery.tsx`)
- `"use client"` — manages active photo index + lightbox state
- Main photo: `LISTING_GALLERY_FRAME_HEIGHT` with `object-contain`, so the whole piece shows, subject to Drew's open gallery decision (#1725); `cursor-zoom-in`, photo counter overlay (`1 / N`).
- Click main photo → opens full lightbox with keyboard nav (Arrow keys + Escape)
- Horizontal scrollable thumbnail row below main photo; active thumbnail has `border-neutral-900` highlight
- Lightbox: prev/next buttons, close, counter

### `DescriptionExpander` component (`src/components/DescriptionExpander.tsx`)
- `"use client"` — desktop always shows full text; mobile truncates at 300 chars with "Read more" toggle

### `SellerGallery` component (`src/components/SellerGallery.tsx`)
- `"use client"` — keeps the existing grid layout on seller profile; adds click-to-open lightbox

### `CoverLightbox` component (`src/components/CoverLightbox.tsx`)
- `"use client"` — wraps any single image in a clickable button that opens a fullscreen lightbox; used on blog post cover and seller workshop image

### Purchase panel improvements
- **Price**: `text-3xl font-semibold`
- **Stock status**: rectangular badge (not pill), `In Stock · N available` / `Out of Stock` / `Made to order`
- **Buy buttons**: Buy Now first (full-width black), Add to Cart second (full-width bordered)
- **Gift wrapping notice** shown if seller offers it
- **Seller card**: 56px avatar, display name + Guild badge, tagline, seller star rating + count, city/state with pin icon, "Visit Shop" + Follow + Message buttons in a row

### UI Polish Pass (2026-04-01)
- Main photo: `rounded-lg overflow-hidden` on container
- Thumbnails: `rounded-md` on each thumbnail button
- Status badges ("Made to order", "In Stock", "Out of Stock"): changed from rectangular to `rounded-full` pills
- Purchase panel consolidated: "Want something custom?" panel and seller info card moved inside the main purchase panel as one continuous `card-section bg-white` card, separated by `border-t` dividers
- Tags: changed from square to `rounded-full` pills matching browse/hero tag styling
- Panel background: `bg-stone-50/50` → `card-section bg-white` (design system: never bg-stone-50 or any grey tint on card surfaces)

### SEO
- `generateMetadata` title: `{ absolute: "[Listing Title] by [Seller Name] — Grainline" }`

### Image Lightbox — wired everywhere
- **Review photos** (`ReviewsSection.tsx`) — `ImageLightbox` replaces `<a>` links for both "my review" and all other reviews
- **Review author privacy** (`ReviewsSection.tsx`) — deleted or banned reviewers render as "Former buyer" with `FB` initials; their saved avatar, name, email fallback, and report button are hidden. Do not redact only `deletedAt` without also checking `banned`.
- **Seller gallery** (`seller/[id]/page.tsx`) — `SellerGallery` component (grid layout preserved, click opens lightbox)
- **Seller workshop image** (`seller/[id]/page.tsx`) — `CoverLightbox` component
- **Blog post cover** (`blog/[slug]/page.tsx`) — `CoverLightbox` component

## Commission System Improvements (complete — 2026-03-31)

### Part 3: Commission Chat Card
- **`Message.isSystemMessage Boolean @default(false)`** added to schema; migration `20260331182743_message_system_flag_commission_location`
- **`/api/commission/[id]/interest/route.ts`** — after creating conversation, fire-and-forgets a system message with `kind: "commission_interest_card"` containing: `commissionId`, `commissionTitle`, `sellerName`, `budgetMinCents`, `budgetMaxCents`, `timeline`
- **`ThreadMessages.tsx`** — renders `commission_interest_card` kind as a distinct card: gray left border in teal (`border-l-4 border-teal-400`), "📋 Commission Interest" header, seller name in bold, request title, budget, timeline, "View full request →" link

### Part 4: Commission Location Features
- **Schema** additions on `CommissionRequest`: `isNational Boolean @default(true)`, `lat Float?`, `lng Float?`, `radiusMeters Int? @default(80000)`; same migration as above
- **`/commission/new`** — "Who can see this request?" radio toggle (All makers nationwide / Local makers only); sends `isNational` to API; local scope error shown if buyer has no location set
- **`POST /api/commission`** — reads `isNational`; for local scope: fetches buyer's `sellerProfile.lat/lng`, returns 400 if not set, stores `lat`, `lng`, `isNational: false` on the record
- **Commission board** (`/commission/page.tsx`):
  - `?tab=near` URL param — "Near Me" tab only shown when viewer has location set (from their seller profile)
  - Near Me tab: Haversine raw SQL query; local non-national requests sorted first, then nationals; 80km radius
  - Distance badge on cards: `📍 X mi away` (green pill, shown when `!isNational && distanceMeters < 80000`)
  - `buildHref` preserves the `tab` param across pagination/category changes
  - Near Me SQL rewritten as `$queryRawUnsafe` with positional parameters ($1–$7) to fix crash from conditional SQL fragments in tagged template literal; `LEAST/GREATEST` clamps acos input to prevent NaN

## Bug Fix Session (complete — 2026-03-31)

Nine bugs fixed across listing page, commission room, and seller profile.

### Listing Gallery — lightbox not opening on click
- Root cause: hover overlay `div` (absolute inset-0) was intercepting click events before they reached the `img` tag (which had `onClick`)
- Fix: moved `onClick` to the outer container `div` for reliable click handling; added `pointer-events-none` to the decorative hover overlay

### Lightbox z-index — appears under Leaflet map
- Leaflet tiles render at z-index 200+; lightbox was `z-[200]` causing map to overlap
- Fix: all four lightbox components (`ListingGallery`, `ImageLightbox`, `SellerGallery`, `CoverLightbox`) updated to `z-[9999]`

### Leaflet map z-index — listing page
- Leaflet establishes a stacking context that can overlap other elements
- Fix: map section in `listing/[id]/page.tsx` wrapped in `<div style={{ position: 'relative', zIndex: 0 }}>`

### Mobile swipe support for lightboxes
- Added `touchStartX` / `touchEndX` `useRef` + `onTouchStart`/`onTouchEnd` handlers to `ListingGallery`, `ImageLightbox`, and `SellerGallery`; minimum 50px swipe threshold

### Main photo swipe — changes active index without opening lightbox
- `ListingGallery` main photo container (`src/components/ListingGallery.tsx`): added separate `mainTouchStartX` ref + `mainSwiped` boolean ref
- `handleMainTouchStart` / `handleMainTouchEnd` on the outer container: swipe ≥ 50px → changes `activeIndex` (prev/next photo); sets `mainSwiped = true`
- `onClick` checks `mainSwiped.current` before opening lightbox — if a swipe just occurred, resets the flag and returns early; a tap (< 10px movement) lets the click fire normally and opens the lightbox

### Workshop/story section layout (seller profile)
- Removed workshop image (`CoverLightbox`) from inside the story section
- Story section now only contains `storyTitle` + `storyBody` text
- New "From the Workshop" gallery section renders both `workshopImageUrl` and `galleryImageUrls` via updated `SellerGallery` component

### SellerGallery — combined images
- Updated `SellerGallery` to accept `workshopImageUrl?: string | null` and `images?: string[]`; internally merges them: `[workshopImageUrl, ...images].filter(Boolean)`
- All event handlers and lightbox state updated to use `allImages` length

### Workshop Gallery — dashboard seller settings
- New `GalleryUploader` client component (`src/components/GalleryUploader.tsx`) — shows existing images grid with remove buttons, UploadButton (galleryImage endpoint), hidden inputs per URL
- Added gallery upload section to `dashboard/seller/page.tsx` with heading "Workshop Gallery" and 8-photo max
- `updateSellerProfile` server action now reads `formData.getAll("galleryImageUrls")` and saves to `galleryImageUrls` field

### Duplicate "You might also like" heading
- `SimilarItems` component had its own `<h2>You Might Also Like</h2>` while listing page also had one
- Fix: removed `<h2>` from inside `SimilarItems`; outer `<section>` in listing page retains the heading

### Description field in new listing form
- Added `<textarea name="description">` (6 rows, 2000 char max) between title and price fields in `dashboard/listings/new/page.tsx`; server action already read and saved the field

### Draft system (2026-04-13)
- **Save as Draft button**: uses HTML button `name="saveAsDraft" value="true"` — no client component needed; Publish button uses `value="false"`; `createListing` reads `formData.get("saveAsDraft") === "true"` as FIRST line
- **Listing status**: `status: saveAsDraft ? "DRAFT" : "ACTIVE"` in `prisma.listing.create`
- **Draft redirect**: when `saveAsDraft`, redirects immediately to `/dashboard` after geo-metro mapping — skips ALL side effects (AI review, emails, follower notifications, syncListingsThreshold)
- **chargesEnabled gate**: if `!saveAsDraft && !seller.chargesEnabled` → `redirect("/dashboard/listings/new?error=stripe")`; page shows inline red error when `searchParams.error === "stripe"`; amber banner always shown when `!seller.chargesEnabled` (regardless of error param)
- **Save as Draft always works** regardless of chargesEnabled — sellers can draft listings before connecting Stripe

### Commission Room Near Me crash
- Root cause: `$queryRaw` tagged template literal treats `${}` expressions as SQL parameters; the conditional `${categoryValid ? \`AND cr.category = '${categoryFilter}'\` : \`\`}` was being passed as a bound parameter value instead of raw SQL, causing a PostgreSQL syntax error
- Fix: rewrote both queries (data + count) using `$queryRawUnsafe` with positional parameters; added `LEAST(1.0, GREATEST(-1.0, ...))` clamping on `acos` arguments to prevent NaN
- **Commission Near Me raw SQL**: category filter uses positional parameters (`$8` in select, `$4` in count) — never string interpolation. Direct string interpolation was causing a `$4` syntax error when a category was selected (parameter numbering shifted). Select and count use different variables (`categoryConditionSelect` / `categoryConditionCount`) because their param counts differ.

## User Ban System (complete — 2026-04-01)

### Schema additions on `User`
- `banned Boolean @default(false)`, `bannedAt DateTime?`, `banReason String?`, `bannedBy String?` — set/cleared by admin ban actions
- `adminActions AdminAuditLog[] @relation("AdminActions")` — back-relation

### `AdminAuditLog` model
Full audit trail for admin actions with 24-hour undo window. Fields: `action` (string enum like `BAN_USER`, `APPROVE_LISTING`, etc.), `targetType`, `targetId`, `reason?`, `metadata Json`, `undone Boolean`, `undoneAt?`, `undoneBy?`, `undoneReason?`. Migration: `20260401011017_ban_audit_ai_review_snapshot`.

### `SystemAuditLog` model
Audit trail for automated cron/webhook/system state changes and staff-triggered bulk actions that do not have a human admin undo actor. Fields: `actorType`, `actorId?`, `action`, `targetType`, `targetId`, `reason?`, bounded `metadata Json`, `createdAt`. Migration: `20260529173000_add_system_audit_log`.

### Utilities (`src/lib/`)
- **`audit.ts`** — `logAdminAction(...)` is best-effort and returns `string | null`; use `logAdminActionOrThrow({ client: tx, ... })` for admin state changes that must not commit without an audit row. Listing removal/review, admin order review notes, support/report resolution, review deletion, blog/broadcast deletes, and Guild verification state changes co-commit their audit rows in the same Prisma transaction. `undoAdminAction({ logId, adminId, reason })` validates 24h window, performs action-specific rollback (BAN_USER → guarded unban using `metadata.appliedBannedAt`; legacy/malformed BAN_USER logs without that timestamp fail closed and require the explicit unban workflow; REMOVE_LISTING/HOLD_LISTING → restore `metadata.previousStatus` only through `adminListingUndoState.ts` fail-closed metadata parsing and current listing-state `updateMany` guards), marks log undone, creates `UNDO_*` audit entry. If BAN_USER database undo already succeeded but `UNDO_BAN_USER_CLERK_SYNC_FAILED` is the latest related Clerk sync log, a repeat undo attempt may retry only the Clerk unban step instead of mutating DB state again.
- **`systemAudit.ts`** — `logSystemAction(...)` is best-effort; use `logSystemActionOrThrow({ client: tx, ... })` when an automated/system state transition must not commit without a `SystemAuditLog` row. Do not force cron/webhook actions into `AdminAuditLog.adminId`; that relation intentionally points to real `User` rows for human admin actions and undo semantics.
- **`ban.ts` / `banSideEffectRepair.ts`** — `banUser({ userId, adminId, reason })`: sets banned fields, calls `sellerProfile.updateMany({ chargesEnabled: false, vacationMode: true })`, removes the seller's commission interests and recomputes affected `interestedCount` values, closes `OPEN` and `IN_PROGRESS` buyer commission requests, bulk-flags open seller orders for review with a chunked `UPDATE ... FROM (VALUES ...)` guarded by each order's prior `reviewNeeded` and `reviewNote`, invalidates listing/blog search caches, logs `BAN_USER` action with `appliedBannedAt` and `externalSyncVersion: 1`; buyer warning notifications and checkout-session expiry are non-blocking Sentry-captured side effects so they cannot prevent Clerk session revocation. `BAN_USER` audit metadata stores previous order review-note hash/length and whether the ban marker was added, never the raw admin-written review note text. `BAN_USER_CLERK_SYNC`, `BAN_USER_CLERK_SYNC_FAILED`, and `BAN_USER_CHECKOUT_SESSIONS_EXPIRED` logs for modern bans include `originalActionId`. `/api/cron/ban-side-effects` scans recent modern BAN_USER audit rows and retries missing/failed Clerk ban/session revocation plus checkout-session expiry. `unbanUser(...)`: clears banned fields, restores Stripe if account exists, restores ban-added order review markers only when the current note still matches the hash/length snapshot, invalidates listing/blog search caches, logs `UNBAN_USER`

### API routes
- `POST /api/admin/users/[id]/ban` — ADMIN only; bans user with reason; blocks self-ban and admin-to-admin ban
- `DELETE /api/admin/users/[id]/ban` — ADMIN only; unbans user
- `POST /api/admin/audit/[id]/undo` — ADMIN only; undoes action within 24h window
- `PATCH /api/admin/listings/[id]/review` — ADMIN/EMPLOYEE; `action: "approve"` → ACTIVE + `LISTING_APPROVED` notification; `action: "reject"` → HIDDEN + `LISTING_REJECTED` notification + reason required

### Enforcement
- Browse, homepage and other public listing reads filter through `publicListingWhere()`; the database-maintained `Listing.sellerPubliclyOrderable` mirror goes false when the owner account is inactive
- **Similar items** (`/api/listings/[id]/similar`): `grainline_seller_actor_similar_listing_candidates(text)` owns candidate seller eligibility
- **Seller profile** (`/seller/[id]`): redirects to `/not-found` if `seller.user.banned`
- **`ensureUser`**: throws `"Your account has been suspended. Contact support@thegrainline.com"` if user is banned (sign-in fails gracefully)
- **`/banned` page** (`src/app/banned/page.tsx`): branded suspension page with support email; `robots: { index: false }`

### Client components
- **`BanUserButton`** — inline reason form, POST/DELETE to ban route, closes form after success
- **`UndoActionButton`** — shows "Undo" within 24h, "Expired" after; inline reason form posts to undo route
- **`ReviewListingButtons`** — Approve (no reason needed) / Reject with inline seller-visible reason form; calls `PATCH /api/admin/listings/[id]/review`; calls `router.refresh()` on success

### `LISTING_APPROVED` and `LISTING_REJECTED` notification types
Added to `NotificationType` enum. Sent to seller on admin approve/reject. `createNotification` preference check applies (type string `"LISTING_APPROVED"` / `"LISTING_REJECTED"`).

## AI Listing Review (complete — 2026-04-01)

### Schema additions on `Listing`
- `aiReviewFlags String[] @default([])` — flags returned by AI review
- `aiReviewScore Float?` — confidence score from AI (0.0–1.0)
- `reviewedByAdmin Boolean @default(false)` — set to true on admin approve/reject
- `reviewedAt DateTime?` — timestamp of admin review

### `PENDING_REVIEW` and `REJECTED` listing statuses
`PENDING_REVIEW`: listings held for admin review. Hidden from all public surfaces. Visible to seller (amber "Under Review" badge) and admins in `/admin/review`. Sellers may withdraw a pending listing back to `DRAFT` through `withdrawListingReviewAction` / dashboard `withdrawListingReview`; the final mutation must stay guarded by owner `sellerId`, current `PENDING_REVIEW` status, and `updatedAt`.

`REJECTED`: **SECURITY FIX (2026-04-15)** — admin-rejected listings now use `REJECTED` status (was `HIDDEN`, which let sellers click "Unhide" to bypass moderation). `rejectionReason String?` field added to Listing model. Migration: `20260415050609_add_rejected_listing_status`.

- **Seller sees**: red "Rejected" badge on dashboard + shop page; rejection reason banner on edit page; "Resubmit for Review" button (triggers full AI review again) + Edit + Delete. No Unhide button.
- **`unhideListingAction`** (shop): blocks `REJECTED` status (returns early).
- **`markAvailableAction`** (shop): blocks `REJECTED` status (returns early).
- **`setStatus`** (`dashboard/listings/actions.ts`): blocks `REJECTED` → `ACTIVE` and `REJECTED` → `HIDDEN` transitions (returns early). REJECTED listings show Edit, Preview, Resubmit, Delete on My Listings — no Hide/Unhide/Mark sold.
- **`ResubmitButton`** (`src/components/ResubmitButton.tsx`): "use client" component; calls `publishListingAction` with `useTransition`; shows inline toast. Used on dashboard My Listings for REJECTED status.
- **`publishListingAction`**: clears `rejectionReason` on re-publish; runs full AI review flow.
- **Admin approve** (`/api/admin/listings/[id]/review`): Zod schema fixed — `reason` changed from `.optional()` to `.nullish()` (accepts `null` from `JSON.stringify`). Clears `rejectionReason: null` when approving. Handles PENDING_REVIEW and REJECTED → ACTIVE.
- **Admin reject** (`/api/admin/listings/[id]/review`): sets `status: 'REJECTED'`, saves `rejectionReason`, sends `LISTING_REJECTED` notification with reason.
- **Public surfaces**: seller profile listing query fixed — was `where: { sellerId }` (no status filter, showed REJECTED/HIDDEN/DRAFT on public page). Now uses allowlist: `status: { in: ["ACTIVE", "SOLD", "SOLD_OUT"] }`. All other public queries already filtered by ACTIVE.
- **`DismissibleBanner`** (`src/components/DismissibleBanner.tsx`): "use client" wrapper; localStorage persistence keyed to rejected listing IDs (`dismissed-rejected-ids`). Reappears when a NEW listing gets rejected (new ID not in dismissed set).
- **Full audit (2026-04-15)**: 15 status-change locations found. All 4 seller-accessible paths to ACTIVE check for REJECTED. Admin paths (approve, undo) intentionally bypass.

### `reviewListingWithAI` (`src/lib/ai-review.ts`)
- **Model**: gpt-4o-mini with vision, temperature 0.1, max 700 tokens, OpenAI strict JSON schema response format
- **Prompt-injection hardening**: moderation policy is sent as the system message; seller-submitted listing fields are sent separately in a delimited user message and are treated only as data. The response is constrained with `response_format: { type: "json_schema", strict: true }` and normalized again before use.
- **Text review**: 13 explicit prohibited categories (counterfeit goods, unlicensed IP like Disney/Marvel/sports logos, regulated goods like firearms/tobacco/cannabis/Rx, weapons as weapons, adult content, hate symbols, protected species, medical claims, services disguised as goods, digital-only, mass-produced/dropshipped, scams/spam, non-woodworking primary goods)
- **Image review** (strict mode): up to the full 10-photo listing limit at `detail: "low"`. Rejects: graphics/logos/SVGs/clipart instead of product photos, headshots/portraits without visible product, stock photos, mismatched product images, sexualized content. Single-image listings rejected if image doesn't clearly show described product. When in doubt: reject (seller can resubmit with proper product photos). Includes worked examples of both violations and valid listings in prompt.
- **Description quality**: under 20 chars or no product info → flag `low-quality-description`; 3+ listings with very low quality → reject; missing description → always reject. Flags hold the listing for staff review; there is no publish-with-warning path.
- **Signature**: optional `imageUrls?: string[]` param — backward compatible; callers pass listing photo URLs and `filterAIReviewImageUrls()` caps to the 10-photo listing limit. Returns `{ approved, flags, confidence, reason, altTexts }`.
- **Leniency**: 0-2 listing count = benefit of doubt on borderline cases, 3+ = standard strictness. Always reject clear violations regardless of seller experience.
- **Fallback**: fails closed. Missing `OPENAI_API_KEY`, OpenAI/API errors, parse errors, invalid schema responses, and semantic contradictions such as `approved: true` plus non-empty `flags` return or normalize to `approved: false` with manual-review flags so listings remain held for admin review.
- **Error logging**: duplicate-check, provider/retry, parse/schema, and alt-text generation failures use `logServerError()` with bounded seller/source context. Do not reintroduce raw `console.error(error)` or direct `Sentry.captureException(error)` in AI review paths.
- **Cost control**: create, update, and publish/resubmit entry points are rate limited before AI review; low-detail images are still token-bearing, so keep `filterAIReviewImageUrls()` aligned with the listing photo cap.
- **Callers**: `dashboard/listings/new/page.tsx`, `dashboard/listings/custom/page.tsx`, `seller/[id]/shop/actions.ts` (`publishListingAction`), and `dashboard/listings/[id]/edit/page.tsx` call `reviewListingWithAI()` before public publication or republication.
- **Duplicate detection**: `sellerId` (required) added to function signature. Before OpenAI call, counts listings with same normalized title from the same seller in the last 7 days. 2+ = auto-reject with `duplicate-listing` + `possible-spam` flags, bypasses OpenAI entirely (saves tokens). Uses SellerProfile ID (`seller.id`), not User ID. Create/custom/edit review callers pass the current listing id so the query excludes the listing being reviewed; do not count the just-created or currently edited row as a prior duplicate. Duplicate check wrapped in try/catch — non-fatal on error, continues to AI review.

### Listing creation flow (`dashboard/listings/new/page.tsx`)
After `prisma.listing.create()`, AI review runs async in a try/catch:
1. Fetches seller's total listing count
2. Calls `reviewListingWithAI()`
3. `shouldHold = !aiResult.approved || aiResult.flags.length > 0 || aiResult.confidence < 0.8` — only auto-approves when AI returns approved:true AND zero flags AND confidence >= 0.8. Any flag, low confidence, or rejection → PENDING_REVIEW for admin. AI errors also default to PENDING_REVIEW (not ACTIVE).
4. If hold: updates listing to `PENDING_REVIEW`, saves `aiReviewFlags` + `aiReviewScore`, logs `AI_HOLD_LISTING` audit entry
5. If not held: listing stays `ACTIVE` — only when AI fully clears with no concerns

Dashboard shows amber "Under Review" badge + top-of-section banner when any listings are pending.

### Listing edit re-review
**On ACTIVE listings: Save changes IS the action that persists photo edits and runs AI re-review.** Photo upload / delete / re-crop / reorder / alt-text edits on the edit page are staged client-side in `EditPhotoGrid` and submitted as `photoManifestJson` with the listing form. AI review runs when the seller commits the edit via Save.

Critical UX rule Drew has corrected the implementation on twice already (read this before changing):

- Photos uploaded through `EditPhotoGrid` are R2 uploads only until Save; no `Photo` row is created by upload alone.
- Photo re-crop via `ImageRecropButton`, reorder, delete, and alt-text edits update the staged manifest only. No DB mutation. No status flip. No AI review.
- **Save changes on the edit form (`updateListing`)** persists the text + variants + full photo manifest in one save path AND, if the listing's pre-edit status was ACTIVE, runs `reviewListingWithAI` on the full current content (title, description, price, category, tags, all saved photo URLs). AI approves → listing stays ACTIVE with updated `aiReviewFlags` and `aiReviewScore`. AI flags or errors → flips to PENDING_REVIEW so staff can review. Either way the redirect lands cleanly (see "Edit listing redirect behavior").
- `POST /api/listings/[id]/photos` is intentionally disabled with HTTP 410 so stale clients cannot bypass the Save boundary.

**Do not** make Save bypass review on ACTIVE — that would let sellers swap clean approved photos for arbitrary content without any moderation. **Do not** auto-flip status on photo upload — that's the "kick-out" bug Drew has explicitly flagged multiple times. **Do not** add a separate Publish/Resubmit button on ACTIVE listings — Save covers it, and having both buttons would imply Save bypasses review.

For not-yet-public statuses (DRAFT / HIDDEN / REJECTED) the edit form keeps a separate Publish button which routes through `publishListingAction` (the same AI review pipeline, but it also handles the status transition to ACTIVE on approval).

New listing first publish runs through `createListing` → `reviewListingWithAI` per the original flow.

### Admin review queue (`/admin/review`)
- Shows all `PENDING_REVIEW` listings ordered oldest-first
- Card shows thumbnail, title, seller name, price, date, "First listing" badge, AI flags list, confidence %
- Approve → ACTIVE + seller notification + clear rejectionReason; Reject → REJECTED + seller notification + reason required
- Count badge in admin sidebar and mobile nav

## Listing Snapshot at Purchase (complete — 2026-04-01)

**`OrderItem.listingSnapshot Json?`** — written by `grainline_stripe_checkout_order_create` when the paid order is created. Contains:
```json
{
  "title": "...",
  "description": "...",
  "priceCents": 4500,
  "imageUrls": ["https://..."],
  "category": "FURNITURE",
  "tags": ["walnut", "handmade"],
  "sellerName": "...",
  "capturedAt": "2026-04-01T..."
}
```
Useful for order history display, dispute resolution, and archival even if the listing is later edited or deleted.

## Admin Pages (complete — 2026-04-01)

### `/admin/metrics`

Keep `ADMIN_MARKETPLACE_COHORT_ENABLED` off pending the [reporting gates](docs/deferred-launch-backlog.md#december-13-account-reporting). The administrator and PIN checks precede the restricted read. Weekly accounts count local records, which can lag signup. Preserve suppression across related totals and payment ratios. Compare [shops selling again](docs/marketplace-measurement-20261212.md#shops-selling-again) in fixed UTC periods only. Missing sales do not establish inactivity. The SQL under `docs/rls-drafts` is a rehearsal, with no release authority.

Keep `ADMIN_REFUND_WORKLOAD_ENABLED` off pending [refund reporting review](docs/deferred-launch-backlog.md#december-13-refund-workload). The current count is restricted to administrators with a PIN. It measures paid orders with open work, never money returned. Preserve the separate staff login and keep exact operational counts out of weekly summaries and telemetry.

The [preparation report](docs/marketplace-measurement-20261212.md#order-preparation) groups by the stored deadline. Label purchase can record shipment. Pickup uses readiness. Keep Guild decisions independent. Workshop's `TO_SHIP` and `SENT` groups include pickup. The list's `shipBy` field covers both methods. Keep existing URLs and use the order detail for method-specific instructions.

### `/admin/users`
Keep `ADMIN_SELLER_MILESTONES_ENABLED` off pending the [shop support gates](docs/marketplace-measurement-20261212.md#individual-shop-support). The draft reads dates only on request through the separate staff connection. Never derive login or browsing time from them.

Paginated user table with URL-param search (`?q=` by email or name). Shows name, email, role badge, join date, ban status (with reason and date). Ban/Unban button via `BanUserButton`. ADMIN-only access. 30 users/page.

### `/admin/audit`
Paginated audit log (30/page). Action column color-coded (BAN_USER=red, UNBAN_USER/APPROVE=green, HOLD/AI_HOLD=amber). Shows admin name/email, target type+ID, reason, timestamp. Undo button (within 24h) via `UndoActionButton`.

### `/admin/review`
Review queue for `PENDING_REVIEW` listings. Oldest-first. "First listing" badge, AI flags, confidence score. Approve/Reject via `ReviewListingButtons`. Count badge in sidebar + mobile nav. ADMIN or EMPLOYEE access.

### `/admin/reports`
Reports show reason + details inline. Each report card now includes a contextual link based on `targetType`:
- `SELLER` → "View seller →" to `/seller/[targetId]`
- `LISTING` → "View listing →" to `/listing/[targetId]`
- `MESSAGE_THREAD` → "View thread →" to `/messages/[targetId]`
- `BLOG_POST` → "View post →" to `/blog/[targetId]`
- null → no link shown

### Admin layout + mobile nav updates
- Desktop sidebar: added Review Queue (with `pendingReviewCount` badge), Users, Audit Log links
- Mobile nav: added same three tabs with badge support
- `Eye` icon used for Review Queue, `User` for Users, `Shield` for Audit Log (already imported)
- `pendingReviewCount` added to parallel `Promise.all` in layout; passed to `AdminMobileNav`

### `UserReport` schema (2026-04-13)
Added `targetType String?` and `targetId String?` to `UserReport` model. Migration: `20260413200254_add_user_report_target`. `BlockReportButton` accepts optional `targetType` and `targetId` props and includes them in the POST body. Report API route (`/api/users/[id]/report`) reads and saves both fields. Wired on:
- `seller/[id]/page.tsx` → `targetType="SELLER_PROFILE" targetId={seller.id}`
- `messages/[id]/page.tsx` → `targetType="MESSAGE_THREAD" targetId={id}` (conversation ID)
- `listing/[id]/page.tsx` → `targetType="LISTING" targetId={listing.id}` (added BlockReportButton to seller card, gated on `meId && !isOwnListing`)

## Metro Geography Infrastructure (complete — 2026-04-01)

Data layer for city-level SEO pages. No page routes yet — pages are built in the next session.

### `Metro` model (`prisma/schema.prisma`)
- `id`, `slug` (unique, e.g. `"austin-tx"`), `name`, `state`, `latitude`, `longitude`, `radiusMiles Int @default(45)`, `isActive Boolean @default(true)`, `createdAt`, `updatedAt`
- **Self-relation**: `parentMetroId String?` → `Metro?` (child metros roll up to a parent major metro). A metro with no parent is a major metro.
- Back-relations on `Listing`, `CommissionRequest`, and `SellerProfile` (both `metro` and `cityMetro` variants)
- Migration: `20260401060322_add_metro_geography`

### Two-tier structure
- **Major metros** — no parent (e.g. `austin-tx`, `houston-tx`, `dallas-tx`)
- **Child metros** — point to a parent (e.g. `katy-tx → houston-tx`, `round-rock-tx → austin-tx`)
- A point matches a metro when it falls within that metro's `radiusMiles` radius (Haversine)

### Fields added
- `Listing`: `metroId String?` (major metro), `cityMetroId String?` (specific child metro)
- `CommissionRequest`: same two fields
- `SellerProfile`: same two fields
- All set automatically on create; left null if outside all metro areas or if geo-mapping fails

### Seed data (`prisma/seeds/metros.ts`)
20 Texas metros: 7 major (Austin, Houston, Dallas, San Antonio, Fort Worth, College Station, Waco) + 13 children. Run with:
```
npm run seed:metros
```

### `src/lib/geo-metro.ts`
- **`findNearestMetro(lat, lng)`** — checks child metros first (more specific), then majors; returns `{ cityMetro, majorMetro }` within radius
- **`mapToMetros(lat, lng)`** — **legacy function**, do not use in new code; kept for reference only. Use `findOrCreateMetro` instead.
- **`findOrCreateMetro(lat, lng, publicLocality?)`** — **primary mapping function** for all new code: matches nearby metros locally through `findNearestMetro`. It creates a metro only from an explicit public city and state through `geocodePublicLocality`, then `prisma.metro.upsert` with slug format `city-name-xx`. Exact coordinates never go to Nominatim. Logs only `[geo-metro] Auto-created metro` without slug/city/state locality detail so onboarding timing cannot be correlated with a specific seller geography in logs. Returns `{ metroId, cityMetroId }` — always non-throwing (wrapped in try/catch at every call site).
- **`isMetroSlug(slug)`** — returns `true` if slug matches `/^[a-z][a-z0-9-]+-[a-z]{2}$/`; used in dynamic routes to distinguish metro slugs from CUIDs

### `src/lib/reverse-geocode.ts`
- **`geocodePublicLocality(city, state)`** — forward-geocodes an explicit public US city and state through Nominatim; `User-Agent: Grainline/1.0 (thegrainline.com)`; returns `{ city, state, stateCode, latitude, longitude }` with rounded coordinates, or `null` on failure. There is no reverse geocoding in `src`.
- **Throttle**: `throttledFetch` must acquire the shared Redis lock `reverse-geocode:nominatim:lock` before calling Nominatim. `waitForNominatimSharedThrottle()` in `src/lib/nominatimThrottleState.ts` owns the 1.1s TTL, bounded retry count, and fail-closed behavior. If Redis is unavailable or the shared lock stays contended after bounded retries, fail closed by returning `null` and logging to Sentry; do not fall back to per-instance local throttling because Vercel has multiple instances and Nominatim's policy is global to Grainline.
- State names normalize through `normalizeUsState()` in `usStates.ts`; unknown states return `null`

### Auto-mapping on create
- **Listings** (`dashboard/listings/new/page.tsx`) — after create, reads the seller's coordinates through `sellerOwnerListingMetroSource()`, calls `findOrCreateMetro` with no public locality, so it only matches existing metros, and updates the listing. Non-fatal try/catch.
- **Commission requests** (`api/commission/route.ts`) — after create, if `lat`/`lng` set (local scope requests), calls `findOrCreateMetro` with no public locality, so it only matches existing metros and never creates one. Non-fatal try/catch.
- **Seller profile settings** (`dashboard/seller/page.tsx`) — after the save, if lat/lng is set, calls `findOrCreateMetro` with the seller's public city and state, and updates `metroId`/`cityMetroId` through `updateSellerOwnerMetroAssignment()`. This is the only caller that can create a metro. Non-fatal try/catch.

### Backfill script (`scripts/backfill-metros.ts`)
One-time script — finds all existing listings, commissions, and seller profiles with coordinates but no `metroId`. For each coordinate, uses inline `resolveMetros` first; if nothing found, its `nominatimReverse` sends the exact coordinates to public Nominatim, which breaks the rule above. Do not run it until that is removed or converted. Old command:
```
npx dotenv-cli -e .env -- npx ts-node --transpile-only scripts/backfill-metros.ts
```
Result on first run: 4 sellers, 20 listings updated; 0 commissions (none had local coordinates).

### Metro slug format
`<city-name>-<two-letter-state>` — all lowercase, hyphens for spaces (e.g. `the-woodlands-tx`). `isMetroSlug()` validates this format using `/^[a-z][a-z0-9-]+-[a-z]{2}$/`.

## City SEO Pages (complete — 2026-04-01)

Built on top of the metro geography infrastructure. All pages are public (middleware updated).

### Route structure and conflict resolution

| Route | File | Notes |
|---|---|---|
| `/browse/[metroSlug]` | `src/app/browse/[metroSlug]/page.tsx` | City listings grid |
| `/browse/[metroSlug]/[category]` | `src/app/browse/[metroSlug]/[category]/page.tsx` | City + category filter |
| `/commission/[param]` | `src/app/commission/[param]/page.tsx` | **Merged route** — see below |
| `/makers/[metroSlug]` | `src/app/makers/[metroSlug]/page.tsx` | City sellers directory |

**Commission route conflict resolution**: `/commission/[id]` (CUID) and `/commission/[metroSlug]` (metro slug) would be the same dynamic segment. Solution: single `[param]` route at `src/app/commission/[param]/page.tsx` that calls `isMetroSlug(param)` at the top. If true → renders metro commissions page. If false → renders existing commission detail page (original `[id]` logic). The old `src/app/commission/[id]/` directory was deleted; `MarkStatusButtons.tsx` was moved to `[param]/`.

### Query logic
- **Major metro** (no `parentMetroId`): queries by `metroId = metro.id` — captures all listings in the area including child cities
- **Child metro**: queries by `cityMetroId = metro.id` — shows only items mapped to that specific city

### No generateStaticParams on per-viewer pages
Commission, metro browse and metro maker pages read the signed-in viewer, so they are dynamic. An empty static-params list at build time would leave them static, and `auth()` would then answer 500 at request time. Do not add it back. If navigated to directly, an empty metro renders the empty-city variant with a commission CTA.

### Metadata per city page

**Browse**: `Handmade Woodworking in [City], [State] | Grainline` — description pulls live listing/seller counts

**Commission metro**: `Custom Woodworking Commissions in [City], [State] | Grainline`

**Makers**: `Woodworkers & Furniture Makers in [City], [State] | Grainline`

All have `alternates.canonical` and OpenGraph tags.

### JSON-LD structured data
- **Browse + commission metro**: `ItemList` schema with up to 10 `ListItem` entries (name, URL, image, offer price)
- **Makers**: `ItemList` of `LocalBusiness` entries with address, description, and `knowsAbout: "Handmade Woodworking"`
- **All city pages**: `BreadcrumbList` — Home → Browse/State → State → City

### Unique intro copy
- Browse with content: "Discover X handmade pieces from Y local makers in City, State. From custom furniture to kitchen accessories, connect directly with makers in the City area."
- Browse empty: "Custom woodworking in City — makers coming soon. Post a commission request…"
- Commission, Makers: similar dynamic patterns pulling live counts

### Nearby areas internal linking
- Major metro page: shows child metros that have content (e.g. Austin → Round Rock, Cedar Park…)
- Child metro page: shows siblings (same parent) + parent metro
- Only metros with active listings/sellers shown. Creates a crawlable geographic link network.

### National browse page additions
- **"Browse by city"** section added at the bottom of `/browse` — grouped by major metro with children listed under each. Only shows metros with active listings. Crawlable `<a>` links for Google discovery.

### Sitemap priorities

| Route | Priority | Frequency |
|---|---|---|
| `/browse/[metroSlug]` — major metro | 0.8 | weekly |
| `/browse/[metroSlug]` — child metro | 0.6 | weekly |
| `/browse/[metroSlug]/[category]` | 0.5 | weekly |
| `/makers/[metroSlug]` | 0.6 | monthly |
| `/commission/[metroSlug]` | 0.6 | weekly |

Only metros with active listings/sellers/commissions are included. `BASE_URL` corrected from `grainline.co` → `https://thegrainline.com` across the entire sitemap.

### Internal linking (SEO crawl graph)

- **Listing detail** → links to `/browse/[metro]` ("Browse all pieces in [City]") in Details section
- **Commission detail** → links to `/commission/[metro]` ("More commissions in [City]") in the aside
- **Seller profile** → links to `/makers/[metro]` ("More makers in [City]") near the location chip
- **Nearby areas** on city pages creates a dense geographic crawl graph (major → children, child → siblings + parent)
- **National `/browse`** has "Browse by city" section at bottom with all metros grouped by major metro

### Dynamic footer

`src/app/layout.tsx` footer queries `Metro` for all `isActive` metros with at least 1 active listing; renders them as linked text under "Browse by City". Only present on pages that use the root layout (all public pages).

## UI Polish Summary (complete — 2026-04-01)

Full visual polish pass across all pages. All changes were CSS/class-only (no logic or feature changes).

### Global
- Body background: `bg-[#F7F5F0]` (warm cream) — set on `<body>` in `layout.tsx`
- Global button base: `button { border-radius: 0.375rem }` in `globals.css` (overridden by `.rounded-full` for pills)
- Horizontal scroll containers: `pb-0` — eliminates cream strip at bottom of scroll rows

### Homepage (`src/app/page.tsx`)
- Removed `<Logs>` icon from "Fresh from the Workshop" heading; removed `<Heart>` icon from "Buyer Favorites" heading — clean serif text only
- Card info sections: `bg-stone-50` → `bg-white` on all horizontal scroll cards
- Section spacing: `space-y-16` → `space-y-10` on main content container (eliminates oversized gaps)
- "From Your Makers" scroll row: `pb-2` → `pb-0`
- Scroll container `bg-white` added to Fresh from the Workshop `<ul>`, Buyer Favorites `<ul>`, and From Your Makers `<ul>` — prevents page cream background from showing through gaps between cards
- **Alternating warm section backgrounds**: "Meet a Maker" and "Stories from the Workshop" `ScrollSection` wrappers get `bg-amber-50/30 rounded-xl px-4 py-6 -mx-4` for subtle warm tint (hero, stats bar, map, newsletter sections unchanged)
- Category tiles updated: TOOLS → "Home & Office" (`Box` icon), STORAGE → "Gifts" (`Gift` icon), added ART (`Palette`), OUTDOOR (`TreePine`); removed OTHER; now 8 tiles + "Browse all" (9 total); grid updated to `sm:grid-cols-9`

### Browse (`src/app/browse/page.tsx`)
- h1 "Browse": added `font-display`
- ListCard thumbnail: changed from fixed `w-28 h-28` square → full-height left column (`relative w-40 sm:w-48`, `absolute inset-0 h-full w-full object-cover`)
- ClickTracker wrapper: removed `p-4` so image bleeds to card edges

### Listing detail (`src/app/listing/[id]/page.tsx`)
- Buy Now, Sign-in-to-buy, Add to Cart, Visit Shop, Message maker buttons: all got `rounded-md`
- Section headings "About this piece", "Details", "You might also like": all got `font-display`

### Account page (`src/app/account/page.tsx`)
- h1 + all h2 section headings: added `font-display`
- Order list: `<ul className="space-y-3">` → `<ul className="card-section divide-y divide-neutral-100">` with borderless `<li>` items
- Following/Commission/Settings/Workshop sections: `border border-neutral-200` → `card-section`
- Saved items cards: `border border-neutral-200` → `card-listing`; info div: `bg-stone-50` → `bg-white`
- Saved items scroll row: `pb-2` → `pb-0`
- Saved items scroll container: `<div>` → `<ul>` with `bg-white`; cards wrapped in `ClickTracker`; Link moved inside ClickTracker to avoid nested-interactive violation

### Account saved (`src/app/account/saved/page.tsx`)
- Listing card `<li>`: → `card-listing hover:shadow-md`
- Image: fixed `h-40` → `aspect-[4/3] object-cover`
- Info div: `bg-stone-50` → `bg-white`

### Feed (`src/app/account/feed/FeedClient.tsx`)
- h1 "Your Feed": added `font-display`
- Listing and blog FeedCards: `border border-neutral-200` → `card-listing`; images → `aspect-[4/3] object-cover`; info divs: `bg-stone-50` → `bg-white`
- Broadcast FeedCard: `border border-teal-200 bg-teal-50` → `card-section`; neutralized header border and text colors; kept teal only on "📢 Shop Update" badge text

### Messages inbox (`src/app/messages/page.tsx`)
- h1 "Messages": added `font-display`
- `formatSnippet` function: uses persisted `Message.kind` for structured message previews (commission interest card, custom order request, custom listing link) instead of inferring from arbitrary JSON body shape.
- Mobile filter buttons: `flex flex-wrap gap-2` for proper wrapping on small screens
- Search input: `rounded-md` border container

### Account page polish (2026-04-01)
- Workshop action buttons: added `rounded-md` per design system button standard
- Order list, sections: `card-section` class applied consistently

### Commission Room (`src/app/commission/page.tsx`)
- h1: added `font-display`
- Explainer banner: softened from solid amber to `border border-amber-200/60 rounded-lg`
- "Post a Request" buttons (header + empty state): added `rounded-md`

### Dashboard (`src/app/dashboard/page.tsx`)
- h1 "Workshop — [name]": added `font-display`
- "My Listings" and "Saved Searches" h2s: added `font-display`

## ListingCard Redesign (complete — 2026-04-09)

Single-file redesign applied to `src/components/ListingCard.tsx`, propagating to all migrated call sites:
- Photo: `rounded-2xl overflow-hidden aspect-[4/5] group-hover:scale-105` — portrait product crop, rounded, subtle zoom on hover
- No card border or bg-white background — text floats on page background
- Title: `line-clamp-1` (single line, truncated with ellipsis) — prevents height mismatches between cards in grid/scroll rows
- Single star rating: `★ 4.8 (12)` replaces five-star StarsInline on all cards
- City/state location line below price
- Status badges (Made to order / Ready to ship) removed from cards — only on listing detail page
- Seller name as plain text link (no avatar chip)
- GuildBadge: 40px right-aligned in metadata area via two-column flex layout (superseded 2026-10-27: 20px inline in the maker row)
- FavoriteButton: no background circle — grey heart shape behind white outline for visibility, `drop-shadow` for depth on all photo backgrounds
- Browse grid gap: `gap-x-4 gap-y-8`
- scroll ul bg-white removed from homepage Fresh + Favorites containers (already absent)
- Five-star StarsInline preserved on listing detail page only

## Layout & Polish Pass (complete — 2026-04-09)

- Browse + Listing: gradient moved outside max-w constraint — now full-screen width
- All listing surfaces: max-w-6xl → max-w-7xl (1280px)
- Browse grid: xl:grid-cols-4 (4 columns on very wide screens only)
- Browse FilterSidebar: sticky top-4 self-start (historical; the column is no longer sticky)
- ListingCard: seller avatar removed — seller name as plain text link
- ListingCard: hover photo swap — shows second listing photo on hover when available
- ListingCard: `secondPhotoUrl?: string | null` added to `ListingCardData` type
- Homepage scroll rows: `ScrollFadeRow` component (`src/components/ScrollFadeRow.tsx`) wraps Fresh, Favorites, From Your Makers. Right edge fade always visible; left edge fade only appears after `scrollLeft > 0` via `data-scrolled` attribute. CSS in `globals.css` `.scroll-fade-edges`.
- From Your Makers: bg-white removed from scroll ul for consistency
- Browse + page.tsx photo queries: `take: 2` to enable hover swap

## Mobile Media + Card Layout + Gradient Fix (2026-04-09, historical)

- The former multi-tile homepage media width fix from this pass is obsolete; that component was removed. The current homepage media contract is the single-photo hero documented below, and the old tiled layout must not be restored from this history note.
- Browse gradient: softened to from-amber-50/30 via-amber-50/10 to match header seamlessly
- ListingCard: badge moved to photo overlay bottom-left (bg-black/70 solid, green/amber text)
- ListingCard: metadata collapsed to 3 lines — title / price+rating inline / location·seller (superseded 2026-10-27: maker · Guild badge · location)
- ListingCard: fixed nested Link bug — location+seller row is a sibling div not inside listing Link

## Message + Mobile Fixes (2026-04-10)

- seller/[id]/page.tsx: featured/all listings use fixed flex widths — fixes mobile card stretch with the current listing-card aspect ratio
- ActionForm.tsx: useEffect dependency [state?.ok] → [state] — fixes repeat sends not clearing MessageComposer
- MessageComposer.tsx: actionform:ok handler explicitly resets textarea DOM value + height — fixes emoji residue after send
- ThreadMessages.tsx: 500ms fallback setTimeout after initial requestAnimationFrame scroll — fixes mobile loading at top of thread
- MessageComposer: Enter sends, Shift+Enter newline, auto-grow up to 160px max-height, resets to single row after send
- ThreadMessages: text-left inside bubbles, break-words, desktop-only card styling (mobile full-bleed), pb-8 on scroll container
- ThreadMessages: break-all (was break-words) to break mid-word on long strings; scroll-after-send uses 200ms setTimeout to wait for DOM render
- Map page: AllSellersMap fits the maker pins on load (padding 60, max zoom 9). With no pins it opens at center [-96, 38] zoom 3; a `?near=` link keeps its own center and zoom

## Listing Page + UX Polish (2026-04-10)

- listing/[id]/page.tsx: Shop Policies accordion added before SimilarItems — shows returnPolicy, shippingPolicy, customOrderPolicy; no query change (seller fully included already)
- page.tsx: Hero text changed to "Buy handmade. Buy local. Buy quality." with updated subheading
- globals.css: scroll-fade-edges updated — right fade always visible, left fade only when `data-scrolled="true"` (set by `ScrollFadeRow` component on scroll)
- src/app/about/page.tsx: About page with live stats, story sections, maker + buyer CTAs; added to isPublic middleware and footer

## Social Features (2026-04-10)

### Block/Report Users
- `Block` model + `UserReport` model added to schema; migration: `add_block_report`
- Block enforcement: `sendMessage` server action checks `Block` table before sending — returns `{ ok: false, error: "blocked" }`
- Block enforcement: follow API rejects if either user has blocked the other
- `POST/DELETE /api/users/[id]/block` — upsert/delete Block record
- `POST /api/users/[id]/report` — creates UserReport; rate limited 5/hr (`reportRatelimit`)
- `reportRatelimit` added to `src/lib/ratelimit.ts`
- `BlockReportButton` (`src/components/BlockReportButton.tsx`) — ••• menu with block/unblock + report with reason + details; wired into `seller/[id]/page.tsx` and `messages/[id]/page.tsx`; **dropdown direction fix** (2026-04-13): `triggerRef = useRef<HTMLButtonElement>()` on trigger, `getBoundingClientRect()` in `handleOpen()` measures position before opening, `openUpward ? "bottom-full mb-1" : "top-full mt-1"` classes applied; report label: "Report this listing" (LISTING), "Report this conversation" (MESSAGE_THREAD), "Report [name]" (default)
- `POST /api/admin/reports/[id]/resolve` — marks resolved, logs `RESOLVE_REPORT` to audit

### My Reviews
- `src/app/account/reviews/page.tsx` — buyer's review history with listing photo, stars, comment, seller reply
- Linked from `account/page.tsx` as new Section 4

### Admin Reports Queue
- `src/app/admin/reports/page.tsx` — unresolved reports with reporter/reported names, reason, resolve button; reported user name is a Link to `/admin/users?q=<email>` for quick lookup
- `ResolveReportButton` (`src/components/admin/ResolveReportButton.tsx`) + resolve API route
- Reports link added to admin sidebar + mobile nav

## Admin Capabilities (2026-04-10)

- DELETE /api/admin/reviews/[id] — hard delete review; logged as DELETE_REVIEW in AdminAuditLog
- DELETE /api/admin/listings/[id] — soft delete (status=HIDDEN); logged as REMOVE_LISTING; no migration needed
- POST /api/admin/email — ADMIN-only; rate limited 10/hr via adminEmailRatelimit; Resend email with Grainline template
- adminEmailRatelimit added to src/lib/ratelimit.ts (slidingWindow 10/1h)
- src/app/admin/reviews/page.tsx — all reviews list with delete buttons (100 most recent)
- SellerRatingSummary transaction rule: review create, buyer review edit/delete, and admin review delete call `refreshSellerRatingSummary(sellerProfileId, tx)` inside the same Prisma transaction as the review mutation. `refreshSellerRatingSummary()` takes a seller-scoped advisory transaction lock before aggregating/upserting, and wraps itself in a transaction when no transaction client is provided. Do not move the rating-summary refresh back outside the transaction or remove the lock; concurrent reviews can otherwise write stale public rating/Guild metric state until the next refresh.
- DeleteReviewButton, DeleteListingButton, AdminEmailForm in src/components/admin/
- AdminEmailForm: expand/collapse pattern, collapses after successful send
- Admin sidebar + mobile nav updated with Reviews link

## Shared ListingCard Component (complete — refactor)

`src/components/ListingCard.tsx` — `"use client"` shared card component used across all listing grid/scroll surfaces. Zero visual changes from prior inline implementations.

### `ListingCardData` type
```ts
export type ListingCardData = {
  id, title, priceCents, currency, status, listingType, stockQuantity?,
  photoUrl, seller: { id, displayName, avatarImageUrl, guildLevel, city, state, acceptingNewOrders },
  rating?: { avg, count } | null
}
```

### Props
- `listing: ListingCardData`
- `initialSaved: boolean`
- `variant: "grid" | "scroll"` — grid: full `card-listing` with seller chip + GuildBadge + acceptingNewOrders badge; scroll: compact `w-full` card for horizontal scroll rows

### Migrated call sites (7 total)
| File | Variant | Notes |
|---|---|---|
| `browse/page.tsx` | `grid` | Inside `GridCard` wrapper which provides its own ClickTracker; outer ClickTracker removed from call site |
| `page.tsx` (homepage) | `scroll` | Fresh from the Workshop + Buyer Favorites horizontal rows; ClickTracker stays at call site as `<li>` |
| `account/saved/page.tsx` | `grid` | Added `listingType`, `stockQuantity`, `guildLevel`, `city`, `state`, `acceptingNewOrders` to Prisma select |
| `seller/[id]/shop/page.tsx` | `grid` | Seller chip data from page-level `seller` object |
| `seller/[id]/page.tsx` | `grid` | Featured Work + All Listings; seller chip data from page-level `seller` object |
| `browse/[metroSlug]/page.tsx` | `grid` | Added `status`, `listingType`, `stockQuantity`, `city`, `state`, `acceptingNewOrders` to Prisma select |
| `browse/[metroSlug]/[category]/page.tsx` | `grid` | Same field additions |

### ClickTracker nesting rule
`ClickTracker` renders as a `<li>`. When the component providing the card (e.g. `GridCard` in browse) includes its own `ClickTracker`, the outer `<ClickTracker>` at the call site must be removed. For scroll-variant cards, `ClickTracker` stays at the call site and `ListingCard` renders an inner `<div>`.

## Block Filtering (complete — 2026-04-13)

Mutual block filtering applied to all public surfaces. When user A blocks user B (or is blocked by B), neither can see the other's content anywhere on the platform.

### Utility (`src/lib/blocks.ts`)
- **`getBlockedUserIdsFor(meId)`** — queries `Block` table bidirectionally, returns `Set<string>` of all user IDs that are either blocking or blocked by the given user; both sides of each block row must have `deletedAt: null` so deleted-account edges do not keep hiding unrelated future/recreated profiles
- **`getBlockedSellerProfileIdsFor(meId)`** — calls `getBlockedUserIdsFor`, maps user IDs to SellerProfile IDs
- Account deletion removes blocks created by the deleted user (`blockerId`) but preserves incoming block rows created by other users. Do not delete incoming blocks during privacy cleanup; the block filters ignore deleted-account edges through their `deletedAt: null` joins.

### Pattern rules
- Prisma: `...(list.length > 0 ? { field: { notIn: list } } : {})` — never passes `notIn: []`
- Raw SQL: skip when empty; use `!= ALL(${array})` template parameter when non-empty
- Never applied to admin surfaces or order history

### Surfaces covered (12)

| Surface | File | What changes |
|---|---|---|
| Browse | `browse/page.tsx` | `sellerId: { notIn: blockedSellerIds }` on main query; preserved through sellerIdFilters merge |
| Homepage | `page.tsx` | `fresh`, `topSaved`, `fromYourMakers` recentListings/recentPosts |
| Seller profile | `seller/[id]/page.tsx` | Returns "not available" page with "Browse other makers →" (not 404) |
| Messages inbox | `messages/page.tsx` | Post-fetch `convos.filter()` by other participant |
| Blog index | `blog/page.tsx` | `authorId: { notIn: [...] }` in `baseFilters` — applies to both GIN + standard query paths |
| Blog post | `blog/[slug]/page.tsx` | `notFound()` if post author is in blocked set |
| Feed API | `api/account/feed/route.ts` | Filters `sellerIds` from follows before all three parallel queries |
| Makers map | `map/page.tsx` | `id: { notIn: blockedSellerIds }` on sellerProfile query |
| Search suggestions | `api/search/suggestions/route.ts` | Prisma `listings` query + two conditional raw SQL paths (tagRows, fuzzyRows) |
| Metro browse | `browse/[metroSlug]/page.tsx` + `[metroSlug]/[category]/page.tsx` | `sellerId: { notIn: blockedSellerIds }` in `listingWhere` |
| Commission board | `commission/page.tsx` | Standard Prisma path: `buyerId: { notIn: [...] }`; near-me raw SQL path: post-filter `rawResults` (added `u.id AS "buyerId"` to SELECT) |
| Reviews | `ReviewsSection.tsx` + `listing/[id]/page.tsx` | Added `blockedUserIds?: string[]` prop; `reviewerId: { notIn: blockedUserIds }` on review query |
| Homepage MakersMapSection | `page.tsx` | `id: { notIn: blockedSellerIds }` on mapRows sellerProfile query |
| Homepage Stories (blog) | `page.tsx` | `authorId: { notIn: [...blockedUserIds] }` on recentBlogPosts query; added `getBlockedUserIdsFor` import |
| Listing detail | `listing/[id]/page.tsx` + `SimilarMakers.tsx` | Returns "not available" page (not 404) if seller user is in blocked set; similar-maker recommendations bind to the visible listing and enforce reciprocal blocks inside the database authority |
| Saved items | `account/saved/page.tsx` | `listing: { sellerId: { notIn: blockedSellerIds } }` on favorites query |

### `/account/blocked` page (complete — 2026-04-13)
- `src/app/account/blocked/page.tsx` — server component; lists all blocks WHERE `blockerId = me.id` (only blocks YOU created); shows avatar + name per row; Unblock button submits to server action
- `src/app/account/blocked/actions.ts` — `unblockUser(blockedId)` server action; verifies ownership before `deleteMany`; `revalidatePath("/account/blocked")`
- Form uses `action={unblockUser.bind(null, b.blockedId)}` pattern (no inline closure)
- Linked from `/account` page inside the My Reviews section (same card, `block` links)
- Card layout matches `/account/reviews` exactly (`card-section p-4 flex gap-4`)

### Auth pattern for server components
When auth() was positioned after the queries that need block filtering, it was moved to before those queries. The resolved `meDbId` is reused in downstream savedSet / favorites logic to eliminate redundant DB lookups.

## Bug Fixes (2026-04-13)

Seven bugs fixed across seller shop, dashboard, and blog pages. Zero TypeScript errors. Deployed.

- **Remove custom photo button did nothing** (`dashboard/profile/page.tsx`): Root cause was nested `<form>` elements — the remove button was inside `<form action={removeSellerAvatar}>` nested inside `<form action={updateSellerProfile}>`. HTML discards inner forms; the button submitted the outer form instead. Fix: extracted `RemoveAvatarButton.tsx` (`"use client"`) with `type="button"` that calls the server action directly and calls `router.refresh()` to force RSC re-render.

- **Dashboard listing cards not clickable** (`dashboard/page.tsx`): Non-draft listings (ACTIVE, HIDDEN, SOLD, SOLD_OUT, PENDING_REVIEW) had no clickable link on photo or title. Fixed by wrapping photo in `<Link href={/listing/${l.id}}>` and title text in a separate `<Link>` for non-DRAFT statuses. DRAFT listings keep only the existing "Preview →" link.

- **Shop page draft cards missing preview banner** (`seller/[id]/shop/page.tsx`, `components/ListingCard.tsx`): Added `href?: string` prop to `ListingCard`; `listingHref = href ?? /listing/${l.id}`. Shop page passes `href={/listing/${l.id}?preview=1}` for owner+DRAFT listings.

- **publishListingAction missing chargesEnabled check** (`seller/[id]/shop/actions.ts`, `ShopListingActions.tsx`): Added `chargesEnabled` guard BEFORE the try/catch in `publishListingAction` so it throws to the client. Added try/catch to the Publish button's `startTransition` handler in `ShopListingActions.tsx` — shows error message as toast (e.g. "Connect your bank account in Shop Settings to publish.").

- **SOLD listings had no way to relist** (`seller/[id]/shop/actions.ts`, `ShopListingActions.tsx`): Added `markAvailableAction` (sets ACTIVE, syncThreshold, revalidates shop + dashboard). Added "Mark available" button shown for SOLD status only.

- **HIDDEN listings showed both Publish and Unhide** (`ShopListingActions.tsx`): Rewrote per-status button logic. Final matrix: ACTIVE → Hide, Mark sold, Delete; HIDDEN → Unhide, Delete; DRAFT → Publish, Delete; PENDING_REVIEW → (nothing, Edit only); SOLD → Mark available, Delete; SOLD_OUT → Delete. Edit link always shown. Delete hidden from PENDING_REVIEW only.

- **Blog post author avatar used Clerk image only** (`blog/[slug]/page.tsx`): Added `sellerProfile: { select: { avatarImageUrl, displayName } }` to the `author` select. Updated resolution: `authorAvatar = post.author.sellerProfile?.avatarImageUrl ?? post.author.imageUrl`; `authorName = post.author.sellerProfile?.displayName ?? post.author.name ?? "Staff"`. No layout changes.

## SEO & Styling Audit Fixes (complete — 2026-04-16)

Six fixes applied across SEO gaps and card-section styling consistency. Zero TypeScript errors.

### SEO FIX 1: "More from this maker" on listing detail
- `src/app/listing/[id]/page.tsx` — added `moreFromSeller` query (up to 4 ACTIVE non-private listings from same seller, ordered by `qualityScore desc`, excluding current listing) to the existing `Promise.all` alongside rating aggregates
- New section rendered between "About this piece"/"Details"/"Shop Policies" and "You might also like" (SimilarItems): 2x4 grid of seller's other listings with rounded photo, title, price
- Creates strong internal links between a seller's listings, improving crawl depth and cross-sell

### SEO FIX 2: Blocked pages return 404 instead of thin 200
- `src/app/listing/[id]/page.tsx` — blocked-seller check now calls `notFound()` instead of rendering a thin `<main>` with "This listing is not available" (was indexable 200 with zero content)
- `src/app/seller/[id]/page.tsx` — same fix for blocked seller profiles

### SEO FIX 3: Browse category title redundancy removed
- `src/app/browse/page.tsx` `generateMetadata` — category title changed from `${label} — Handmade Woodworking` (redundant "Handmade X — Handmade Woodworking") to `Handmade ${label} | Grainline`
- Search results title changed from `Search results for "${q}"` to `${q} — Handmade Woodworking | Grainline` (adds brand, removes generic prefix)

### SEO FIX 4: Blog OG image fallback
- `src/app/blog/[slug]/page.tsx` `generateMetadata` — when no `coverImageUrl` exists, OG images now fall back to `https://thegrainline.com/og-image.jpg` instead of `undefined`
- Twitter card images also use the same fallback

### SEO FIX 5: Seller profile city browse link
- `src/app/seller/[id]/page.tsx` — added a second link below "More makers in [City]" that reads "Browse [City], [State] listings →" linking to `/browse/[metroSlug]`
- Creates bidirectional internal links between seller profiles and city browse pages

### STYLING FIX 6: card-section/card-listing migration (9 files)
Replaced raw `rounded-xl border` / `rounded-xl border bg-white` / `border border-neutral-200` with design system classes:

| File | What changed |
|---|---|
| `checkout/success/page.tsx` | Receipt section: `rounded-xl border bg-white` → `card-section` |
| `blog/[slug]/page.tsx` | Featured listing cards + related post cards: `rounded-xl border overflow-hidden hover:shadow-sm` → `card-listing` |
| `commission/[param]/page.tsx` | Empty state container: `border border-neutral-200 p-8` → `card-section p-8` |
| `account/feed/FeedClient.tsx` | Skeleton cards: `border border-neutral-200` → `card-section` |
| `dashboard/verification/page.tsx` | Eligibility checklist, application forms, metrics info boxes: 6 instances of `rounded-xl border` → `card-section` |
| `admin/broadcasts/page.tsx` | Empty state + broadcast cards: `rounded-xl border` → `card-section` |
| `admin/blog/page.tsx` | Pending comment cards + empty state: `rounded-xl border bg-white` → `card-section` |
| `admin/verification/page.tsx` | Empty states, application cards, seller rows: 7 instances of `rounded-xl border` → `card-section` |

## Listing Form + UX Fixes (2026-04-22)

### Schema additions (migration `20260422231209_add_listing_seo_fields`)
- `Listing.metaDescription String?` — custom SEO meta description (160 chars max)
- `Listing.materials String[]` — comma-separated materials list (e.g. walnut, maple, brass hardware)
- `Listing.productLengthIn Float?`, `productWidthIn Float?`, `productHeightIn Float?` — actual product dimensions in inches (separate from packaged dimensions used for shipping)

### Edit listing redirect
- `updateListing` server action redirects based on the POST-edit listing status. ACTIVE / SOLD / SOLD_OUT redirect to `publicListingPath` (the public listing page). DRAFT / HIDDEN / REJECTED redirect to `/dashboard/listings/[id]/edit?saved=1`. PENDING_REVIEW redirects to `/dashboard/listings/[id]/edit?saved=pending`.
- The edit page reads `?saved=1` and `?saved=pending` and renders a top-of-page banner ("Changes saved" or "Changes saved — your listing is under review").
- Why: previously the action redirected to `publicListingPath` unconditionally, but the public listing page returns `notFound()` for DRAFT/HIDDEN/REJECTED/PENDING_REVIEW listings. Editing a draft or an ACTIVE listing whose substantive changes triggered AI re-review then landed on the 404 ("got sanded down") page.

### Character counters
- `CharCounter` component updated with `required` prop and design system border styling
- New `InputCharCounter` export for single-line text inputs with character count
- Applied to: Title (100 chars), Description (2000 chars), Meta description (160 chars) on both create and edit pages

### Wider content width
- `seller/[id]/page.tsx` and `seller/[id]/shop/page.tsx`: `max-w-6xl` → `max-w-7xl`
- Homepage and browse already used `max-w-7xl`

### AI_HOLD_LISTING removed from audit log
- `logAdminAction` call with `AI_HOLD_LISTING` removed from `dashboard/listings/new/page.tsx` — AI review hold is automated and shouldn't clutter the admin audit trail

### Loading skeletons modernized
- Browse has no route `loading.tsx` today.
- `listing/[id]/loading.tsx`: same treatment

### Edit listing page styling
- All inputs: `border border-neutral-200 rounded-md` (was `border rounded`)
- Labels: `text-sm font-medium text-neutral-700` (was `text-sm`)
- Listing type and packaged dims sections: `card-section p-4` (was `border rounded p-3`)

### TagsInput styling
- Border: `border border-neutral-200` (was bare `border`)

### Notification preferences split
- `/account/settings` now shows ONLY buyer-relevant preferences (From Makers You Follow, Orders & Cases, buyer email prefs)
- Seller notification preferences moved to `/dashboard/seller` under new "Shop Notifications" section with in-app and email subsections
- Link from `/account/settings` to `/dashboard/seller` for sellers

### AI alt text backfill fix
- `ai-review.ts`: both the no-API-key early return and the catch block now explicitly return `altTexts: []` — prevents `undefined` from silently skipping alt text backfill

### Edit page photo management (`EditPhotoGrid` component)
- `src/components/EditPhotoGrid.tsx` is a client-side staging component inside
  the main listing edit form:
  - Pointer and arrow-button reorder through the shared photo sorter.
  - Alt text editing through the same modal pattern as `PhotoManager`.
  - Delete, Re-crop, and Cover controls update local staged state only.
  - Hidden `photoManifestJson` serializes the full ordered photo manifest for
    the parent edit form.
- Replaced the old server-rendered photo grid + separate alt-text `ActionForm`.
- Do not reintroduce immediate server actions for reorder/delete/re-crop/alt
  text. The parent edit form's `updateListing` action is the persistence
  boundary, and ACTIVE listings re-run AI review from that Save path.

### Alt text modal styling (both create + edit)
- Placeholder: "Describe this image (e.g. 'Hand-carved walnut dining table with live edge')"
- Helper text explains that blank alt text can be AI-generated.
- `PhotoManager` and `EditPhotoGrid` alt editors are real modal dialogs:
  `useDialogFocus`, `useBodyScrollLock`, `role="dialog"`, `aria-modal`, a
  labelled title, and a labelled textarea.

### Materials and dimensions on listing detail
- Materials shown in Details table when present (comma-separated)
- Product dimensions shown as `L × W × H` in inches when present
- `generateMetadata` uses `metaDescription` when available, falls back to `description.slice(0, 160)`

## Homepage Styling Pass (2026-04-22)

### Map section
- Removed double-border (homepage wrapper + MakersMapSection inner border)
- `MakersMapSection.tsx`: `rounded-3xl border bg-white` → `rounded-2xl bg-stone-50` (warm, no border)
- "Use my location" button: `bg-[#2C1F1A] hover:bg-[#3A2A24]` (espresso brand color, was amber/orange)
- "Open Makers Map" button: `border-neutral-300 bg-white hover:bg-neutral-50`

### Categories
- Tiles: `bg-amber-50 hover:bg-amber-100` with `text-amber-700` icons, no borders
- "Browse all" tile: same amber styling with arrow icon

### Meet a Maker
- Outer card: `bg-stone-50 rounded-2xl` (was `bg-white shadow-sm border`)
- Featured listings: `rounded-xl` photos floating on warm background (was `card-listing` with borders)
- Tagline: added `border-l-2 border-amber-300 pl-3` accent for visual emphasis
- "Visit Their Workshop" button: espresso `bg-[#2C1F1A]` (matches hero)

## Wider Layout Pass (2026-04-22/23)

All major public-facing and dashboard pages widened to `max-w-[1600px]` (was `max-w-7xl`/1280px):
- Homepage (all content sections below hero)
- Browse (both main and no-results variants, metro browse sections)
- Listing detail
- Seller profile + seller shop
- Blog index
- Commission room
- Makers map pages
- Dashboard (home, analytics, sales, inventory, blog)
- Account (home, orders, saved items)
- Admin (reports, reviews)

Pages intentionally kept narrow: messages, checkout, cart, blog post detail, about, terms/privacy, profile editing, blog writing, onboarding.

## Admin PIN Gate (2026-04-23)

Server-enforced PIN verification for all admin pages and admin APIs. This is an app-side defense-in-depth challenge, not a substitute for Clerk-native staff MFA evidence.

### Components
- **`AdminPinGate`** (`src/components/AdminPinGate.tsx`) — `"use client"` PIN form rendered by the admin layout only when the server has not verified the signed PIN cookie. Client-side lockout after 5 failed attempts; Enter key submits. On success, reloads the page so the server layout can re-check the cookie before rendering admin data.
- **`/api/admin/verify-pin`** (`src/app/api/admin/verify-pin/route.ts`) — POST route; EMPLOYEE or ADMIN role required; rate limited 5 attempts per 15 minutes via `safeRateLimit`; constant-time PIN comparison; returns 401 for incorrect PIN, 429 for rate limit, 503 in production if no admin PIN challenge is configured. On success, sets a signed 4-hour `httpOnly`, `sameSite: strict` cookie. Permanent audit metadata for PIN attempts stores hashed source-IP and hashed Clerk-user identifiers, not raw network addresses. Production should prefer `ADMIN_PIN_SHA256_BY_CLERK_ID`, a JSON map of Clerk user IDs to SHA-256 PIN digests. When that map is present it is authoritative: staff users missing from the map cannot fall back to the shared `ADMIN_PIN`.
- **`src/lib/adminPin.ts`** — signs and verifies the admin PIN cookie with HMAC SHA-256. Cookie signatures are bound to the Clerk `userId`, active Clerk `sessionId`, and expiry timestamp; user-only legacy signatures fail closed. Production requires `ADMIN_PIN_COOKIE_SECRET`; local development uses an ephemeral per-process fallback when the secret is absent.

### Wiring
- `src/app/admin/layout.tsx` performs the role check, verifies the signed cookie server-side, and returns `<AdminPinGate />` without sidebar counts or `{children}` until the cookie is valid.
- `src/middleware.ts` enforces EMPLOYEE/ADMIN role on `/admin/*` and `/api/admin/*`. All `/api/admin/*` routes except `/api/admin/verify-pin` also require the signed PIN cookie.
- If neither `ADMIN_PIN_SHA256_BY_CLERK_ID` nor `ADMIN_PIN` is configured in production, PIN verification fails closed with 503. Local development still allows a signed dev cookie so admin pages remain usable when no challenge is configured. A malformed per-user map or a staff user missing from that map fails closed instead of falling back to the shared PIN.

### Security layers (combined, all free)
1. Clerk auth (session cookies, CSRF protection)
2. EMPLOYEE/ADMIN role check in middleware and admin layout (DB query)
3. PIN verification route with rate limiting (5 attempts / 15 min)
4. Signed, short-lived, httpOnly cookie checked before admin data/API access
5. Client-side lockout after 5 failures

### ENV required
Preferred production challenge: `ADMIN_PIN_SHA256_BY_CLERK_ID` — JSON object mapping Clerk user IDs to SHA-256 hex digests of each user's PIN. Set in Vercel → Settings → Environment Variables. Keep at least two active staff/admin users in the map before relying on it for production.

Fallback challenge: `ADMIN_PIN` — shared 6-digit numeric PIN. Use only for local/dev or as a temporary fallback while migrating staff to the per-user digest map.

Required in production: `ADMIN_PIN_COOKIE_SECRET` — independent signing secret for the admin PIN cookie. Do not reuse `ADMIN_PIN`.

## AI Alt Text Improvements (2026-04-22/23)

### `generateAltText` function (`src/lib/ai-review.ts`)
New lightweight export for generating alt text for individual images. Uses GPT-4o-mini with a single image at `detail: "low"` and an 80-token cap. Returns a 10-20 word description or `null` on missing config, non-R2 URLs, provider errors, or unusable model text.

### Alt text on edit page photo upload
`POST /api/listings/[id]/photos` is intentionally closed with HTTP 410. Existing-listing photo changes are staged in `EditPhotoGrid` and saved through the edit form; when the pre-edit listing is ACTIVE, `updateListing()` runs the full `reviewListingWithAI()` gate against the submitted content and `backfillEmptyAltTexts()` writes AI alt text for empty slots.

### Alt text on create listing
Full AI review (`reviewListingWithAI`) returns `altTexts[]` for all reviewed images. Prompt strengthened: "You MUST generate an altTexts array" with explicit example. Error paths return `altTexts: []`; normalization pads safe placeholders for missing per-image entries. Non-production diagnostics may log bounded review/backfill status without payload details.

### Alt text UX — popup modal
Both `PhotoManager` (create) and `EditPhotoGrid` (edit) now use a popup modal for alt text instead of inline input:
- "Alt" button on each photo card (shows "Alt ✓" when text exists)
- Click opens a centered modal with image preview, textarea, and helper text
- Helper text: "If left blank, AI will generate alt text automatically and you can see it on the edit page."
- Backdrop click or "Done" button closes

## Photo sorting (2026-12-14)

`PhotoManager`, `EditPhotoGrid` and `GalleryUploader` use `useSortableGrid`. A short hold begins touch sorting. Arrow buttons provide keyboard access. A drop commits the draft order synchronously before animating. Escape or a changed tile sequence cancels the move. Keep crop callbacks tied to the source photo, never its old position. Only the parent form persists the order.

## ListingTypeFields Redesign (2026-04-22)

`src/components/ListingTypeFields.tsx` fully rewritten:
- Radio buttons replaced with card-style toggle buttons (`border-neutral-900 bg-neutral-50` when selected, `border-neutral-200` when not)
- Hidden `<input name="listingType">` carries the value (radio inputs removed)
- Category select: `border-neutral-200 rounded-md`
- All inputs: `border-neutral-200 rounded-md text-sm`
- Labels: `text-neutral-700`

## Profanity Filter Expansion (2026-04-23)

`containsProfanity()` from `src/lib/profanity.ts` now applied to 8 write paths (was 4):

| Route | Field | Added |
|---|---|---|
| `POST /api/reviews` | comment | Existing |
| `POST /api/reviews/[id]/reply` | reply text | Existing |
| `POST /api/commission` | title + description | Existing |
| `POST /api/blog/[slug]/comments` | body | Existing |
| `dashboard/blog/new createBlogPost` | title + excerpt + body + tags | **New** |
| `dashboard/blog/[id]/edit updateBlogPost` | title + excerpt + body + tags | **New** |
| `messages/[id] sendMessage` | body | **New** |
| `POST /api/seller/broadcast` | message | **New** |

All checks are log-only (`console.error("[PROFANITY]")`) — they don't block submission.

## Styling Audit (2026-04-22/23)

### LocationPicker (`src/components/LocationPicker.tsx`)
- Search input: `border border-neutral-200 rounded-md text-sm`
- Search button: `border border-neutral-200 rounded-md hover:bg-neutral-50`
- Map container: `border border-neutral-200` (was bare `border` = black)
- Lat/lng readonly inputs: `border border-neutral-200 rounded-md text-sm`

### MapCard (`src/components/MapCard.tsx`)
- Default className: `border border-neutral-200` (was bare `border` = black outline)

### Seller settings pickup location label
- `block text-sm mb-2` → `block text-sm font-medium text-neutral-700 mb-2`

### Loading skeletons (`listing/[id]/loading.tsx`)
- No borders on skeleton cards — `rounded-2xl bg-neutral-200` photo placeholders
- `max-w-[1600px]` width matching live pages

## Listing Variants (2026-04-23)

Full variant system allowing sellers to add custom option groups (like Etsy "Variations").

### Schema (migration `20260423_add_listing_variants`)
- **`ListingVariantGroup`** — `id`, `listingId` → `Listing` (cascade), `name` (seller-defined, e.g. "Size", "Wood Type"), `sortOrder`; `@@index([listingId, sortOrder])`
- **`ListingVariantOption`** — `id`, `groupId` → `ListingVariantGroup` (cascade), `label` (seller-defined, e.g. "Large", "Walnut"), `priceAdjustCents Int @default(0)` (positive or negative), `sortOrder`, `inStock Boolean @default(true)`; `@@index([groupId, sortOrder])`
- **`Listing`**: `variantGroups ListingVariantGroup[]` back-relation
- **`CartItem`**: `selectedVariantOptionIds String[] @default([])`, `variantKey String @default("")`; unique constraint changed from `@@unique([cartId, listingId])` to `@@unique([cartId, listingId, variantKey])` — allows same listing with different variant selections as separate cart items
- **`OrderItem`**: `selectedVariants Json?` — snapshot of `[{ groupName, optionLabel, priceAdjustCents }]` preserved even if seller changes variants later

### Limits
- **3 groups max** per listing (e.g. Size + Wood Type + Finish)
- **10 options max** per group
- Group name: 50 chars max
- Option label: 50 chars max
- Price adjustment: any integer (positive = surcharge, negative = discount, 0 = no change)

### Components
- **`VariantEditor`** (`src/components/VariantEditor.tsx`) — `"use client"` form component for create/edit pages; manages groups + options in local state; card-section per group; "Add variant group" button (max 3); per-option: label input, price adjustment ($), in-stock checkbox, remove button; serializes to hidden `variantGroupsJson` input
- **`VariantSelector`** in `src/components/VariantSelector.tsx` displays controlled selections, reports `onSelectionChange(groupId, optionId)` and disables sold-out options. Keep the first missing group reachable after an incomplete purchase attempt.
- **`ListingPurchasePanel`** owns in-stock choices for the displayed amount, login intent, Add to cart and Buy Now. The floating controls use the same actions and pending state. Buy Now retains the selection being reviewed until the modal closes. Both checkout posts compare reviewed item and gift-wrap totals when provided. Prices must always come from the server. Never treat a missing provider rate amount as zero. Release previous shops' temporary reservations before a price-change refresh and preserve recovery on release failure.

### Create listing flow
- `VariantEditor` rendered in card-section on create page
- `createListing` server action reads `variantGroupsJson`, validates (3 groups max, 10 options max, sanitized text), creates groups + options via nested `prisma.listing.create({ data: { variantGroups: { create: [...] } } })`

### Edit listing flow
- `VariantEditor` pre-populated with `initialGroups` from listing query (includes `variantGroups → options`)
- `updateListing` server action deletes all existing groups (cascade deletes options) then recreates from form data

### Listing detail page
- `ListingPurchasePanel` wraps price + variant selector + buy buttons
- Price updates live as buyer selects options
- `BuyNowButton` + `AddToCartButton` accept `selectedVariantOptionIds` and `variantRequired` props
- Both buttons gate on `allVariantsSelected` — show alert if variants exist but not all selected

### Cart
- `POST /api/cart/add` accepts `selectedVariantOptionIds[]`; validates exactly one option per variant group, rejects duplicates/invalid/out-of-stock options, calculates adjusted price; uses `variantKey` (sorted option IDs joined by comma) for unique constraint
- `POST /api/cart/update` rewritten to use `cartItemId` (supports multiple cart items for same listing with different variants); falls back to `listingId` for backward compat. Quantity increases re-check live listing state, private reservation ownership, seller Stripe readiness, and the shared `sellerOrderBlockReason()` helper before mutating.
- `GET /api/cart` returns `variantLabels[]` per item (resolved from option IDs to "Group: Label" strings)
- Cart page shows variant labels below item title

### Checkout
- `POST /api/cart/checkout/single` accepts `selectedVariantOptionIds[]`; calculates variant-adjusted `unitPriceCents`; appends variant labels to Stripe product name (e.g. "Walnut Table (Large, Dark Stain)"); stores `selectedVariants` JSON in session metadata
- Checkout-seller route recalculates current server-side variant-adjusted prices from live listing + selected options at checkout. It does not trust stale `CartItem.priceCents`.

### Webhook
- Cart path: Stripe line-item metadata includes `listingId`, `cartItemId`, and `variantKey`. The webhook treats Stripe's paid `line_items` as the authoritative source of which order items were actually charged; it may use the live `CartItem` row only to enrich variant labels. Do **not** loop over live `cart.items` when creating `OrderItem` rows, because the buyer can change or clear a cart after Checkout opens and before Stripe completes payment.
- Cart path finalization revalidates buyer state, seller state (`chargesEnabled`, `stripeAccountId`, `vacationMode`, `acceptingNewOrders`, banned/deleted user), and listing state (`ACTIVE`, private reservation still belongs to the buyer) inside the transaction before order side effects. If a paid session no longer passes those checks, the order is flagged for staff review and the blocked-checkout refund path runs. If the buyer is missing, banned, or deleted at transaction time, the order must not attach `buyerId` or retain a fresh buyer PII snapshot from Stripe/session metadata; keep buyer snapshot fields null and stamp `buyerDataPurgedAt`.
- Single (buy-now) path: parses `selectedVariants` from Stripe session metadata onto OrderItem and performs the same transaction-time seller/listing eligibility revalidation before order side effects.

### Order display
- Buyer order detail (`dashboard/orders/[id]`): shows "Group: Option · Group: Option" below item title when `selectedVariants` exists
- Seller order detail (`dashboard/sales/[orderId]`): same display

### Performance impact
- 3 groups × 10 options = 30 rows max per listing. Loaded via `include: { variantGroups: { include: { options: true } } }` — adds <1ms to queries
- Cart item price includes the add-to-cart display price, but checkout recalculates from live listing data so stale cart prices cannot be charged
- `variantKey` index enables fast upsert on add-to-cart

### Variant bug fixes (2026-04-23)
- **Seller checkout price fix** — `checkout-seller/route.ts` was using `listing.priceCents` (base price) instead of `cartItem.priceCents` (variant-adjusted price) for both Stripe `unit_amount` and `itemsSubtotalCents`. Fixed to use `i.priceCents`. Also added variant labels to Stripe product name and `variantGroups` to cart query include.
- **Negative price floor** — `cart/add` and `checkout/single` now reject variant-adjusted prices below $0.01. Prevents negative totals from large negative adjustments.
- **Stripe metadata size limit** — `selectedVariants` JSON in Stripe session metadata truncated to 500 bytes (Stripe's per-value limit). Group names and option labels truncated to 20 chars each if the full JSON exceeds 500 bytes.
- **CRITICAL: ListingPurchasePanel render prop crash** — `ListingPurchasePanel` used a render prop `children: (ctx) => ReactNode` which is a function. Next.js server components cannot pass functions to client components. Crashed ALL listing detail pages with "Functions cannot be passed directly to Client Components." Fix: rewrote as self-contained client component with 20+ serializable props (strings, numbers, booleans). Renders price, variant selector, stock status, buy buttons, gift wrapping internally. Removed unused imports from listing page (BuyNowButton, AddToCartButton, NotifyMeButton, Gift).
- **VariantEditor NaN fix** — `parseFloat` of invalid input in price adjustment field could produce `NaN`. Added `isNaN()` guard, defaults to 0.

### Architecture lesson learned
**Never use render props (children-as-function) in Next.js server components.** Functions cannot cross the server/client serialization boundary. Use self-contained client components with serializable props instead. If a client component needs server-computed data, pass it as props — don't wrap server JSX in a client render prop.

## Founding Maker Badge (2026-05-12)

First-250-seller recognition program. Permanent badge granted on the seller's FIRST public ACTIVE listing (not at signup, so buyer accounts with auto-created `SellerProfile` rows never qualify).

### Schema additions on `SellerProfile`
- `isFoundingMaker Boolean @default(false)`
- `foundingMakerNumber Int?` (1..250, unique-indexed when granted; null otherwise)
- `foundingMakerAt DateTime?`
- Migration `20260511232729_add_founding_maker` adds the columns and creates `SellerProfile_foundingMakerNumber_key` unique index plus `SellerProfile_isFoundingMaker_idx`.
- Migration `20260511235727_founding_maker_active_listing_backfill` clears the original by-`createdAt` backfill and re-backfills the first 250 sellers ordered by their FIRST public ACTIVE listing's `createdAt`. Sellers with zero public active listings stay at `isFoundingMaker = false`.
- `FoundingMakerGrant` is the durable allocation ledger for issued numbers. Migration `20260711003000_add_founding_maker_grant_ledger` backfills it from existing `SellerProfile` founding fields, unique-indexes `sellerProfileId` and `foundingMakerNumber`, keeps a 1..250 check constraint, and uses `ON DELETE SET NULL` so a future hard-deleted seller profile does not make that number reusable.

### Grant helper (`src/lib/foundingMaker.ts`)
`maybeGrantFoundingMaker(sellerProfileId)`:
1. Calls the single-statement `grainline_seller_service_founding_maker_grant(text)` authority and validates its one boolean result; callers may ignore the result, while repair uses it instead of rereading `SellerProfile`.
2. The authority returns false for a missing or ineligible target and true for an already-badged target. Eligibility requires a public ACTIVE listing plus active/supported/non-vacation seller state, checked before and after the allocation lock.
3. It takes the short Postgres advisory lock `pg_advisory_xact_lock(913337, 250)`, restores an existing durable grant when present, otherwise reads the current max `FoundingMakerGrant.foundingMakerNumber`, inserts the next grant while `<= 250`, and mirrors that grant onto `SellerProfile` with an `isFoundingMaker = false` guard.
4. Numbers are never reused after gaps/deletions because the helper uses the durable `FoundingMakerGrant` ledger, not live `SellerProfile` rows or `count + 1`. The advisory lock serializes only the tiny number-assignment window so high-concurrency publish bursts cannot exhaust a bounded retry loop and silently drop eligible makers while slots remain.
5. Idempotent. Wrapped in try/catch so a grant failure never blocks the calling flow, but production failures still go to Sentry with source `founding_maker_grant` and bounded `sellerProfileId` context so eligible-maker grant loss is observable.
6. The `FoundingMakerGrant.foundingMakerNumber` and denormalized `SellerProfile.foundingMakerNumber` unique indexes enforce no-double-issue at the DB level.

### Repair cron
`GET /api/cron/founding-maker-repair` runs daily at `10 17 * * *` through the standard cron auth, cron-run, and Sentry monitor wrappers. It calls `repairMissedFoundingMakerGrants()`, which reads remaining slots from `FoundingMakerGrant`, scans the oldest public ACTIVE listings for non-badged sellers, dedupes seller ids, and calls the same advisory-lock `maybeGrantFoundingMaker()` helper. Keep the repair bounded (`FOUNDING_MAKER_REPAIR_LISTING_SCAN_LIMIT` / `FOUNDING_MAKER_REPAIR_SELLER_LIMIT`) and ordered by listing `createdAt` so transient grant failures can be repaired without reassigning permanent numbers or blocking listing publish.

### Launch proof
Do not close Founding Maker concurrency or permanence from source review alone. Run `FOUNDING_MAKER_PROOF_CONFIRM=staging-or-local-write-delete FOUNDING_MAKER_PROOF_EVIDENCE_PATH="founding-maker-concurrency-evidence.json" npm run audit:founding-maker` against a staging/local database with the production migration applied, retain the sanitized artifact, and do not run it against production because it creates and deletes synthetic users, sellers, listings, and grant rows.

### Call sites
The helper is called after every listing transition to ACTIVE for a seller's own listings:
- `src/app/dashboard/listings/new/page.tsx` `createListing` — after AI review when `finalListing.status === "ACTIVE"`.
- `src/app/seller/[id]/shop/actions.ts` `publishListingAction` — after the ACTIVE update success path.
- `src/app/api/admin/listings/[id]/review/route.ts` — after admin approves a PENDING_REVIEW listing.

`ensureSeller()` no longer touches founding fields. Buyer accounts that get an auto-created `SellerProfile` from visiting `/dashboard` never receive the badge.

### `FoundingMakerBadge` component (`src/components/FoundingMakerBadge.tsx`)
- `"use client"` wax-seal-style amber/gold disc with a star center, hydration-safe portal popover.
- Props: `number?: number | null`, `showLabel?: boolean` (default false), `size?: number` (default 22).
- Popover copy: "One of the first 250 makers on Grainline. This badge is permanent and was awarded in recognition of early support for the platform."

### Placement
- **Seller profile** (`/seller/[id]`): shown next to the `GuildBadge` in the name row with `showLabel={true}`, `size={28}`.
- **Seller shop** (`/seller/[id]/shop`): shown next to the `GuildBadge` in the shop header with `showLabel={true}`, `size={26}`. Query updated to `select` `isFoundingMaker` and `foundingMakerNumber`.
- **Listing detail** (`/listing/[id]`): shown next to the seller's `GuildBadge` in the purchase panel seller card with `showLabel={false}`, `size={22}`. The listing query already uses `seller: { include: { ... } }` so the new columns flow through automatically.

### Display rules to preserve
- Founding Maker is independent of `guildLevel`. A seller can be Founding Maker only, Guild Member only, both, or neither.
- The number is permanent and never reassigned. `FoundingMakerGrant` is the source of truth for issued numbers; `SellerProfile` is the public display copy. If a Founding Maker's seller profile is hard-deleted in the future, the grant row remains with `sellerProfileId = null` and the number is NOT recycled. Gaps are acceptable.
- Do not render the badge without the popover. The "first 250" explanation is the only thing that gives the badge meaning to a new buyer.

## Seller Profile Rhythm Redesign (2026-05-12)

Superseded: `/seller/[id]` is now one page with `SectionTabs` (see **Batch four**). The sticky sidebar, stat band and "What I make" below are gone; this section is kept as history.

Full restructure of `/seller/[id]` from a single vertical stack into a rhythm-based layout with a sticky right CTA sidebar.

### Outer layout
- Full-width banner (`aspect-[3/1]`) + identity row (name, badges, tagline, location chips, back link, social link icons).
- Two-column body grid below the identity row: `lg:grid-cols-[minmax(0,1fr)_280px]` on `lg+`, single column on mobile.

### Main column rhythm (top to bottom)
1. **Stat band** (`bg-[#EFEAE0]` rounded warm strip): pieces sold, rating + review count, avg ship days (last 30 fulfilled), years crafting, member since year. Individual stats hide when data missing. Brand-new sellers (`soldCount === 0 && reviewCount === 0`) render a compact "Member since {year} · Recently joined Grainline" line instead of the full stat row.
2. **What I make** tag pills. Top 8 most-used tags across the seller's active public listings, aggregated via `unnest(tags)` raw SQL. Pills link to `${sellerShopPath}?tag={tag}`. Hidden when seller has fewer than 3 distinct tags.
3. **Latest broadcast** (only if `< 30 days old`). Amber accent card.
4. **Featured Work** — asymmetric grid: `lg:grid-cols-3 lg:grid-rows-2` with the first card spanning 2 cols × 2 rows when 3+ listings; 2-col equal halves with 2 listings; full-width single hero with 1. Falls back to 3 most recent active listings if seller hasn't curated. Each card has `hover:-translate-y-1`.
5. **Story | Workshop** two-column at `lg+` (`lg:grid-cols-[1.6fr_1fr]`). Story title + body left, workshop image right with a small "The shop in {city}" caption. The bio is shown once, in the header; the story column needs a story body (a title alone renders nothing).
6. **Customer photos** masonry (`columns-2 sm:columns-3 lg:columns-4`). The seller profile preview fetches `CUSTOMER_PHOTO_PREVIEW_SIZE + 1` rows, renders the 12 most recent, and uses the extra row only to infer whether "View all customer photos ->" should link to `/seller/[id]/customer-photos`. Do not add an exact `ReviewPhoto.count()` to the high-traffic seller profile preview just to print the total; the dedicated paginated customer-photos page owns exact counts for pagination. Each photo links to `/listing/{listingId}#reviews`. Section hidden entirely if zero preview photos.
7. **All Listings** grid (9 per page on profile, see "all listings" link to `/seller/[id]/shop` for paginated).
8. **From the Workshop** workshop gallery (if `galleryImageUrls.length > 0`).
9. **Pickup map | Policies + FAQ** two-column at `lg+`. Map on left, policies + FAQ stacked on right.
10. **Stories from the Workshop** blog posts (3 most recent published by this seller).
11. **More from {city}** small link block.

### Sticky CTA sidebar (`lg+` only)
`sticky top-6` card with: 48px avatar, name + small Guild badge, compact rating, primary "Message Maker" button (espresso), `FollowButton`, conditional "Request a Custom Piece" button (only if `acceptsCustomOrders`), "Visit shop" text link, `BlockReportButton` at bottom inside a separator. Hidden entirely on mobile; mobile users get the identity/CTA buttons inline via the existing identity row.

### `/seller/[id]/customer-photos` page (new)
- Server component, 24 photos per page, `?page=N` query param.
- Server-rendered masonry layout matching the profile section.
- `generateMetadata` with title + canonical.
- Redirects to seller profile (notFound) if seller has zero review photos.
- Slug canonicalization: `routeSegmentWithSlug` redirect like the main profile page.
- Added to `middleware.ts` `isPublic`.

### Schema notes
No new tables. All data pulled from existing `ReviewPhoto`, `Review`, `Listing`, `OrderItem`, `Order`. Stat band queries (`soldCount`, `recentShipped`) are bounded (last 30 orders) so they don't scale poorly with shop size.

### Empty state rules (preserve)
- Stat band: stats hide individually when data is missing; brand-new sellers see the compact one-line variant.
- What I make: hidden when fewer than 3 tags.
- Customer photos: hidden when 0 photos. Same with the dedicated page (returns notFound).
- Featured work: falls back to most recent 3 if no curated featured listings.
- Story / bio / workshop / blog / map / policies: each hides individually when not filled in.
- Sticky sidebar: always visible (it's the conversion surface) on `lg+`.

## Why Grainline Landing Pages (2026-05-12)

Two public recruitment landing pages with full marketing structure (hero, multi-section, espresso CTAs). Distinct from `/become-a-maker` (which is a redirect-only conversion entry) and `/about` (which is a brief overview).

- **`/why-grainline`** (`src/app/why-grainline/page.tsx`) — buyer-facing. Reads `listingCount`, `sellerCount`, and `foundingCount` from the DB on render. Section order: hero, handmade-trust problem with two-column comparison, four trust mechanisms (Stripe verification, AI moderation, Guild badges earned-not-paid, dispute system), badge ladder showing all three tiers with the inline FoundingMakerBadge-style SVG, American-made stat bar with map link, buyer protection 4-step explainer, espresso final CTA to Browse + Commission.
- **`/why-sell-on-grainline`** (`src/app/why-sell-on-grainline/page.tsx`) — seller-facing. Reads `foundingCount` on render to compute `foundingRemaining = 250 - foundingCount`. Auth-aware: signed-in CTAs go to `/dashboard`, signed-out CTAs go to `/sign-up?redirect_url=/dashboard`. Section order: hero, four-platform fee comparison table (Grainline/Etsy/Faire/Amazon Handmade), Etsy take-rate-trap deep paragraph, Founding Maker scarcity counter, what-we-dont-do four-card grid, what-you-get six-card grid, risk reversal, espresso final CTA.

Both pages use the design system: `bg-gradient-to-b from-amber-50/40 via-white to-white min-h-[100svh]` wrapper, `card-section bg-white` for trust/feature cards, alternating `bg-[#EFEAE0]/40` warm sections, `bg-[#2C1F1A]` espresso final CTA, `font-display` headings, rounded-full CTAs. No em dashes (Drew rule).

Both routes:
- Added to `src/middleware.ts` `isPublic` matcher.
- Added to `src/app/sitemap.ts` at priority 0.8 monthly.
- Wired into footer: `/why-grainline` in the Shop column, `/why-sell-on-grainline` in the Sell column.
- Have `generateMetadata`-style static metadata with `alternates.canonical`.

Future agents must keep the Founding Maker counter accurate. If the cap is raised above 250, update both pages' copy + the seller-page math (`Math.max(0, 250 - foundingCount)`).

## Buyer Help Pages (2026-05-11)

The footer Help section now points at buyer-facing pages instead of `/seller-handbook#shipping` and `/seller-handbook#disputes`.

- **`/help/shipping-and-returns`** — buyer-focused content: processing vs shipping time, local pickup, shipping cost calculation, cases for damaged/late/wrong orders, refund timing, returns, lost/stolen packages.
- **`/help/trust-and-safety`** — buyer-focused content: maker verification + Stripe payment auth, Guild badges explained, buyer protection / case flow, reporting tools, blocking, privacy/data, DMCA/IP takedown procedure.
- Both routes added to `isPublic` in `src/middleware.ts` via `"/help(.*)"`.
- Both routes added to `sitemap.ts` at priority 0.5 monthly.

The seller-handbook content (`#shipping`, `#disputes`) stays — it's still the source of truth for makers — but it's no longer linked from the buyer-facing footer.

## UI Modernization Pass (2026-07-10)

Legacy-styling cleanup + chrome green removal. Behavior contracts to preserve:

- **Modern pill language**: interactive/status pills are cream-filled, borderless — `rounded-full bg-[#EFEAE0] text-neutral-800 hover:bg-[#E3DCCB]` (active state espresso, `bg-[#2C1F1A]` with cream or white text). Applied to blog share pills (`blog/[slug]/page.tsx`) and `BlogCopyLinkButton`. Do not reintroduce bare `rounded-full border` pills.
- **Pills inside cream cards** use white fill with a soft ring (`bg-white ring-1 ring-stone-200/60`) so they stay visible on `#EFEAE0` — see the Locked and Verified pills in the "My review" block.
- **My review block** (`ReviewsSection.tsx`) is a cream inset card (`rounded-lg border border-stone-200/60 shadow-sm bg-[#EFEAE0]`) so the viewer's own review reads differently from other reviews (white `card-section`).
- **Blog comment form** (`BlogCommentForm.tsx`) uses the design-system textarea (`rounded-md border-neutral-200`) and espresso submit button, matching `SellerReplyForm`; it inherits the sitewide text-field focus treatment from `globals.css` instead of adding per-field `focus:*` overrides.
- **Blog post loading skeleton**: `src/app/blog/[slug]/loading.tsx` mirrors the article layout (breadcrumb, badge/meta, title, author card, cover, body lines). Without it, post navigation fell back to the blog-index grid skeleton — keep a per-segment skeleton whenever a child route's layout differs from its parent's.
- **OrderTimeline connectors**: rows are `flex` with a `self-stretch` dot column and a `flex-1 min-h-4` connector line so lines always reach the next dot regardless of step content height. Do not restore fixed-height connector lines.
- **GiftNoteSection**: checkboxes use the espresso accent `accent-[#2C1F1A]` (never browser-default blue); textarea uses the design-system input style, has a programmatic label (`htmlFor`/`id`), `maxLength={200}`, and connects its live counter with `aria-describedby` + `aria-live="polite"`.
- **Mobile drawer** (`Header.tsx`): `w-64 max-w-[80vw]`, white popover card (`rounded-2xl popover-shadow`), hairline header row with compact "Menu" label, grouped nav ("Explore" / "Your account") with uppercase section labels, icon-led rows with `rounded-md hover:bg-[#EFEAE0]`, espresso rounded-full Sign in CTA for signed-out, white account footer. The current header menu is a non-modal popover: the hamburger exposes `aria-expanded`/`aria-controls`, focus moves to the panel itself on open, and blur outside closes it. Preserve the detailed "Mobile menu popover behavior" rule below.
- **Avatar rings**: the header avatar TRIGGER BUTTON is the only place that uses a hairline (`ring-1 ring-black/10 hover:ring-black/20`) — it doubles as the button's hover affordance. Content avatars (maker map card, similar-makers cards, spotlight strips, overlap avatars) use NO hairline: thick borders match their card background (cream cutout look, e.g. `border-[3px] border-[#F7F5F0]` on a cream card, `ring-4 ring-[#F7F5F0] shadow-sm` on the page bg). Drew explicitly rejected hairlines on content avatars — do not re-add them for "visibility"; fix blend-in with card background color instead.
- **Chrome green removed**: no `#3F5D3A` / `#D9E2D5` / `#C7D4C2` / `#345030` outside GuildBadge artwork. Footer is `#EFEAE0`; former green buttons (StripeConnectButton, BroadcastComposer send) are espresso. Guarded by `tests/chrome-color-guardrails.test.mjs`.
- **Metro/city SEO pages modernized**: `/browse/[metroSlug]`, `/browse/[metroSlug]/[category]`, and `/makers/[metroSlug]` use `max-w-[1600px]` containers, while the metro branch of `/commission/[param]` intentionally stays `max-w-4xl` because it is a single-column request list. These pages use `font-display text-3xl` h1s, rounded-full cream category/nearby pills (active espresso), `card-section`/`card-listing` surfaces, and espresso CTAs. Do not reintroduce square bordered tabs/chips or `bg-amber-500` buttons on these pages.
- **Field focus standard (2026-12-13, at Drew's request, replacing the stone-400 border he called "just a black outline")**: a chosen field gets a warm oak edge and a soft honey glow, eased in. The two values live once in `globals.css` (`--field-focus-edge`, `--field-focus-glow`). Plain fields take them from the rule in `@layer utilities` (it must stay there to beat plain border-color utilities). A frame around a borderless field (message composer, tags, price, blog editor, stock stepper, page searches) uses the `field-shell` utility, and the field inside keeps `focus-visible:outline-none focus-visible:shadow-none`. Do NOT add per-field focus rings, borders or `focus-within:border-*`, and do not bring back a dark, stone or espresso keyline. Keyboard controls that aren't fields retain the neutral-stone outline; forced-colors fields retain a system outline; `:where([tabindex="-1"]):focus` has no outline, so containers focused by code never show the browser's blue ring.
- **Mobile menu (2026-07-11)**: the hamburger opens a floating card (`fixed right-3 top-14 w-64 max-h-[calc(100dvh-4.5rem)] rounded-2xl`), NOT a full-height sheet. It has no covering layer at all (see "iOS Safari toolbar rule"); open/close is animated (`animate-menu-in` / `animate-menu-out`), and all close paths go through `closeDrawer()` so the pop-out animation runs before unmount — do not close by calling `setDrawerOpen(false)` directly from UI handlers (navigation-effect instant close is the exception).
- **NotificationBell dropdown**: shares the chrome language with the mobile menu; the dropdown header uses a hairline `border-b border-[#2C1F1A]/[0.08]` on white, and unread rows use `bg-[#EFEAE0]/50` instead of amber highlight.
- **Empty-state icon circles** use `bg-[#EFEAE0]` with an espresso icon (`text-[#2C1F1A]`; cart empty state, message thread empty state) — not amber.
- **Amber is highlight-only**: amber-50/200/700 stays for badges, warning banners, and semantic highlights. Action buttons and "View more"-style CTAs must be espresso, neutral-900, or cream pills — never `bg-amber-500/600/800` buttons or `text-amber-700` action links (homepage View more links are cream pills; following/verification/thread CTAs are espresso).
- **Homepage newsletter removed**: `NewsletterSignup` no longer renders on `/`. Blog posts by makers end with a card-section Follow-the-maker CTA (FollowButton + follower count; hidden when the viewer is the author); staff posts keep the generic `NewsletterSignup`. Blog index keeps the newsletter.
- **Block feedback behavior (2026-07-11)**: `BlockReportButton` toasts "Blocked {name}" / "Unblocked {name}" on success and calls `router.refresh()`; pages that 404 for blocked targets (seller profile, listing detail) pass `afterBlockHref="/browse"` so a successful block navigates away instead of stranding the user. Do not remove the toast/refresh path.
- **Mobile menu popover behavior (2026-07-11, revised)**: the header menu is a POPOVER like NotificationBell, not a modal. It must NOT use `useBodyScrollLock`, must NOT toggle `inert`/`aria-hidden` on `#main-content`, must NOT set `aria-modal`, and must NOT paint a full-screen backdrop — the body pin, the inert toggle, and the `bg-black/30` backdrop each caused visible repaint flashes (opaque top/bottom browser-bar bands) on mobile open/close/navigation. Contract: no covering layer, painted or transparent (`useOutsidePress` closes it), focus moves to the card on open, `onBlur` outside the card closes, Escape closes, and background scroll is contained by the document `wheel`/`touchmove` prevention outside `[data-drawer-scroll-region]` plus `overscroll-contain`. The card sits at `top-14 right-3`, level with the NotificationBell dropdown, and both share the floating-card language (`rounded-2xl ring-1 ring-black/5 shadow-2xl`). Guarded by the popover test in `tests/accessibility-followups.test.mjs` — do not restore the modal/inert/painted-backdrop pattern.
- **Map maker-card overlay (2026-07-11, refined 2026-11-03)**: marker selection on `AllSellersMap` and `SellersMap` renders a `MakerMapCard` React overlay pinned inside the map container instead of a MapLibre popup, so the card cannot be clipped by map bounds. It fetches public `GET /api/seller/[id]/map-card` data on open (IP rate limited, gated through `sellerPublicMapCard()` / `grainline_seller_public_map_card(text)`, listed in `tests/public-api-auth-inventory.test.mjs`) and falls back to the pin's public seller path/name/location if the fetch fails. The exact operation owns active/map-opt-in eligibility and public-listing cover selection and returns no raw coordinate, owner identifier or control field. Both map components must use per-map `MakerMapCardCache`, retain marker instances and remove them on cleanup, and make marker elements keyboard-reachable buttons (`role`, `tabindex`, Enter/Space). `MakerMapCard` must keep `https:`-validated image URLs, no `dangerouslySetInnerHTML`, focus on open, Escape close, and a visible close button. Its resting minimum height prevents the async details from jumping the card; its entrance is opacity-only, never the menu spring/translate against a moving map.
- **Homepage maker spotlight (2026-07-11)**: the "Meet a Maker" two-card grid was replaced by the "In the Workshop" hybrid: one SPOTLIGHT maker in a full-width rounded-3xl `#EFEAE0` card (workshop/banner image half with a white identity chip overlay, story half with kicker, name + GuildBadge, tagline pull-quote, proof stats from `getCachedPublicSellerStats` + `SellerRatingSummary`, `storyBody ?? bio` excerpt, espresso Visit CTA + FollowButton, 3-piece strip), plus a slim "Also featured" card-section strip for the second maker. Spotlight selection comes from `sellerPublicFeaturedMakers()` / `grainline_seller_public_featured_makers()` (admin-featured > weekly Guild rotation > top-four-reviewed weekly rotation); the second pick gets the strip. The rendered projection is cached under key `home-featured-makers-v5`; bump the key again if its output shape changes.
- **Similar makers row (2026-07-11)**: listing detail pages render `src/components/SimilarMakers.tsx` (server component) after "You might also like" — up to 4 maker cards scoped to the LISTING's maker location (same metro/cityMetro first, same-state fill when thin, hidden when empty; never depends on the buyer's location). `sellerPublicSimilarMakers()` / `grainline_seller_public_similar_makers(text,integer)` proves the viewer can see the source listing, excludes the source seller and reciprocal blocks, requires an active public candidate listing, and orders by scope, Guild, follower count and stable id. Cards are single links: guild status renders as a non-interactive text pill, NOT the GuildBadge popover button (no nested interactive elements).
- **Newsletter placement/copy**: `NewsletterSignup` says the first issue is not out yet, because no sender exists (blog index + staff posts only). Maker posts use the Follow-the-maker card; the homepage has no newsletter.
- **Footer-page copy truth rules (2026-07-11)**: buyer/seller marketing pages must not claim maker nationality ("American workshop/shop" phrasing, not "American maker"), must not state a hard payout-day promise in headings, must not cite fabricated sales data ("Based on early Grainline sales" is banned pre-launch), must not use unsupported quantified conversion/view/traffic claims, must not imply competitor attributed/optional ad fees apply to every order, must not state a numeric 1099-K threshold, must keep the case-window number equal to `CASE_WINDOW_DAYS` (30 days) everywhere it appears (seller-handbook §9, help/trust-and-safety), and must frame handmade/no-import promises as POLICY + ENFORCEMENT ("banned", "removed", "is the rule") rather than verified guarantees — no "every piece is made by a real person", no "we know who's behind every listing"; Stripe claims are account/payout verification, not identity guarantees.

## Motion Polish Pass (2026-10-27)

Animation and styling only; page layout is unchanged. Behavior future agents must preserve:

- **Motion rules**: every keyframe animation lives in `globals.css` under `@media (prefers-reduced-motion: no-preference)` and animates only `opacity` and `transform` (plus a short `filter` blur on the card photo fade). Resting styles outside that block keep every element visible and in place when motion is off. Entrance animations use `backwards` fill (not `both`), and each one's end frame equals the element's resting style, so finished animations leave no lingering transform or filter on the element. Scroll-linked motion is allowed only as CSS scroll-driven animations inside `@supports (animation-timeline: scroll())` (they run on the compositor); never drive parallax from JavaScript scroll handlers, which jittered in the prototype.
- **Public UI stability refinements (2026-11-03)**: the homepage hero photo, copy, CTAs and optional stats paint directly in their final positions; do not restore a load-time hero scale or entrance sequence. Listing cards may swap to photo two and reveal an unsaved heart only while the PHOTO is hovered/focused, never from the title/maker metadata below. The unsaved-action reveal uses individual CSS `translate` and `scale`, not the combined `transform` property, so `transform-gpu` remains installed and the icon does not jiggle when the reveal ends. Listing detail uses a viewport-bounded `object-contain` gallery so the whole piece is visible without scrolling; its previous/next buttons are desktop-hover/keyboard controls, touch uses swipe/thumbnails, and the active thumbnail border slides between photos. Browse's desktop filters scroll with the page instead of owning a sticky nested scrollbar. Header icon cells share 44px targets with optically centered icons and use background state, not a persistent focus ring, while mobile search/menu backgrounds remain active while their popovers are open. The homepage header frosts after the first real scroll with two-way top hysteresis, and its navigation padding never changes between clear and frosted states, so no header component shifts during the color transition. Header search suggestions may render remote results only when those results are tagged with the exact current normalized query; during debounce/fetch they show one stable typed-search row instead of flashing fallback categories. The first empty focus renders no temporary fallback list while live popular searches load; the local fallback appears only when that request completes empty or fails.
- **Reviewed radius language (2026-11-03)**: choices and primary/secondary actions use pills; text fields and compact controls use `rounded-xl`; floating cards and popovers use `rounded-2xl`. Preserve intentional media-specific shapes, but do not add arbitrary one-off corner radii to public discovery controls. Secondary buttons use a neutral stone edge rather than an espresso/brown keyline.
- **Homepage hero**: the photo and optional stats band render immediately in their final positions. `HomeHeroIntro` may play one restrained copy entrance only when its class is present in the server-rendered first paint; never add that class after hydration, which made already-visible copy blink out on slow phones. The client-only module flag suppresses replay during soft navigation. Do not animate the photo/header or add a hydration gate. The header transitions from clear-over-photo to frosted as soon as scrolling begins; it does not wait for the hero edge. The stats band's half-overlap remains a resting `translate` layout offset, not an entrance animation.
- **Category tiles** lift 3px with a soft shadow on hover and their icon tilts (Motion Pass 2). The row only scrolls below `sm`, where there is no hover; from `sm` up it is `overflow-visible` so the lift and shadow are not clipped. Tiles and icons carry `will-change-transform` so one tile's hover does not re-rasterize its neighbours (the "every icon jiggles" bug).
- **Shared `ListingCard`** (supersedes the older 40px right-column Guild badge notes): the info area is title (one line), price with shop rating, then maker name, a 20px `GuildBadge`, and location. The info area is a size container: below 15rem (phone grids and scroll rows) the location moves to its own line so maker names stay readable; wider cards keep one row, laid out as a grid (`minmax(0,max-content)` then `minmax(0,1fr)`) so the name gets its full width before the location gets any, and the location truncates first. The badge keeps an invisible 36px tap area (a `::before` on its button) so it is hard to miss next to the name link. The photo container carries the `#EFEAE0` placeholder tint. A photo that has not started rendering at hydration is hidden via `data-photo-state="pending"` and fades in on load; already-painted photos are never hidden. The second photo is requested on first hover and cross-fades in only after it has loaded (`data-ready`), so cards never download it up front. The main photo keeps `className="w-full aspect-[4/5] object-cover` as a static string. There is no "View piece" tag.
- **`FavoriteButton`** (Motion Pass 2): a pale frosted 32px circle with a subtle dark edge/shadow sits behind a dark outlined heart (red fill when saved) at all times, inside the unchanged 44px target. The surface may grow gently on hover and compress on press without moving its center. The heart pops (`.heart-pop`, a small ease-out press-and-pop, not a spring) with an eight-dot burst outside the circle. Pending saves ignore clicks instead of setting `disabled`, which restyled the button mid-tap.
- **Header cart badge** bumps only when a cart-change event (`subscribeCartUpdated`) is followed by a higher count. Page loads and signing in or out reload the count without a bump.
- **Map pins**: every maker map marker uses `createMapPinElement()` from `src/lib/mapPinElement.ts` with `anchor: "bottom"` instead of MapLibre's default marker. MapLibre only names its own default markers, so the pin sets `role="img"` and an `aria-label` itself; interactive maps override both, and `MapCard` marks a pin with a popup as a button. `LocationPicker` (seller drag pin) still uses the default marker. Clusters use the same espresso fill with a cream stroke.
- **Variant options**: the selected option sits on a highlight (`VariantSelector`) that slides between choices; it is layered above unselected options and below the selected one. The slide uses a non-overshooting ease, and a slid-to option waits (`motion-safe:delay-[130ms]`) before turning see-through with white text, so its label is never white while off the highlight. Initial and first picks keep their own dark fill, so server-rendered markup looks identical. Resizes that rewrap the options move the highlight straight to its new spot (measured with `flushSync` before paint) instead of sliding.
- **Counts and small entrances**: Follow and Helpful counts render through `RollingNumber`, which never animates on first render. Search suggestions stagger in (`.search-option-in`), the listing photo viewer fades and grows in, gallery photo changes cross-fade only after the new photo loads (the old one stays until then) and only when the viewer changed photo (thumbnail, arrows, swipe or keys), never on the first photo shown; Helpful counts pass `grouped={false}` so they keep plain digits, and the Guild/Founding badge explanations spring open.
- **Reveals and accordions**: `ScrollSection` exposes `data-revealed`; homepage product rows (`.reveal-stagger`) settle in with a scale-only stagger when their section reveals, since the scroll rows clip vertically. Its transition list includes `translate` because Tailwind 4 translate utilities use that property. Policy and FAQ accordions inside `.smooth-details` open smoothly only inside `@supports (interpolate-size: allow-keywords)`; elsewhere they stay instant (a height that cannot interpolate would otherwise snap late). Only `content-visibility` is `allow-discrete`.

## Demo Transfer (2026-11-03)

The rest of the motion study's pages and motion, consolidated in the UI release
stack led by PR #735. Behavior future agents must preserve:

- **Workshop and My account frame**: `dashboard/layout.tsx` and `account/layout.tsx` render `WorkspaceShell`, `WorkspaceSidebar` and the streamed `WorkspaceSidebarData`; links come from `workspaceNav.ts`. `readWorkspaceIdentity()` never creates a seller profile and each read fails on its own. The two layouts are siblings. A loading or failed identity read reserves the space and leaves navigation available. Never restore a previous viewer’s identity or badge counts from a module cache. Announce the unread or fulfillment count and whether it is a lower bound. Top-level headings in both areas use `font-display page-title`.
- **Workshop overview** (`dashboard/page.tsx`, `workshopQueue.ts`, `workshopData.ts`): attention, order and message reads go through `readOptional`, so one failure degrades instead of blanking the banners and sidebar. Never show "All caught up" when a read failed or the 50-order window was full; the window reads only the newest orders, so a full one gets the "Check your older orders" row. Seller listing reads stay in `workshopData.ts` so Listing RLS has one place to convert. Refund labels use `orderRefundedAway()`, the same rule as the sales list. Known limit: "to ship" still counts disputed or held orders because the summary row has no case or hold fields.
- **Seller listing actions**: Workshop and the owner shop grid pass the displayed listing's updatedAt in milliseconds. Compare against the authorized row and check again under the mutation lock. Hide and Mark sold use the existing owner row lock because their SQL transition requires a null timestamp. The owner grid reads revisions in the same statement as its catalog page. Keep the two-row outer bound for cardinality checks and query planning. Public cards do not need revisions.
- **Listings page**: `/dashboard/listings` owns seller listing management, with `setStatus`, `deleteListing` and `withdrawListingReview` moved unchanged to its `actions.ts`. Its In stock filter owns inventory controls and bounded pagination; `/dashboard/inventory` redirects there so old notifications and bookmarks keep working without a second capped listing read. Saved searches live only at `/account/saved-searches`.
- **Messages**: on `lg` the thread sits beside `ConversationRail`, fed by `/api/messages/inbox` (`messageInboxRatelimit`, private no-store). The site header is not pinned on `/messages/*` (`Header.tsx` `pinned`), so the thread header must stay `sticky top-0`; a page offset leaves messages showing above it. Message bubbles use `[overflow-wrap:anywhere]`, superseding the older `break-all` note. `formatSnippet()` must never return a structured body.
- **Search** (`SearchBar.tsx`, `smartSearch.ts`, `recentSearches.ts`): `parseSmartSearch` must leave sizes ("under 30 inches", "under 24 x 36") and small numbers after age words as plain searches. Enter uses `enterHref`, which never includes a guessed category; the visible row's `href` may, because its chips show it. Closing the panel cancels pending answers, so reopening with text calls `refreshSuggestionsForOpen()`. Recent searches stay in browser storage and clear with local account state.
- **Cart stepper** (`useQuantitySteps.ts`): each press shows at once, the first saves and later presses collapse into one more save. Minus clamps to the stock limit, because the server refuses every quantity above it. While a save runs, Continue uses `aria-busy` and a click guard rather than `disabled`, so it doesn't blink.
- **Commission dialog**: `CommissionPostButton` stays a real link to `/commission/new`; a plain signed-in click opens the dialog. A request being sent can't be dismissed. Post waits for photos still uploading. Backdrop closing must ignore the overlay's scrollbar.
- **Photo motion** (`photoMotion.ts`, `usePhotoViewerMotion.ts`): the four viewers grow from and shrink to the source photo. Closing mid-open continues from the current transform. `ListingGallery` shows the viewer's photo behind it (`mainIndex`), so closing elsewhere doesn't flash the old one. The card flyer is a clipped copy of what the card shows, including hover zoom and hover photo; it holds over the gallery until the page's image is `complete` and fades if the visitor scrolls or leaves. `LISTING_GALLERY_FRAME_HEIGHT` is shared with `listing/[id]/loading.tsx` so the skeleton can't drift from the gallery.
- **`FlipList`**: reads `offsetLeft`/`offsetTop` from a `relative` list, never `getBoundingClientRect`, so a card mid-glide isn't taken for its home. A change partway through continues from the current offset. The list clips `overflow-x` only while gliding, because Grid to List would otherwise widen the page.
- **Maps**: every map calls `paintGrainlineMapColors(map)` once after construction. Colors must fail soft; a renamed upstream layer keeps its stock color. The homepage map retains each marker by maker id across source and viewport updates so a resize cannot interrupt the pin entrance.
- **Buttons and dialogs**: `.btn[aria-busy="true"]` shows a wait cursor and `.btn[aria-disabled="true"]` a default one. `useBodyScrollLock` must not cancel Space on a focused control. Toasts sit at `z-[10000]`, above dialogs.
- **Deliberately not ported**: page slides, hero and banner parallax, the scroll-driven card rise, the "View piece" hover tag, the demo's tall category list with counts, and the homepage promise band and category-tile counts while the catalog is small.

## Motion Pass 2 (2026-10-30)

Ports the motion prototype's header and the effects Drew named, and fixes the
first pass's rough edges. Behavior future agents must preserve:

- **Header**: see the hero/header contract above. Sticky elements below it
  use `--site-header-h` (`4rem`, `4.375rem` from `lg`). `html` has no
  scroll-padding; anchors get their offset from `scroll-margin-top` on
  `section[id], [data-scroll-anchor]`.
- **Search suggestions**: the panel never closes and reopens while typing. On first empty focus it waits for one final popular-search set instead of painting fallback terms and then replacing them with live terms.
  The first letter narrows the recommended searches locally and offers a
  "Search for" row; while results load, that local panel stays up. The
  entrance stagger plays only for `SUGGESTION_STAGGER_MS` after the panel
  opens, so new results swap in place instead of replaying (the "jiggle").
  Results list pieces and shops first, then categories, then stories.
  Debounce is 150ms. The panel is solid white and springs open.
- **Listing card photos**: a shimmer (`.card-shimmer`) holds the space while
  a late photo loads; the photo then fades and sharpens in. The hover second
  photo swaps with a 150ms fade (the zoom keeps its slower 600ms ease).
- **Product rows**: `ScrollFadeRow arrows` shows previous/next buttons on
  hover-capable devices that glide the row about one screen of cards; they
  hide at either end and never appear on touch.
- **Page changes**: `src/app/template.tsx` fades and lifts page content in
  on client-side navigation only; the first page load is never animated.
  The header lives in the root layout, outside the template, so it stays put.
- **Parallax**: the homepage hero photo (`.hero-parallax` wrapper) and the
  maker spotlight photo (`.photo-drift`, drawn 112% tall inside an
  `overflow-clip` frame) drift with CSS scroll-driven animations only.
- **Popovers** (menu card, search panel) open with a gentle spring.
- **Batch two**: buttons press in slightly (`scale: 0.97` from the base
  layer, so any `scale-*` utility on a button wins). Add to cart confirms with
  a drawn check (`.check-draw`, `pathLength={1}`) and "Added" for 1.8s. The
  listing price rolls on every option change after the first render. Save
  search's bookmark fills and bumps. The browse Grid/List highlight
  slides; it animates because the element survives the client navigation.
- **Batch three**: listing cards do not animate as they scroll into view.
  Add to cart also sends a copy of the main gallery photo
  (`[data-fly-to-cart-source]`) flying into the visible header cart
  (`[data-cart-target]`) via `src/lib/flyToCart.ts` (Web Animations, skipped
  under reduced motion). Gallery arrows are white and fade in on hover (always
  visible on touch). `.smooth-details` accordions show a "+" that turns into a
  close mark. Empty-state icons float (`.float-gently`). Homepage text links
  nudge their arrow on hover. Checkout step content rises in and the current
  step pill springs in (`[data-cart-steps]`). "Use my location" spins its icon
  while locating. Map pins drop in the first time each maker appears, paused
  until the map is on screen (`data-pins-visible`). Browse filter chips and
  review rating bars followed in batch four.
- **Audit fixes (2026-10-30, three-agent review of PR #715)**: the site
  header is pinned on every page except message threads (`/messages/[id]`,
  which pin their own chat header and composer); only the homepage animates
  header padding/color, and over the photo it adds a dark scrim and cream
  focus outlines for contrast. Maker banners render exactly as cropped (no
  drift). Scroll-linked effects need `overflow-clip` (not `overflow-hidden`)
  on their frames and page wrappers, or the timeline attaches to that box and
  never runs. A `scroll-mt-*` utility replaces the base anchor offset, so it
  must include `--site-header-offset` plus anything else pinned. The maker tab
  sections' `scroll-mt-14` does not yet, so their headings hide under the bars;
  see #1804. `SectionTabs` moves focus into the chosen section and never writes
  the URL hash (that re-syncs Next's router state). `btn` text may wrap
  (`text-wrap: balance`) and its hover styles apply only on hover devices.
  The popover pop-in/out classes are disabled under reduced motion. Listing
  reviews use one `groupBy` for count, average and breakdown.
- **Batch four**: the maker page (`/seller/[id]`) is one page with an
  Etsy-style sticky section bar (`SectionTabs`): three combined tabs, Shop
  (featured work, every listing, customer photos), About (story, workshop,
  gallery, pickup map, blog posts) and Policies & FAQ, shown only when they
  have content. The bar sits under the pinned header, its underline slides to
  the section being read, and tapping glides there (sections carry
  `scroll-mt` for the two bars). Drew asked for combined tabs, not one per
  block. Browse shows applied filters as removable espresso chips that pop in
  (`.filter-chip-in`), with "Clear all"; the price chip shows the amounts
  actually applied. Listing reviews show a 5-to-1 star breakdown whose bars
  fill on scroll (`.rating-bar-fill`); it counts the same visible reviews as
  the average, and a half star counts toward the star below it.
- **Batch five**: tapping Buy or Add before every option is chosen shakes
  and announces the "choose an option" reminder (`.hint-shake`; the
  purchase panel counts blocked clicks in a capture handler and the reminder
  re-keys on that count). A removed browse filter chip shrinks away
  (`FilterChipLink`, 180ms, then navigates; modified clicks and reduced
  motion navigate straight away) and the browse result count rolls. Cart
  amounts roll when they change (`RollingAmount`, same render-time key
  pattern as the listing price); the full cart skeleton shows only on the
  first load, so a quantity change no longer flashes the page, and quantity
  controls wait while a reload or removal is in flight (`cartBusy`) so two
  updates cannot race. A removed cart row slides out for 240ms before the
  request (`.cart-row-leaving`); batch six added an Undo toast. The gift-note options ease open, shipping-rate radios fill
  with a spring (`radio-spring` utility; native control in forced-colors
  mode), and the Stripe payment step shows a shimmer until its iframe has
  drawn (a `ResizeObserver` on the form wrapper, with a 10s give-up); no
  scripts were added, so `docs/checkout-script-inventory.md` is unchanged.
  Not done, deliberately: the card-to-gallery photo morph (needs view
  transitions across a route change), browse grid reflow animation (filters
  are full navigations), and zooming the homepage map in place.
- **Batch six (Drew's picks from the motion study)**:
  - **Toasts** (`Toast.tsx`, built on Codex PR #627's timing and dismissal
    logic; its test is ported as `tests/toast-behavior.test.mjs` with extra
    cases): espresso pills (`rounded-3xl`, so wrapped text stays inside),
    just below the header on phones (clear of bottom-pinned composers and
    sheet buttons) and springing up at the bottom centre from `sm`. They
    pause while hovered or focused and slide away when dismissed (removed on
    `animationend`, at once under reduced motion, so no timer outlives a
    toast). Errors keep `role="alert"`, stay until dismissed and carry a red
    dot. Each pill is its own status/alert region; the container is not an
    `aria-live` region too, so nothing is announced twice. At most three
    show; a fourth pushes out the oldest. `toast(message, type, { action })`
    adds one action, and such toasts live 12s instead of 6s; using a toast
    button returns focus to where it was before entering the toast. Add to
    cart offers "View cart"; removing a cart row offers "Undo" (re-adds the
    same options and quantity; the saved browser cart restores the exact
    entry; `/api/cart` now returns each line's `selectedVariantOptionIds`).
    Undo belongs to the Cart step: leaving it dismisses the Undo toast
    (`toast()` returns an id and `useToast()` exposes `dismiss`), because a
    re-added line would not match the payment sessions checkout opens.
  - **Cart quantity**: the select shows the picked quantity while it saves
    (`pendingQuantities`), and uses `aria-disabled` rather than `disabled`
    while the cart is busy so keyboard focus stays on it. `cartBusy` covers
    reloads, quantity saves and removals, so two updates cannot overlap and
    an older reload cannot bring back a removed line.
  - **Early purchase clicks**: the listing panel counts only clicks on the
    purchase buttons (`data-purchase-action`), not clicks inside the inline
    Buy now dialog, and the inline option reminder replaces the old
    "select all options" error toasts.
  - **Popups**: menus, the notification list, badge explanations and the
    report menu are white cards (`rounded-2xl`, `popover-shadow`,
    items `rounded-xl hover:bg-[#F7F5F0]`); dialogs use `modal-card`
    with a warm scrim (`bg-[#14100D]/45`) and spring in
    (`.modal-backdrop-in`, `.modal-card-in`).
  - **Sliding toggles** (`SegmentedControl`): cream track, white thumb that
    springs to the choice; radio mode is a keyboard radiogroup, link mode
    moves the thumb on click before the page arrives. Used for browse
    Availability (desktop and mobile), Grid/List, message filters, saved
    tabs, blog sort and Commission Room All / Near me.
  - **Number rolls** (`RollingText`, behind `RollingNumber` and
    `RollingAmount`): the old value slides out as the new one slides in,
    upward when it grows and downward when it shrinks; the outgoing copy is
    out of flow, removed when its roll ends, and never rendered under
    reduced motion, so it cannot widen the page or match find-in-page. Used for the listing price,
    cart totals, browse count, follower and helpful counts.
  - **Filters**: see the FilterSidebar entry under Search & Browse. Desktop
    keeps an always-visible floating column (recommended to Drew over a
    full-width grid with a slide-in panel; his call is pending). The
    desktop price fields are controlled and never re-keyed, apply on Enter
    or when focus leaves both fields (moving Min to Max does not navigate),
    accept "$1,250"-style input with an inline error otherwise, and every
    other filter link carries a typed price along. Full-width
    `SegmentedControl` tracks size options to their labels and let a long
    label wrap rather than overflow; `labelledBy` names the group from a
    visible legend. Availability reads All / In stock / Made to order.
  - **Header in the first HTML flush**: `Header` and `SearchBar` must not
    call `useSearchParams` (it suspends during prerender, which kept the
    header out of the server HTML and shifted every page by its height once
    it streamed in). They read the query string through
    `SearchParamsListener`, a null-rendering child in its own Suspense
    boundary, and the root layout renders `<Header />` without a Suspense
    wrapper. Guarded by `tests/search-ui-regressions.test.mjs`.

## UI Correction Pass (2026-12-07)

Behavior from the ui-polish branch and Codex's P52 correction packet that
future agents must preserve:

- **Unsaved-change guard** (`useUnsavedChangesGuard`): after a declined Back
  it steps *forward* onto the existing guard entry; do not re-push a new
  one (browsers may skip script-added entries on a later toolbar Back).
  `ActionForm` no longer exempts links inside its own form.
- **Programmatic draft edits**: widgets that change a form without a native
  input event (photo/gallery/cover buttons, listing type, rich-text toolbar,
  variant/tag buttons, map click/drag and location search selection)
  call `notifyFormDraftChange()` from `src/lib/formDraftChange.ts`. A failed
  `ActionForm` save restores the latest edited draft, not the older
  submitted snapshot, when the person kept editing while it was pending.
  A successful save also preserves newer plain-field edits, without replacing
  fresh server-owned hidden revision values. Initialization is not a user edit.
- **No nested forms** inside `ActionForm` (the rich-text link editor is a
  `role="group"` with button handlers).
- **Linked blog comments** (`?comment=`): every ancestor must pass the same
  visibility filter as the discussion before it is reinserted.
- **Checkout success groups** only sessions Stripe confirms share the
  primary session's buyer and `checkoutGroupId`; a session Stripe can't be
  asked about stays in retry state, never in paid counts or totals. Confirmed
  foreign sessions are excluded. Partial/unconfirmed receipts keep the bounded
  `ProcessingRefresh` mounted and preserve the group through sign-in.
  [Receipt retry behavior](docs/analytics-review-20261212.md#december-15-receipt-retry-after-a-lookup-error)
  keeps failed primary and order reads manual. A charge mismatch goes to
  support without a retry. Never start another automatic cycle on Check again.
  [Terms recovery](docs/analytics-review-20261212.md#december-15-terms-and-receipt-recovery)
  checks the reviewing account before writing. After an uncertain response,
  reload the gate to check saved state before offering another submission.
- **Server actions report outcomes**: Mark all read, featured listings, FAQ
  delete, avatar removal and Feature Maker return `{ ok | applied }`; never
  broadcast or toast success on a refused, write-free path. Set featured
  makes at most one toggle (never a corrective second commit).
- **Inventory** reads watcher counts in batches of 100 (the authority's
  bound); do not raise that bound to fit a caller.
- **Inbox and thread dates** count whole calendar days in the zone
  (`src/lib/inboxTime.ts`), and inbox stamps re-render at local midnight.

## Pending Tasks

### Code Change Safety Rules
- Before every coding pass, read this `CLAUDE.md` and follow the project rules here.
- NEVER remove or modify existing functionality unless explicitly told to
- Before editing any file, read the ENTIRE file first — not just the section you're changing
- After making changes to a file, verify that ALL existing features in that file still work (event handlers, API calls, JSX elements)
- If you're adding a new component or feature to a file, do NOT delete or restructure existing code in that file
- Run `npx tsc --noEmit` after every file change, not just at the end
- When replacing a component (e.g., UserButton → UserDropdown), verify ALL functionality of the old component is preserved in the new one
- After every audit/fix pass: update `audit_open_findings.md` with status and a short fix note for each closed item, update `CLAUDE.md` when architecture/helpers/env/schema behavior changed, run verification, then make a scoped commit before continuing to the next pass.
- Keep commits batch-sized and coherent. Do not let hundreds of unrelated edited files accumulate uncommitted; stage only files that belong to the pass being committed.
- `audit_open_findings.md` remains the per-finding source of truth. `CLAUDE.md` should summarize architectural behavior, reusable helpers, migrations, env vars, and workflow rules only.

**TypeScript: zero `tsc --noEmit` errors** (maintained as of 2026-04-01)

### Launch status

Launch status lives only in `docs/launch-checklist.md` and `docs/deferred-launch-backlog.md`. A control counts as done only with a dated retained artifact.

### Process

**Every Claude Code session must update CLAUDE.md at the end** — add or update sections for all features built, all bugs fixed, all schema/API/UI changes made. Keep CLAUDE.md as the authoritative reference for the current state of the codebase.

## Security Hardening (complete — 2026-03-31)

### Rate limiting

All limiters live in `src/lib/ratelimit.ts` (Upstash Redis sliding-window). All 429 responses use `rateLimitResponse(reset, message)` helper — returns human-readable retry time ("a moment" / "N minutes" / "N hours" / "tomorrow at HH:MM AM") + `Retry-After` + `X-RateLimit-Reset` headers.

`src/lib/ratelimit.ts` is the only inventory of limits. Mutations and database-backed public reads use `safeRateLimit`. Only view, click and health telemetry use `safeRateLimitOpen`.

### Spam prevention guards

All blocked actions return 400; spam attempts for self-actions are also logged to Sentry via `logSecurityEvent()` in `src/lib/security.ts`.

Favorite creation must honor block state in both directions before writing `Favorite` or creating a `NEW_FAVORITE` notification. A blocked user should not be able to use favorite notifications as a harassment channel.

| Guard | Where | Status |
|---|---|---|
| Self-review blocked | `api/reviews/route.ts` | Added + Sentry logged |
| Self-follow blocked | `api/follow/[sellerId]/route.ts` | Present + Sentry logged |
| Own-commission interest blocked | `api/commission/[id]/interest/route.ts` | Present + Sentry logged |
| Duplicate commission interest blocked | DB `@@unique` constraint | Present |
| Commission interest on non-OPEN request | `api/commission/[id]/interest/route.ts` | Present |
| Self-messaging blocked | `messages/new/page.tsx`, `api/messages/custom-order-request` | Present |
| Reviewing own listing blocked | `api/reviews/route.ts` | Present (same as self-review) |

### Input sanitization (`src/lib/sanitize.ts`)

- `sanitizeText(input)` — normalizes NFKC, strips bidi controls including U+061C, zero-width chars, null bytes, HTML tags, dangerous protocol text including entity/whitespace-obfuscated `javascript:`/`data:`/`vbscript:`/`file:`, event handler attributes, and folds common Cyrillic confusables used for Latin impersonation; used on short fields.
- `normalizeUserText(input)` is the canonical low-level Unicode cleanup boundary for NFKC normalization, bidi/zero-width/null stripping, and Cyrillic confusable folding. Notification payloads, profanity checks, tag normalization, AI prompt-injection redaction, and AI alt-text sanitization must import this helper instead of copying local regex tables.
- `sanitizeRichText(input)` — stores long-form user text as plain text by running the same canonical user-text normalization plus `sanitize-html` with no allowed tags/attributes, then stripping dangerous protocols and event handler text. Do not preserve markup here; long-form fields render as React text nodes, and blog markdown is sanitized at write plus has its own explicit `renderBlogMarkdown()` sanitizer.
- `truncateText(input, maxLength)` is code-point-safe (`Array.from`), not UTF-16 `slice()`. Use it anywhere user-facing text is capped after sanitization, including render-time caps.
- `avatarInitial()` / `avatarInitials()` in `src/lib/avatarInitials.ts` centralize fallback avatar initials. Do not derive initials with `charAt(0)`, `[0]`, or `slice(0, 1)` on user names; those split surrogate pairs and can render broken emoji/astral characters.

Applied at DB boundary: listing title/description (new + edit), seller displayName/tagline/bio/story/FAQ, commission title/description/timeline, review text, broadcast messages, message/case/custom-order bodies, checkout gift notes, user-report details, saved-search queries, seller fulfillment notes, blog title/body/excerpt/meta description, shipping-address lines, Stripe order-item listing snapshots, and admin audit reasons.

### Numeric validation

Price: ≥ $0, ≤ $100,000 · Stock: non-negative · Processing time: min ≤ max and ≤ 365 days · Commission budget: min ≤ max, non-negative.

### Sentry security tracking (`src/lib/security.ts`)

`logSecurityEvent(event, details)` — Sentry breadcrumb for all events; `captureEvent` for `ownership_violation`, `spam_attempt`, `account_state_violation`, `auth_challenge_failed`, and `token_rejected`.

### Bot prevention — `chargesEnabled`

Migration `20260331205748_charges_enabled`: `chargesEnabled Boolean @default(false)` on `SellerProfile`. Browse, homepage Fresh/Favorites, similar items, and seller shop all filter `seller.chargesEnabled: true`. Dashboard shows amber "Connect Stripe" warning when false. Stripe Connect callback (`api/stripe/connect/create`) sets `chargesEnabled = account.charges_enabled`. All 7 existing sellers backfilled to `true` via `scripts/backfill-charges-enabled.ts`.

### Clerk security dashboard evidence (external)

- Required before launch: bot protection via Cloudflare Turnstile, disposable email blocking, email subaddress blocking, strict user enumeration protection, account lockout policy, staff/admin MFA or a documented enforcement plan, breached-password protection if available on the active Clerk plan, and multi-account/spam controls if available on the active Clerk plan.
- Do not close audit items for these settings from source review alone; record current Clerk Dashboard screenshots/exported evidence or an explicit plan/exception in launch records.
- Clerk Turnstile requires `https://challenges.cloudflare.com` in `script-src`, `script-src-elem`, `frame-src`, and `connect-src`; do not remove it from CSP or Clerk signup CAPTCHA can fail, especially in Safari.

## PWA Setup (complete — 2026-03-31)

- **`public/manifest.json`** — name, short_name, description, start_url, display: standalone, background_color `#FAFAF8`, theme_color `#1C1917`, shortcuts (Browse, My Account), categories (shopping, lifestyle)
- **`public/icon-192.png`** and **`public/icon-512.png`** — generated from `public/logo.svg` via `sharp`; regenerated with `#1C1917` dark background so logo is visible on all surfaces (192×192 and 512×512)
- **`public/favicon.png`** — copy of `icon-192.png`; used as the browser tab favicon (replaces `favicon.ico` which was the Vercel default triangle)
- **`src/app/layout.tsx`** — `icons: { icon: "/favicon.png", apple: "/icon-192.png" }`; also has `manifest`, `appleWebApp`, `formatDetection`, `viewport` with `themeColor`
- **`src/app/offline/page.tsx`** — server component; logo + "You're offline" heading + "Try again" link (`<a href="/">`)

## Security Headers (complete — 2026-03-31)

`next.config.ts` updated with `headers()` async function applying to all routes (`source: '/(.*)'`):

| Header | Value |
|---|---|
| `X-DNS-Prefetch-Control` | `on` |
| `X-Frame-Options` | `SAMEORIGIN` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Cross-Origin-Opener-Policy` | `same-origin-allow-popups` |
| `Cross-Origin-Resource-Policy` | `same-site` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(self)` |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` |

**CSP status**: `Content-Security-Policy` (**enforced** as of 2026-04-02). Previously report-only; switched after fixing missing `https://clerk.thegrainline.com` in `script-src-elem` which caused 3K Sentry CSP violation events. Violations continue to be logged to `/api/csp-report` and Sentry under tag `csp_violation`.

## chargesEnabled Backfill (hotfix — 2026-03-31)

The `chargesEnabled Boolean @default(false)` field caused all existing sellers to fail the new filter, blanking browse. Two rounds of backfill were needed:
- **Round 1**: `scripts/backfill-charges-enabled.ts` — updated sellers with `stripeAccountId` (2 sellers). Browse still showed 0 — active listings belonged to dev sellers without Stripe.
- **Round 2**: `updateMany` with no `where` clause — set all 7 existing sellers to `true`. Going forward, only brand-new sellers need to complete Stripe Connect to appear publicly.

**Stripe webhook now handles `account.updated`**: When Stripe notifies of a seller account status change, `chargesEnabled` is synced automatically. If a seller's account is disabled, Sentry is notified via `logSecurityEvent`. `account.application.deauthorized` clears `stripeAccountId` and sets `chargesEnabled = false` when a seller disconnects the platform.

## Content Security Policy (enforced — 2026-04-02)

`Content-Security-Policy` is **enforced** in `next.config.ts` as of 2026-04-02. Was report-only; switched after fixing missing `https://clerk.thegrainline.com` in `script-src-elem` (was causing 3K Sentry CSP violation events from Clerk's custom domain scripts). Clerk bot protection also requires `https://challenges.cloudflare.com` in `script-src`, `script-src-elem`, `frame-src`, and `connect-src` for Cloudflare Turnstile CAPTCHA.

**Violation reporting**: `POST /api/csp-report` — public route (in middleware `isPublic`); logs sanitized Sentry breadcrumbs; captures Sentry events for `script` and `frame` directive violations; logs to console in dev mode. Reports are sanitized through `src/lib/cspReport.ts` before Sentry capture: document/referrer query strings are stripped, blocked/source URLs are reduced to origins or CSP keywords, breadcrumbs use `cspReportBreadcrumbData()`, and checkout/cart document paths are tagged with `checkout_surface=true` so payment-page script/frame violations can be monitored separately for PCI evidence.

**Directives summary**:

| Directive | Key allowed sources |
|---|---|
| `script-src` | `'self' 'unsafe-inline'` (Next.js hydration bootstrap only; no `'unsafe-eval'`) + Clerk custom domain + Cloudflare Turnstile |
| `script-src-elem` | `'self' 'unsafe-inline'` + `clerk.com *.clerk.accounts.dev *.clerk.com clerk.thegrainline.com js.stripe.com challenges.cloudflare.com` |
| `style-src` | `'self' 'unsafe-inline'` |
| `img-src` | `'self' data: blob:` + explicit Grainline CDN/R2, Clerk, Stripe, and map tile origins |
| `font-src` | `'self' data:` |
| `connect-src` | `'self'` + Clerk, Stripe (`api` + `hooks` + checkout), Cloudflare Turnstile, R2/CDN, Sentry, Upstash, OpenStreetMap/OpenFreeMap, `wss://*.clerk.*` |
| `frame-src` | `'self'` + Stripe, Clerk, Cloudflare Turnstile, YouTube no-cookie, Vimeo |
| `worker-src` | `'self' blob:` |
| `media-src` | `'self'` + explicit Grainline CDN/R2 origins, R2 API origin when configured, and legacy UploadThing/UTFS origins |
| `object-src` | `'none'` |
| `form-action` | `'self'` + Clerk (`*.clerk.accounts.dev *.clerk.com`) |
| `frame-ancestors` | `'self'` (equivalent to `X-Frame-Options: SAMEORIGIN`) |

**CSP maintenance**: When adding new third-party services, add their domains to `next.config.ts` `securityHeaders`. Any violations in production appear in Sentry under tag `csp_violation`.

**Checkout script inventory behavior**: `docs/checkout-script-inventory.md` is the source of truth for browser code that can execute on `/cart`, `/listing/[id]` Buy Now, and `/checkout/success`. `EmbeddedCheckoutPanel` is the only local component that calls `loadStripe()`. Do not add third-party scripts, tag managers, fraud widgets, analytics, or runtime eval requirements to checkout/payment surfaces without updating that inventory, tightening CSP with explicit hosts, and adding tests. Stripe.js must remain loaded directly from `https://js.stripe.com`; do not self-host or add stale SRI hashes.

## Business (2026-04-01, updated 2026-04-24)

- **Texas LLC filed** ✅
- **EIN obtained** ✅
- **Business bank account opened** ✅
- **Business address** ✅ — Registered Agents Inc., 5900 Balcones Drive STE 100, Austin, TX 78731; filled in Terms + Privacy (was "[YOUR ADDRESS]")
- **DMCA agent registration** ✅ — DMCA-1071504, registered 2026-04-14
- **Geo-block**: US-only (Canada removed from middleware + Terms + Privacy)
- **Operating agreement** ✅ — template sufficient for solo launch; attorney can polish later
- **Texas marketplace facilitator registration** ✅ — completed 2026-04-18. First quarterly return due 2026-07-20; file even with zero sales.
- **Attorney review**: budget $1,500–$3,000; bring pre-launch checklist + 196-item discussion list — LAUNCH BLOCKER
- **Trademark Class 035 filing**: ~$350 when ready (clearance search needed — "Grainline Studio" conflict)
- **Business insurance**: general liability + cyber liability + marketplace product liability

## External Services & Vendors

### DMCA Designated Agent
- Registration: DMCA-1071504
- Service Provider: Grainline LLC (address on file with the DMCA directory; use the registered-agent public address in site copy)
- Designated Agent: Joseph Young c/o Registered Agents Inc., 5900 Balcones Drive STE 100, Austin TX 78731
- Email: legal@thegrainline.com
- Update at: copyright.gov DMCA Designated Agent Directory

### Texas Registered Agent
- Registered Agents Inc.
- 5900 Balcones Drive STE 100, Austin, TX 78731
- Used for: LLC Certificate of Formation, DMCA agent address, Terms/Privacy contact address
- Annual fee paid

### Cloudflare Email Routing (set up 2026-04-14)
- Domain: thegrainline.com
- Routing addresses (all forward to the private founder inbox):
  - legal@thegrainline.com (DMCA, legal notices)
  - support@thegrainline.com (general support)
  - hello@thegrainline.com
  - abuse@thegrainline.com
- MX records: route1.mx.cloudflare.net, route2.mx.cloudflare.net, route3.mx.cloudflare.net
- Existing Resend setup unaffected (Resend uses send.thegrainline.com subdomain for outbound only)

## Geo-Blocking (complete — 2026-04-01, US-only updated 2026-04-01)

US only (Canada removed to align with Terms of Service Section 31). Implemented in `src/middleware.ts` at the top of the middleware function body, before auth checks.

- Reads Vercel's trusted `x-vercel-ip-country` header in middleware. Next 16 no longer exposes `request.geo`; non-Vercel deployments need their own trusted geo source. Local dev has no Vercel country header, so geo-blocking never fires locally.
- Non-US requests are redirected to `/not-available`
- `/not-available` is in `isPublic` so the redirect doesn't loop through auth
- Static assets (`/_next`, `/favicon`, `/logo`, `/icon`, `/manifest`, `/robots`, `/sitemap`) are allowed through without redirect
- Only explicitly allowed API routes bypass geo-blocking: health/deep-health, CSP reports, cron routes, Clerk/Stripe/Resend webhooks, signed unsubscribe, support/data-request intake, and case escalation (the route still requires a signed-in user). Do not reintroduce an all-`/api` bypass.
- **`src/app/not-available/page.tsx`** — branded page with logo, "Not available in your region" heading, brief explanation, VPN note; `robots: { index: false }` metadata

## Notification Preferences (complete — 2026-04-01)

Sellers and buyers can control which in-site notifications they receive.

### Schema
- **`User.notificationPreferences Json @default("{}")`** — stores preference booleans keyed by `VALID_PREFERENCE_KEYS`; `false` means opted out for default-on notifications, and default-off notifications require explicit `true`. Migration: `20260401003152_notification_preferences`; raw-managed migrations `20260529070500_json_shape_and_size_guardrails` and `20260531033000_prune_unsupported_email_preferences` enforce known boolean keys at the DB boundary through `grainline_notification_preferences_valid()`. Readers must normalize through `normalizeNotificationPreferences()` before checking values; do not cast raw JSON to `Record<string, boolean>`. When adding a preference key, update both `src/lib/notificationPreferenceKeys.ts` and the raw DB validator migration/function contract.

### `createNotification` — preference check
Before inserting a notification, fetches the recipient's `notificationPreferences`, normalizes to known boolean keys, and returns `null` (skips create) if the normalized in-app value is `false`. Never throws — preference failures don't break the main flow.

### Settings pages (`/account/settings`, `/dashboard/seller`)
- Server components; auth required
- `/account/settings` queries `notificationPreferences` + `sellerProfile` presence and shows buyer/account-level notification preferences.
- `/dashboard/seller` shows shop-level in-app and email preferences.
- Default-off visible preference: email `EMAIL_SELLER_BROADCAST` only. In-app notices are delivered unless explicitly turned off (`grainline_notification_create_core` blocks only an explicit `false`), and the toggles show that. Money, order, Case and account notices (`isAlwaysOnInAppPreferenceKey`) cannot be turned off through the route; a stored `false` from before still silences them until the SQL core ignores it.
- Visible email toggles must correspond to currently gated sender paths. Seller settings currently show only `EMAIL_CUSTOM_ORDER`, `EMAIL_NEW_REVIEW`, `EMAIL_VERIFICATION_APPROVED`, and `EMAIL_VERIFICATION_REJECTED`; account settings show `EMAIL_NEW_MESSAGE`, `EMAIL_CUSTOM_ORDER`, and `EMAIL_BACK_IN_STOCK`. Do not add toggles for order, shipping, case, or refund mail, keys that have no sender, or any other intentionally always-on path.
- Guild approval/rejection/warning/revocation emails, including cron-driven Guild Member/Guild Master revocations and warnings, must check `EMAIL_VERIFICATION_APPROVED` or `EMAIL_VERIFICATION_REJECTED` before sending.
- Account and seller settings state that order/new-sale, shipping, case, and refund notices are always sent. Do not add toggles for their legacy preference keys unless the product decision and every delivery boundary are deliberately changed together.
- Linked from Account Settings section on `/account` as "Notification preferences →"
- **NotificationBell** `markAllRead` button always visible in dropdown (removed `unreadCount > 0` condition); styled `text-xs text-neutral-500 hover:text-neutral-800 underline`

### `NotificationToggle` component (`src/components/NotificationToggle.tsx`)
- `"use client"` — optimistic toggle (immediate UI update, revert on error)
- Calls `POST /api/account/notifications/preferences` with `{ type, enabled }`

### Preferences API (`/api/account/notifications/preferences`)
- Auth required; reads current prefs JSON, sets `prefs[type] = enabled`, writes back via `prisma.user.update`

## Performance Improvements (complete — 2026-04-02)

- **Notification polling** (`NotificationBell.tsx`): now adaptive 60s/5min/15min/stop based on tab visibility and recent activity. `UnreadBadge.tsx` default remains slower than the original 15s polling cadence.
- **Notification cleanup prune**: `/api/cron/notification-prune` owns this; `GET /api/notifications` performs no cleanup writes
- **Browse `getSellerRatingMap` N+1 fixed**: reads the persisted `SellerRatingSummary`, so there is no seller-wide `Review` aggregation on the browse page load
- **Popular tags API** (`GET /api/search/popular-tags`): dynamic route backed by `unstable_cache` tag `popular-listing-tags`; search bar shows top 8 listing tags on focus when input is empty, with a small fallback list if the DB has no public inventory yet
- **Popular blog tags API** (`GET /api/search/popular-blog-tags`): dynamic route backed by `unstable_cache` tag `popular-blog-tags`; `BlogSearchBar` uses this endpoint (not `/api/search/popular-tags`) — shows popular blog topics, not listing tags, with fallback topics when no published posts qualify
- **Search suggestions trigger at 2 chars** (was 3) — faster discoverability
- **`NotificationBell` gated on sign-in state**: `useUser().isSignedIn` checked before any fetch — no 404 polls for signed-out users
- **Header `cart:updated` listener gated on `isLoggedIn`**: only fires `loadCartCount` when `loadAll` confirmed sign-in — eliminates signed-out cart 401s on add-to-cart events
- **`UserAvatarMenu` dropdown z-index confirmed** at `z-[200]`; Clerk modal CSS overrides confirmed in `globals.css` (`z-index: 9999`, `min-width: min(90vw, 800px)`)
- **ISR not applied** — block filtering requires per-user server rendering on all public listing/browse pages. Per-user caching is the correct future optimization when traffic justifies it.
- **`/api/health`** — dynamic deep endpoint (`force-dynamic`) for UptimeRobot monitoring; checks DB, Upstash Redis, and R2 `HeadBucket` reachability and returns 503 on dependency failure

## Input Validation — Zod (complete — 2026-04-01)

All 33 API route files that accept request bodies now use **Zod** for schema validation. Schemas are colocated at the top of each route file (not in a shared file). Validation runs immediately after auth + rate-limit checks, before any database calls.

**Pattern used in every route:**
```ts
import { z } from "zod";

const MySchema = z.object({
  field: z.string().min(1).max(200),
  optionalField: z.number().positive().optional(),
});

export async function POST(request: Request) {
  // 1. auth check
  // 2. rate limit check
  // 3. Zod parse
  let body;
  try {
    body = MySchema.parse(await request.json());
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid input", details: e.errors }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  // 4. database calls using body.field (typed and validated)
}
```

**Standard constraints applied:**
- Prices in cents: `z.number().int().min(0).max(10000000)` (max $100,000)
- Text fields: `.max(N)` matching existing `.slice(0, N)` guards
- Enums: `z.enum([...])` with literal values from the route's existing logic
- IDs: `z.string().min(1)`
- Booleans: `z.boolean()` (not strings)
- Arrays: `z.array(...).max(N)` with reasonable limits

**Skipped routes** (no request body parsing):
- `src/app/api/stripe/webhook/route.ts` — reads raw body for HMAC verification
- `src/app/api/clerk/webhook/route.ts` — reads raw body for svix verification
- `src/app/api/csp-report/route.ts` — logging sink, no state mutation, body structure is browser-defined

## CSRF Audit (complete — 2026-04-01)

All Next.js API routes are implicitly CSRF-safe for browser requests because Clerk's middleware enforces SameSite cookies and the App Router does not set CORS headers by default. Full audit documented in `src/lib/security.ts` (block comment at top of file).

**Public POST/PATCH/DELETE routes (no `auth()` call) and why each is safe:**

| Route | Reason safe |
|---|---|
| `POST /api/stripe/webhook` | Stripe-Signature HMAC verification; no session cookie |
| `POST /api/clerk/webhook` | Svix signature verification; no session cookie |
| `POST /api/csp-report` | Read-only logging sink; no state mutation |
| `POST /api/newsletter` | Creates inactive pending subscriber and sends confirmation email; IP-rate-limited |
| `POST /api/newsletter/confirm` | Activates only with the random confirmation token; cross-origin browser headers rejected |
| `POST /api/listings/[id]/view` | Analytics-only increment; deduped via httpOnly cookie |
| `POST /api/listings/[id]/click` | Analytics-only increment; no sensitive mutation |

All other POST/PATCH/DELETE routes call `auth()` and return 401 before any data access.

## Comprehensive Security Audit (2026-04-17)

Full-codebase audit across 79 API routes, 8 parallel audit passes. 44 findings identified and fixed in a single commit. Zero TypeScript errors. All fixes deployed to production.

### Critical fixes
- **Blog XSS/media privacy** — `marked.parse()` output is centralized in `src/lib/blogMarkdown.ts` and rendered through `renderBlogMarkdown()`. The sanitizer uses `sanitize-html` (pure JS, no jsdom dependency), caps rendered markdown at 200k code points with `truncateText()` before parsing, strips scripts/event handlers/unsafe link schemes, allows only `https`/`mailto` link schemes, strips `target`/`rel` attributes supplied by user HTML, and removes markdown `<img>` tags unless `src` passes `isR2PublicUrl()` (current Grainline media + legacy UploadThing). Do not render blog markdown directly in `blog/[slug]/page.tsx`.
- **JSON-LD XSS** — All 12 `dangerouslySetInnerHTML={{ __html: JSON.stringify(...) }}` instances across 6 files were vulnerable to script-tag breakout via user-controlled strings (e.g. listing title `</script><script>alert(1)`). `JSON.stringify` does NOT escape `</`. `src/lib/json-ld.ts` exports `safeJsonLd()` which escapes `<`, `&`, line/paragraph separators, and bidi controls before JSON-LD insertion. Applied to all JSON-LD script tags: listing detail, seller profile, makers, commission, metro browse, metro+category browse.
- **Blank-target link behavior** — all `<a>` and Next `<Link>` elements with `target="_blank"` must include `rel="noopener noreferrer"` or at least `rel="noreferrer"`. Regression coverage lives in `tests/link-security.test.mjs`; do not add blank-target admin/public links without a rel boundary.
- **Stock oversell race** — Webhook used `Math.max(0, staleQty - qty)` which is not atomic under concurrent webhooks. Replaced with raw SQL `GREATEST(0, "stockQuantity" - qty)` (floor at 0, prevents negative stock). Both cart and single-listing webhook paths fixed. File: `src/app/api/stripe/webhook/route.ts`.
- **No stock check at checkout** — Neither checkout route validated `stockQuantity >= requested quantity` for IN_STOCK items. Added guards to both `checkout-seller` and `checkout/single`. Buyers now get 400 "Not enough stock" instead of a Stripe session for unavailable items.
- **Private listings on seller profile** — `src/app/seller/[id]/page.tsx` listing query had no `isPrivate: false` filter. Custom order listings reserved for specific buyers appeared publicly. Fixed.
- **Attachment URL phishing** — `sendMessage` accepted arbitrary URLs in message attachments with no domain validation. New writes now validate first-party media URLs through the shared URL-validation helpers, and read-time message attachment parsing defaults to R2/current first-party media validation with sanitized/capped metadata. Non-first-party URLs are silently skipped or fail closed. Files: `src/app/messages/[id]/page.tsx`, `src/lib/messageBodies.ts`, and `src/lib/urlValidation.ts`.

### Map dependency compatibility (2026-09-08)

For MapLibre 6, all map components use `src/lib/maplibreClient.ts` and the
versioned same-origin worker assets prepared by `npm run dev` / `npm run build`.
Preserve the WebGL 2 fallback and privacy-radius behavior. See
`docs/dependency-security-20260908.md` for packaging and verification gates.

### High fixes
- **checkout-seller: vacationMode** — Route was missing vacation check (checkout/single had it). Added guard after chargesEnabled check.
- **checkout-seller: self-purchase** — Route was missing buyer === seller check. Added guard (Stripe ToS violation).
- **Refund double-refund race** — `sellerRefundId` null-check and Stripe call were not atomic. Added `prisma.order.updateMany({ where: { sellerRefundId: null } })` atomic lock with rollback on failure. Also added partial refund amount cap against order total. File: `src/app/api/orders/[id]/refund/route.ts`.
- **Case resolve: Stripe refund outside transaction** — Stripe refund issued before DB transaction; failure orphans the refund. Added try/catch with `ORPHANED REFUND` console.error for manual reconciliation. Added partial refund cap. File: `src/app/api/cases/[id]/resolve/route.ts`.
- **Label purchase double-purchase race** — Read-check guard for `labelStatus !== "PURCHASED"` races under concurrent requests. Added atomic `$executeRaw` UPDATE with WHERE condition + rollback on Shippo failure. File: `src/app/api/orders/[id]/label/route.ts`.
- **listingSnapshot never written** — `OrderItem.listingSnapshot` was always null despite being documented. Added snapshot capture (title, description, priceCents, imageUrls, category, tags, sellerName, capturedAt) to both webhook order creation paths. Expanded single-listing query to include snapshot fields.
- **Sentry `sendDefaultPii: true`** — Server, edge, and client configs now set `sendDefaultPii: false`; Sentry log forwarding is disabled with `enableLogs: false`; DSNs are read from env instead of source literals.
- **Sitemap leaks private listings** — `src/app/sitemap.ts` had no `isPrivate: false` filter. Private listing IDs were published in sitemap.xml. Fixed.
- **Custom listing `reservedForUserId` not validated** — `dashboard/listings/custom/page.tsx` accepted any `reservedForUserId` without verifying it matched the other conversation participant. Added validation.

### Medium fixes
- **Webhook cart quantity desync (fix #11)** — Webhook read live cart `it.quantity` for OrderItem creation and stock decrement, but a buyer could modify cart quantities via `/api/cart/update` between Stripe session creation and webhook execution. Order records would show different quantities than what was paid. Fix: webhook now expands `line_items` from the Stripe session, builds a `paidItemMap` (listingId → {quantity, priceCents}), and uses those authoritative values instead of live cart data. Cart is still read for listing metadata (title, photos, seller) and snapshot fields, but quantity and price come from Stripe.
- **Stock decrement floor at 0** (history; superseded by the Stock Reservation System below, and the webhook no longer decrements) — Upgraded from Prisma `{ decrement }` to raw SQL `GREATEST(0, "stockQuantity" - qty)`. Under concurrent webhooks, `{ decrement }` is atomic but can go negative (e.g. two buyers both buy the last item, both webhooks fire, stock goes to -1). The `GREATEST(0, ...)` floor prevents negative stock while still marking SOLD_OUT.
- **Low-stock notification accuracy** (history; see the Stock Reservation System below) — Both cart and single-listing webhook paths then re-read `stockQuantity` from DB after the decrement (not from the stale pre-decrement query). Prevents false low-stock notifications under concurrent purchases.
- **Stale cart price** — `checkout-seller` used `CartItem.priceCents` (snapshot from add-time) instead of live `listing.priceCents`. Changed `unit_amount` and `itemsSubtotalCents` to use `i.listing.priceCents`.
- **displayName max 200 vs Stripe 100** — Zod `displayName` max was 200 in both checkout routes; Stripe's `display_name` limit is 100. Tightened to `.max(100)`.
- **Rate limiters added** — 7 new limiters wired into 9 routes: `shippingQuoteRatelimit` (quote), `newsletterRatelimit` (newsletter, IP-keyed), `blogCommentRatelimit` (comments), `notifyRatelimit` (stock notifications), `stripeConnectRatelimit` (connect/create + connect/dashboard + connect/status), `clickDedupRatelimit` (per-IP+listing 24h dedup on click endpoint).
- **/api/health in isPublic** — UptimeRobot was getting 401s. Added to middleware public list.
- **Case resolve: partial refund stock restore** — Changed condition from `resolution !== "DISMISSED"` to `resolution === "REFUND_FULL"`. Partial refunds no longer restore full inventory (consistent with seller refund route).
- **Seller email leak** — `cart/route.ts` used `seller?.user?.email` as `sellerName` fallback. Removed; now falls back to `"Seller"`.
- **`buyer: true` over-fetch** — 4 files (sales detail, sales list, buyer order detail, checkout success) fetched entire User row including `shippingPhone`, `notificationPreferences`, `banReason`. Narrowed to `{ id, name, email, imageUrl }`.
- **cart/add: no status check** — DRAFT/SOLD/HIDDEN listings could be added to cart. Added `status !== "ACTIVE"` guard.
- **cart/update: no stock validation** — Buyer could set quantity to 50 when 1 in stock. Added IN_STOCK quantity check.
- **Custom order request: target not verified as seller** — Route checked User existence but not SellerProfile or `acceptsCustomOrders`. Added both checks.
- **Admin verification: 6 actions missing audit log** — `approveGuildMember`, `rejectGuildMember`, `approveGuildMaster`, `rejectGuildMaster`, `revokeMember`, `revokeMaster` now all call `logAdminAction`.
- **Click endpoint: missing per-listing 24h dedup** — View endpoint had `profileViewRatelimit` per IP+listing; click endpoint only had global IP limit. Added `clickDedupRatelimit` with same pattern.
- **Edit listing: priceCents=0 allowed** — Create blocked `<= 0` but edit only blocked `< 0`. Changed to `<= 0`.

### Low fixes
- **Fulfillment state machine** — No backwards transition guard. Added `validTransitions` map; returns 400 for invalid transitions (e.g., DELIVERED → SHIPPED).
- **Admin email HTML injection** — `body.replace(/\n/g, "<br/>")` with no escaping. Added `&`, `<`, `>` escaping before `<br/>` conversion.
- **Webhook P2002 handling** — Concurrent duplicate webhook delivery caused unhandled P2002 → 500 → noisy retry loop. Added P2002 detection in outer catch, returns 200.
- **Webhook payment_status** — Missing `s.payment_status !== "paid"` assertion after session re-retrieval. Added defense-in-depth check.
- **Banned user messaging** — `sendMessage` didn't check `me.banned`. Added guard returning `{ ok: false, error: "suspended" }`.
- **`/api/whoami` sessionId** — Public endpoint returned Clerk `sessionId`. Removed from response.
- **Self-favorite** — Seller could favorite own listings (+1 to relevance score). Added seller ownership check before upsert.
- **`console.log` in favorites** — Debug statements logging internal DB user IDs and roles to Vercel logs. Removed.
- **Sentry tracesSampleRate** — Was `1` (100%) in all 3 configs. Changed to `0.1` (10%) to reduce cost/quota usage.

## Second Security Audit (2026-04-18)

Focused audit on code paths NOT covered by the prior 44-finding audit. 6 agents scanned seller dashboard actions, review/follow/block edge cases, search/browse/listing detail, cron/email/notifications, account pages, and infrastructure/deps/config.

### Critical fixes
- **@clerk/nextjs 7.0.7 → 7.2.3** — fixes middleware route protection bypass (GHSA-vqx2-fgx2-5wq9). Attacker could access `/dashboard`, `/admin`, etc. without auth.
- **@clerk/nextjs 7.2.3 → 7.3.0** (2026-05-01) — fixes authorization bypass when combining organization/billing/reverification checks (GHSA-w24r-5266-9c3c). Lockfile-only bump via `npm audit fix`; the package.json `^7.2.3` caret range already covered 7.3.0. Affected transitive packages: `@clerk/shared 4.8.2 → 4.9.0`, `@clerk/backend 3.2.13 → 3.4.4`, `@clerk/react 6.4.2 → 6.5.0`. CI's `npm audit --audit-level=high` had been red for ~24h before the patch.
- **next 16.2.1 → 16.2.6** — fixes Server Components DoS (GHSA-q4gf-8mx6-v5v3) and later Next 16.2 patch advisories. Crafted request crashes Vercel instance.
- **next 16.2.6 → 16.2.12** (2026-07-25) — fixes the reachable App Router Server Action denial of service (GHSA-m99w-x7hq-7vfj) plus the July 2026 Next 16.2 middleware, SSRF, cache, image, and Server Function advisories. Grainline uses App Router Server Actions, so this is a production security patch rather than CI-only maintenance.
- **next 16.3.8 → 16.4.2 and @sentry/nextjs 10.58.0 → 10.76.2** (2026-10-22) — fixes the newly disclosed Next.js Image Optimization and cached-function remote-code-execution advisories, the App Router Server Action denial of service, and Sentry's tunnel-route middleware bypass. Grainline uses each affected surface, including the `/monitoring` Sentry tunnel, so these are production security patches. `eslint-config-next` stays on the same 16.4.2 line. The same lock refresh moves `sanitize-html` to 2.18.1 and the compatible `qs`/`fast-uri` transitive fixes.
- **Dependency audit exception posture (re-reviewed 2026-10-23)** — the legacy `minimatch@3` path resolves the official callable CommonJS `brace-expansion@1.1.21` bounded backport. A separate exact dev-only exception covers only GHSA-vfj7-8cjw-p6xm through `eslint-config-next`'s pinned `fast-glob` chain and expires at `2026-11-21T00:00:00Z`; `braces@3.0.3` remains the latest published release, no patched release exists, and `eslint-config-next@16.4.2` still pins `fast-glob@3.3.1`. The production dependency tree has no high or critical advisory, every other high/critical advisory fails closed, and the exception must be removed or separately re-reviewed by expiry.
- **Dependency audit overrides (reviewed through 2026-10-22)** — keep narrow transitive overrides when an upstream package pins a vulnerable compatible dependency and a major downgrade/upgrade would be riskier. Current security overrides include `browserslist@4.28.8`, Prisma CLI's unused-in-Grainline MySQL driver `mysql2@3.24.2`, `deepmerge-ts@8.0.2`, `js-cookie@3.0.7`, `postcss@8.5.23`, and `valibot@1.4.2`. `sanitize-html` is directly patched at `2.18.1`. Dependency-hygiene tests pin each reviewed resolution and both production and full-tree high/critical audits remain fail-closed; do not replace this with `npm audit fix --force`.

### High fixes
- **Banned seller listings via direct URL** — `listing/[id]/page.tsx` had no `seller.user.banned` check. Added `notFound()` after chargesEnabled check. Contrast: `seller/[id]/page.tsx` already had this.
- **CSP frame-src** — YouTube (`youtube-nocookie.com`) and Vimeo (`player.vimeo.com`) added for blog video embeds. R2 CDN added to `media-src`. Unused `fonts.gstatic.com` removed from `font-src`.

### Medium fixes
- **Edit listing page info disclosure** — `dashboard/listings/[id]/edit/page.tsx` loaded any listing by ID with no auth. Now uses `findFirst` with `seller: { user: { clerkId } }` ownership filter.
- **toggleFeaturedListing** — No ownership check; any listing ID could be featured. Added `prisma.listing.count({ where: { id, sellerId } })` guard.
- **CRON_SECRET undefined bypass** — Both cron routes compared `Bearer ${undefined}` which an attacker could match. Changed to fail-closed: `if (!cronSecret || bearer !== cronSecret)`.
- **Broadcast imageUrl** — Accepted any string. Changed Zod to `z.string().url().regex(/^https:\/\//)`.
- **Notification preferences allowlist** — `type` field accepted arbitrary strings; users could silence always-on notifications like `LISTING_APPROVED`. Changed to `z.enum([...34 valid keys...])`.
- **Browse input bounds** — `q` capped at 200 chars; `pageNum` capped at 500; `minPrice`/`maxPrice` clamped to `[0, 500000]` (raised from 100K to 500K for high-value custom furniture).
- **Blog search rate limiting** — Both `/api/blog/search` and `/api/blog/search/suggestions` now have IP-based `searchRatelimit`; the main search caps query text at 200 chars, tags at 20, page at 1000, and limit at 50. Suggestions use the shared 80-char `normalizeSearchSuggestionQuery()` cap.

### Low fixes
- **Review edit/reply sanitization** — PATCH review and seller reply were missing `sanitizeRichText()` (POST had it). Added to both.
- **Profile text field sanitization** — `dashboard/profile/page.tsx` `updateSellerProfile` was missing `sanitizeText`/`sanitizeRichText` on tagline, bio, storyBody, policies (the `dashboard/seller` version had them). Added.
- **Gift wrap price bounds** — No min/max validation. Clamped to `[0, $100]` (10000 cents).
- **Seller/listing page user over-fetch** — `seller/[id]/page.tsx` narrowed from `user: true` (13 fields) to 5 fields. `listing/[id]/page.tsx` narrowed from `user: true` to 5 fields.
- **Follow re-notification** — `NEW_FOLLOWER` notification fired on every follow POST (including re-follows via upsert update branch). Added `findUnique` check; notification only sent on new follows.
- **Admin email try/catch** — `resend.emails.send()` was called without try/catch. Wrapped.
- **Saved posts block filter** — Blog posts tab on `/account/saved` was missing `blockedSellerIds` filter. Added.
- **Following listing count** — `_count.listings` included DRAFT/HIDDEN/PRIVATE. Changed to `{ where: { status: "ACTIVE", isPrivate: false } }`.
- **Case thread staff email** — Case message author email leaked to buyers for EMPLOYEE/ADMIN authors. Now shows "Grainline Staff" instead.

### Database indexes (migration `20260416120000_add_performance_indexes`)
- `Order(paidAt)` — analytics range queries
- `Order(fulfillmentStatus)` — dashboard/admin order filters
- `SavedSearch(userId)` — user's saved searches lookup
- `Case(buyerId)` — buyer order detail case lookup
- `Case(status, createdAt)` — admin cases queue sort
- `CaseMessage(caseId)` — case thread message loading
- `Notification(read, createdAt)` — cleanup cron and read/unread filtering

### Known remaining items (not security-critical)
- Historical Prisma dev-tooling dependency audit path: direct Prisma packages are now aligned at 7.9.0 and `npm audit --audit-level=high` reports zero vulnerabilities after the 2026-07-21 advisory refresh. Keep the direct Prisma trio (`prisma`, `@prisma/client`, and `@prisma/adapter-pg`) aligned before future Prisma upgrades; do not restore the obsolete Hono overrides removed with Prisma 7.9.0.
- Legacy note superseded: `Conversation`/`Message` retention is now explicit, and account deletion uses anonymization/soft deletion instead of hard-deleting users.
- `UserReport` missing `resolvedAt`/`resolvedById` fields — audit trail gap

### Post-audit review fixes (2026-04-18)
- **Cron routes added to `isPublic`** — `/api/cron(.*)` was missing from middleware's public list. Vercel Cron couldn't reach the guild-metrics and guild-member-check routes because Clerk middleware blocked them before the `CRON_SECRET` check could run. Now functional.
- **Browse price cap raised $100K → $500K** — high-value custom furniture (dining tables, commissioned pieces) was being filtered out. Upper bound kept to prevent abuse via absurd values in PostgreSQL queries.
- **Notification preference keys: shared constant** — `VALID_PREFERENCE_KEYS` exported from `src/lib/notificationPreferenceKeys.ts` as single source of truth. Preferences API imports it instead of duplicating 34 strings. Adding new notification types now requires updating only one file.
- **`$queryRawUnsafe` security comment** — Added rationale comment to `src/app/commission/page.tsx` explaining why `$queryRawUnsafe` is used and confirming all user input is bound via positional parameters.

### Deployment rule
**Apply database changes before the deployment that needs them.** Migrations run only through the protected GitHub workflow for that release, from the exact clean `main` commit, never from a workstation or the Vercel build. Then deploy that same commit as a runtime-only Vercel release (see **Deployment** under CI/CD and `docs/runtime-db-credential-separation.md`). Index-only migrations are safe to apply after deploy (queries are slower but correct). Never run naked production Prisma migrations or re-add an owner/admin database variable to Vercel.

### Infrastructure improvements (2026-04-18)
- **`.github/dependabot.yml`** — weekly npm security updates; minor/patch grouped into one PR and major version bumps grouped into a separate manual-review PR; 10 open PR limit. Would have caught the Clerk 7.0.7 auth bypass CVE automatically.
- **`.github/workflows/ci.yml`** — runs `npm run audit:dependencies` first, then `prisma generate`, the database proofs, `npx tsc --noEmit`, lint, tests and the production build on every PR and push to main. Node 22. `prisma generate` is required before `tsc` because Prisma 7 changed the client generation output. Keep direct Prisma packages (`prisma`, `@prisma/client`, and `@prisma/adapter-pg`) on the same minor version in `package.json` and `package-lock.json`; mismatched CLI/client/adapter minors are dependency hygiene failures. High/critical production advisories are all blocking. Development advisories are also blocking except for the exact, time-bounded GHSA-vfj7-8cjw-p6xm lint-tool chain documented above; no other advisory exception is permitted.

### Dependency upgrades (via Dependabot PR #2, 2026-04-18)
- Prisma 7.6.0 → 7.7.0, Stripe SDK 19.0 → 19.3, React 19.2.4 → 19.2.5
- @sentry/nextjs 10.46 → 10.49, maplibre-gl 5.22 → 5.23, resend 6.1 → 6.12, svix 1.89 → 1.90
- AWS SDK (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) and type definition updates
- **Stripe `apiVersion`**: `src/lib/stripe.ts` pins `"2025-10-29.clover"` explicitly. Accounts v2 creation overrides only the raw `/v2/core/accounts` request to `"2026-02-25.clover"` in `stripeConnectV2State.ts`. Keep CLAUDE.md and the Stripe client/helper versions in sync whenever the SDK/API version changes.
- **Seed scripts**: obsolete root demo seeds (`prisma/seed.ts`, `prisma/seed-bulk.ts`) were removed because they were excluded from typecheck and used stale Prisma client wiring. The supported seed entry point is `npm run seed:metros`, which runs `prisma/seeds/metros.ts` intentionally outside the production build/typecheck path.
- **Webhook oversell detection** — removed. Stock is reserved with a sufficient-stock predicate when Checkout opens, so the webhook neither decrements stock nor logs `[OVERSELL]`.
- **Neon connection pooler** — TODO comment in `prisma/schema.prisma` documenting when to switch to pooled connection string (`-pooler` hostname). Current `PrismaPg` adapter in `src/lib/db.ts` uses direct connection via `DATABASE_URL`. Switch when concurrent connections exceed ~50.

## Performance Optimization — Batch 1 (2026-04-18)

### Image loading
- **`loading="lazy"`** added to 15 image locations across ListingCard (all listing grids/scroll rows), RecentlyViewed, FeedClient (listings, blog, broadcasts), browse featured/list-view, homepage Meet a Maker (banner + avatar), homepage blog covers + author avatars, homepage From Your Makers cards, and the former multi-tile homepage media (since removed). The current local hero photograph is intentionally preloaded through `next/image`; do not apply this historical lazy-loading note to it. Previously: 0 images had lazy loading; all ~51 homepage images loaded eagerly.
- **R2 cache headers**: `CacheControl: "public, max-age=31536000, immutable"` set on all new uploads via `PutObjectCommand` in `src/app/api/upload/presign/route.ts`. Keys include timestamp+random suffix so they are content-addressed and never change. Previously: no cache headers — images may have been re-fetched from R2 origin on every visit. Note: existing images uploaded before this change still lack cache headers; they would need a one-time migration script to set headers on existing R2 objects.

### JavaScript bundle
- **Maplibre GL lazy-loaded** via `next/dynamic({ ssr: false })` in `MakersMapSection.tsx`. Defers ~1MB maplibre-gl JS bundle until the map section hydrates client-side (below the fold on most viewports). Loading skeleton shown while JS loads. Previously: statically imported — every homepage visitor downloaded the full map library.
- **Maplibre CSS removed from `globals.css`** (was `@import 'maplibre-gl/dist/maplibre-gl.css'` — 68KB parsed on every page of the entire site). CSS import moved into each map component individually (AllSellersMap, LocationPicker, SellersMap, MapCard, MaplibreMap). With dynamic import, CSS is code-split and only loaded when a map renders. Non-map pages (browse, listing detail, cart, checkout, account, blog) pay zero CSS cost.

### CSS animations
- **ScrollSection `transition-all` → `transition-[opacity,transform]`** — previously told the browser to watch all CSS properties for changes on every scroll-triggered fade-in animation, causing unnecessary style recalculation. Now only transitions the two properties that actually change.

### Batch 2 (planned, not yet implemented)
- Deduplicate `getBlockedUserIdsFor` call (called twice per homepage load for logged-in users)
- Fix `getSellerRatingMap` N+1 on homepage (single JOIN like browse page already does)
- Parallelize featured maker + seller ratings + logged-in user data queries
- Add `take: 200` limit on mapPoints query (currently serializes all opted-in sellers into RSC payload)

### Batch 3 (planned, requires external service)
- Cloudflare Image Resizing (`?width=400&format=webp`) for responsive image delivery
- Or `next/image` with custom R2 loader
- `fetchpriority="high"` on LCP images

## Blog & Commission Room UX Fixes (2026-04-18)

- **`@tailwindcss/typography` installed** — `@plugin "@tailwindcss/typography"` in `globals.css`. Blog post body `prose` classes now functional: paragraph spacing, styled headings, blockquotes, code blocks, lists. Previously all `prose-*` classes were no-ops since blog launch (plugin was never installed).
- **Blog comment thread borders** — `border-neutral-100` → `border-neutral-300` on L2/L3 reply indent lines in `BlogReplyToggle.tsx`. Threading hierarchy now visible (was white-on-white).
- **Blog cover images** — fixed `h-44` → `aspect-[16/9]` on grid cards. Consistent proportions regardless of source image shape.
- **Blog featured post label** — amber "Featured" badge added above the type badge on the hero card. Previously the featured post was larger but had no label.
- **Commission reference image disclaimer** — added to create form: "Only upload images you own or have permission to share. Reference images are visible to makers who view your request." Addresses the legal gap where buyers upload Pinterest/Google images with no guidance.
- **Commission interest button** — upgraded from `text-xs border-only` to `text-sm rounded-md bg-neutral-900` filled button. Primary conversion action is now visible and tappable on mobile. Confirmed state also restyled.
- **Commission reference images** — 64px → 96px with `rounded-lg` on board cards. Reference images are the most compelling visual element on a commission request; they were barely visible before.

## Stock Reservation System (2026-04-18)

Stock is now reserved at checkout time (session creation), not at payment time (webhook). Eliminates the oversell race condition where two concurrent buyers could both pay for the last item.

### Flow
1. **Checkout route** (both `checkout/single` and `checkout-seller`): `createSnapshotSingleCheckoutStockReservation()` or `createSnapshotCartCheckoutStockReservation()` writes a `CheckoutStockReservation` row and atomically decrements stock in the same DB transaction with `WHERE id = X AND sellerId = Y AND status = 'ACTIVE' AND listingType = 'IN_STOCK' AND stockQuantity >= qty`. If 0 rows affected → 400 "not enough stock". Two concurrent buyers can't both reserve the last item.
2. **Stripe session creation.** Both routes check the embedded payment session, reservation, buyer, payload hash, lock key and secret before publishing the ready lock. After a possible creation, `recoverFailedCheckoutCreation` requires a matching expired unpaid reply before requesting stock restoration. An explicit refusal before creation can abort immediately. A lost bind response can leave the durable reservation bound. Respect the database's `retained` result.
3. **Paid completion.** The paid order transaction consumes the existing reservation without a second decrement. A completed session can still be awaiting payment.
4. **Expiry and asynchronous payment failure.** Signed webhook claims pass through `restoreUnorderedCheckoutStockOnce()`. Only the database restores stock. A missing reservation raises a diagnostic. Only a signed legacy event with no reservation identifier can use its matching session ID and metadata key to clear a ready lock.
5. **Reservation repair.** The scheduled worker checks stale bound reservations with Stripe and the database. It separates deferred paid sessions with no local order at inspection from completed unpaid sessions and technical failures. The database can release stale unbound rows without a provider lookup. See [checkout recovery evidence and remaining checks](docs/analytics-review-20261212.md#december-13-checkout-creation-and-cleanup).

### Validation ordering (critical invariant)
**Stock reservation MUST be the last validation before `stripe.checkout.sessions.create`.** All 400-return paths (chargesEnabled, offersGiftWrapping, HMAC verification, listing status, isPrivate, self-purchase, vacation mode) must precede the reservation. After stock is reserved, later failures must throw so the reservation restore path runs; do not add post-reservation validation returns.

### Error handling
- **Stripe session creation failure**: both checkout routes restore through `abortCheckoutStockReservation()` using the durable reservation id. The stale-reservation cron is the backup if the process dies before the catch block can run.
- **Cart partial batch failure**: reservation creation and all stock decrements happen inside one DB transaction, so item A cannot stay decremented if item B fails.
- **Expired + completed race**: the restore operations (`grainline_checkout_reservation_webhook_restore` and its buyer and seller siblings) refuse when an `Order` exists for the session, so a paid session's stock is NOT restored. They take the session advisory lock before that check and before claiming `RESTORED`, so restore/rollback/stale-repair work serializes with paid webhook completion for the same Stripe session.
- **line_items expansion**: webhook uses `"line_items.data.price.product"` (not just `"line_items"`) to access `product.metadata.listingId`. Without the product expansion, `price.product` is a string ID, not an object with metadata.
- **expires_at = 31 minutes** (not 30): Stripe's minimum is exactly 30 minutes. Clock skew between `Date.now()` and Stripe's server could reject sessions at the 30-minute boundary. 1-minute buffer is standard practice.
- **Shipping-rate token subject binding**: `/api/shipping/quote` must sign a server-computed `subjectHash` for the quoted cart/listing package and quantity state, and checkout routes must recompute that hash from live server state before `verifyRate()`. Do not trust a client-provided shipping amount/token that only binds seller/listing, buyer, postal code, and amount; stale rates from another tab must fail closed after cart quantity/package changes.
- **Checkout lock ready-transition errors**: after Stripe Checkout session creation, a thrown `markCheckoutLockReady()` error must not return the live Stripe session to the buyer. The checkout route must record bounded Sentry telemetry, try to expire the session, restore unordered reserved stock if expiry succeeded, best-effort release the local checkout lock, and return a conflict so the buyer retries from a clean quote/session path.
- **Payment form recovery** — Keep [Check payment status](docs/analytics-review-20261212.md#december-15-payment-form-recovery) available outside the hosted frame in Cart and Buy Now. Never reload the listing to retry Stripe. Retire the old callbacks, verify the same session on the server and mount a fresh panel only for a payable result. Invalidate unfinished lookups on pagehide. Keep unresolved IDs in memory for the current account only. For [interrupted cart creation](docs/analytics-review-20261212.md#december-15-interrupted-cart-checkout), stop before starting another maker and verify the attempt before returning to payment. A checkout group hint can only compare against the independently verified result. Never use it to select a group. Keep each observed [cart delivery choice](docs/analytics-review-20261212.md#december-15-cart-delivery-recovery) with its session in memory through processing and separate checkout waits. A response containing only handles cannot confirm or change pickup.
- **Checkout rollback/resume window**: Buy Now explicit close and Back request cancellation while a payment form is open. After submission, retire that form before navigation and retain the [same payment status link](docs/analytics-review-20261212.md#december-15-buy-now-receipt-recovery) in the current account’s dialog. Never infer a session ID from a client secret. Passive unmount or non-cached pagehide cleanup applies to newly created sessions only. Another tab may still be using a resumed or reused payment. On a [cached Buy Now return](docs/analytics-review-20261212.md#december-15-interrupted-buy-now-checkout), retire the panel without cancellation. Verify the original session and pickup or shipping choice before showing a form, even if creation finished while away. Wait for the page to return before navigating to a confirmed receipt. Keep unresolved payments out of shipping and verify the receipt server-side. Cart multi-seller checkout must not expire open sessions on browser `pagehide`, refresh, or ordinary navigation because `/cart?step=payment` server resume depends on the Stripe sessions and checkout locks staying open. Cart rollback belongs to the explicit "Back to shipping" action before any seller payment completes. If rollback fails or the browser closes before cleanup, stock/session cleanup falls back to Stripe's `checkout.session.expired` webhook and the stale-reservation cron. The buyer-visible reservation lock can still last until the 31-minute session expiry window. Do not describe client rollback as guaranteed immediate release.

### Stripe webhook setup required
Platform snapshot webhooks stay on `/api/stripe/webhook` with `STRIPE_WEBHOOK_SECRET` and must be subscribed only to the ten handled platform events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `checkout.session.async_payment_failed`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, and `charge.dispute.funds_reinstated`. Do not add `payment_intent.*` events unless checkout payment methods and webhook failure handling are expanded.

Connected-account classic `payout.failed` events stay on `/api/stripe/webhook/connect` with the distinct `STRIPE_CONNECT_WEBHOOK_SECRET`. Keep the compatible payout branch on the platform route only through the provider cutover/drain window; both routes must delegate to `processStripePayoutFailedEvent()` and the same fixed `StripeWebhookEvent` lease so retries remain idempotent. The new Connect endpoint must not subscribe to legacy `account.updated` or `account.application.deauthorized` without a separately proven legacy-account requirement.

Connect v2 thin account notifications stay on `/api/stripe/webhook/v2` with `STRIPE_V2_WEBHOOK_SECRET` and the `v2.core.account` event family. Do not consolidate snapshot and thin-event destinations.

`checkout.session.expired` and `checkout.session.async_payment_failed` restore reserved stock for unpaid sessions. The reservation repair cron is still the fallback for missed webhooks, no-session rows, and stale session rows, so describe this as reduced stuck-reservation risk rather than guaranteed immediate cleanup.

### Seller experience
- Sellers see nothing when stock is reserved or restored. No notifications.
- Sellers only see NEW_ORDER notifications after payment is confirmed (unchanged).
- If a reservation causes stock to hit 0, the listing shows "Out of Stock" to other buyers during the 30-minute window. If the session expires, stock restores and the listing becomes available again automatically.

### Post-implementation audit (2026-04-18)
- **Stale `grainline.co` domain fixed** — 7 files had the old domain in canonical URLs and JSON-LD structured data (blog, browse, listing detail, seller profile, seller shop). All updated to `thegrainline.com`. Google was receiving wrong canonical URLs on every crawl.
- **Debug `console.log` removed** — 3 in webhook (debug output), 5 in `toggleFavorite` action (user ID/role logging). `console.error` calls retained for legitimate error logging.
- **TipTap XSS pipeline verified safe** — pasted HTML in TipTap is preserved in the markdown body, but `renderBlogMarkdown()` strips all dangerous elements (`<script>`, event handlers, `javascript:` URIs) at render time on the blog detail page. Markdown images are not arbitrary remote URLs; they must be uploaded Grainline/legacy media URLs. End-to-end safe.

### Known stock reservation limitations (not bugs — documented)
- **Seller manual restock during live session** — if a seller edits `stockQuantity` via the dashboard while a checkout session holds a reservation, the expired webhook adds back the reserved amount on top of the seller's manual value. Stock can exceed the seller's intended amount. Requires unusual seller + buyer timing.
- **Multi-seller cart partial failure** — if cart checkout creates sessions sequentially and seller B fails after seller A succeeded, seller A's stock is held for 31 minutes until session expiry. Buyer sees an error and cannot retry until expiry. Acceptable at launch volume.
- **Missed expired webhook** — durable reservations and the repair cron reduce the no-session and stale-session crash windows, but cleanup still depends on local order state plus Stripe session retrieve/expire calls. If Stripe is unreachable or returns an unrecognized session state, the row is left for later review/retry. Do not claim stock cleanup is guaranteed immediate; use "reduced risk" and monitor reservation rows if Stripe delivery is degraded.
- **`cart/add` allows adding reserved-but-not-sold items** — a listing with all stock reserved (stockQuantity=0, status=ACTIVE) can still be added to cart. Checkout creation is the enforcement point, where the atomic SQL `WHERE stockQuantity >= qty` blocks the buyer.

## UI Polish — Emoji Removal + Fixes (2026-04-21)

### Emoji → Icons (80+ instances, 28 files)
All emoji replaced with SVG icon components from `src/components/icons/` or plain text:
- Dashboard stats `👁🖱♥🔔` → `Eye`/`Heart`/`Bell` icon components + "clicks" text
- Gift labels `🎁` → `Gift` icon; Shipping `🚚` → `Truck` icon
- Custom order `🎨🔨` → `Palette`/`Hammer` icons; Location `📍` → `MapPin` icon
- Decorative `🪵🪚🎉📢📋` → icon components or removed entirely
- Message snippets `🖼📄📎` → plain text ("Photo", "PDF", "Attachment")
- Error/404 pages → `Wrench`/`Logs` icons; Onboarding → `Store` icon
- Unicode characters `★☆✓✗✕•○` are NOT emoji — these were kept as-is

### Other UI fixes
- **Cart label**: "Grand total (items only)" → "Subtotal (items only)" (shipping not yet calculated at that step)
- **TipTap toolbar**: transaction listener forces re-render so `isActive()` reflects current state immediately after toggling bold/italic/etc.
- **ListingGallery image aspect**: cards and previews use `aspect-[4/5] object-cover`. The gallery uses `LISTING_GALLERY_FRAME_HEIGHT` with `object-contain`, subject to Drew's open gallery decision (#1725).
- **Back buttons**: "Back to Sales" / "Back to Orders" links added to order detail pages
- **Refund button**: partial refund confirm changed from `bg-neutral-900` → `bg-red-600` (destructive action color match)
- **R2UploadButton**: error state added — shows user-facing error message on upload failure, clears on retry/success

## Local Pickup + Display Name Warning (2026-04-21)

### Local Pickup as a Shipping Option
- **Quote route** (`/api/shipping/quote`): injects "Local Pickup (Free)" as a synthetic $0 rate when `seller.allowLocalPickup === true`. HMAC-signed via `signRate()` with `objectId: "pickup"`. Shows first in the ShippingRateSelector radio list via `unshift`.
- **Checkout flow**: no changes needed. Buyer still enters address (Stripe requires it for tax calculation). The `$0` shipping rate flows through HMAC verification and Stripe session creation unchanged.
- **Webhook detection**: already handles pickup — `shippingTitle.toLowerCase().includes("pickup")` matches "Local Pickup (Free)" and sets `fulfillmentMethod: "PICKUP"`.
- **Fulfillment**: pickup orders use seller `ready_for_pickup` followed by buyer-confirmed `picked_up`; the seller cannot assert handoff or start the buyer's Case-window clock.
- **Seller setup**: `allowLocalPickup` toggle in Shop Settings (`/dashboard/seller`). No new fields needed.

### Display Name Soft Uniqueness Warning
- **On save** (`/dashboard/profile` server action): case-insensitive `findFirst` checks for another seller with the same `displayName`. Save always proceeds (soft warning, not hard block).
- **UI**: if duplicate found, redirects to `?warning=duplicate-name`. Amber banner suggests adding location/specialty (e.g. "Oak & Iron Woodworks — Austin").
- **No DB constraint** — display names are not unique at the schema level. This is a UX nudge, not enforcement. Multiple sellers can still have identical names (like Etsy).

### Shipping options variability (documented, no fix needed)
- Shippo API returns live carrier rates that fluctuate in real-time. The buyer-facing quote route sends only destination city/state/postal/country plus `street1: "Rate quote only"` and marks returned Shippo rate IDs with `quote-only:` before signing them. Seller label purchase must treat those IDs as non-purchasable and re-quote with the saved full order recipient address before buying a label.

## Data Integrity & UX Fixes (2026-04-21)

### Security & data integrity
- **Map page** — added `vacationMode: false` + `user: { banned: false }` filters. Vacation/banned sellers no longer appear as map pins.
- **SellerRefundPanel** — hidden when the case already has `stripeRefundId` (admin refund). Prevents double-refund via the seller panel after admin already resolved.
- **Seller rating** — now includes private/custom listing reviews. Previous query filtered by public listing IDs only, excluding all custom work reviews from the seller's average. Changed to query by `listing.sellerId` directly.
- **Case API** — blocks case creation when `fulfillmentStatus === "PENDING"`. Buyers must wait until the order has shipped/been prepared.

### Display & count accuracy
- **Homepage maker count** — filters `chargesEnabled: true`, `vacationMode: false`, `user: { banned: false }`. Was counting all sellers with an ACTIVE listing including banned/vacation.
- **Sales list total** — uses `mySubtotalCents` (this seller's items only) instead of `order.itemsSubtotalCents` (all sellers). Was inflated for multi-seller orders.
- **"See all N pieces"** on seller profile — counts only ACTIVE + non-private listings. Was including SOLD/SOLD_OUT that buyers can't see on the shop page.
- **"In Stock · null available"** — fixed to show "In Stock" without count when `stockQuantity` is null.

### Seller dashboard
- **Guild badge revocation explanation** — both cron routes now update `MakerVerification.status` to `REJECTED`/`GUILD_MASTER_REJECTED` on revocation. Dashboard shows "Your Guild badge was revoked" banner with re-apply guidance.
- **Mark delivered** — button only visible when `fulfillmentStatus === "SHIPPED"` (was always visible regardless of status).
- **Mark sold** — only available from ACTIVE/SOLD_OUT (was allowing DRAFT → SOLD). Guard added to both dashboard and shop actions.
- **Inventory badges** — DRAFT, HIDDEN, Under Review, and Rejected listings now show status badges in the inventory view (were silently bucketed as "Active").
- **Restock HIDDEN → ACTIVE** — documented limitation: restocking always promotes to ACTIVE; seller must re-hide manually if the listing was previously HIDDEN.
- **displayName sanitization** — `sanitizeText()` applied on profile page (was already applied on seller settings page).

### Buyer experience
- **Cart unavailable items** — cart API now returns listing `status` and `sellerVacationMode`. Cart page shows inline warnings ("This item is no longer available" / "Maker is on vacation") and disables "Continue to shipping" when unavailable items are present.
- **Browse filter conflict** — `shipsFilter` no longer overwrites explicit `typeFilter`. Searching for `type=MADE_TO_ORDER&ships=3` no longer returns IN_STOCK results.

### Makers page
- **Zero-listing sellers excluded** — query now requires `listings: { some: { status: "ACTIVE", isPrivate: false } }`.
- **Banner image** — card image now uses `seller.bannerImageUrl` first, falling back to most recent listing photo, then placeholder. Was always using listing photo even when banner was set.

### Low-priority UX improvements
- **"Message Buyer"** — links to `/messages/new?to=buyerId` (was linking to inbox)
- **Inventory stale UI** — `router.refresh()` after stock save so status badges update immediately
- **Old orders $0.00** — fallback to `items.reduce(priceCents * quantity)` when subtotal fields are 0
- **Messages "Sent" tab** — renamed to "Awaiting Reply" (was misleading — filtered by "last message was mine")
- **Order item 404 links** — non-ACTIVE listings render as plain text instead of clickable links to deleted/hidden pages
- **Browse no-results featured** — added `chargesEnabled + vacationMode + banned` seller filters
- **Browse popular tags** — same seller safety filters added
- **About page "Become a Maker"** — links to `/sign-up` for signed-out users, `/dashboard` for signed-in
- **`sendWelcomeSeller`** — confirmed NOT dead code (called in Clerk webhook on `user.created`)
- **[Order history after refunds](docs/analytics-review-20261212.md#december-15-refunds-and-shipment-history)** — Keep shipment, delivery and pickup history visible alongside payment exceptions. A confirmed full refund stops new work. Missing payment confirmation plus refund evidence requires review. Never deduct an unconfirmed amount or offer another refund.
- **Multi-seller receipts** — The local candidate shows verified paid orders from the same checkout even when the final maker’s payment remains unconfirmed. Keep that payment out of database reads and totals. Verify [each shop’s order and label access](docs/analytics-review-20261212.md#december-15-two-shops-in-one-cart) separately. A [direct provider return](docs/analytics-review-20261212.md#december-15-direct-cart-receipts) can recover prior sessions only through recent completed reservations for this buyer and exact checkout group. Verify each payment independently. Apply the [same group checks](docs/analytics-review-20261212.md#december-15-receipt-group-verification) to explicit links and discovered sessions. Never treat an incomplete cart as a legacy receipt. Preserve “View my orders” for missing history. After a failed recheck, [View original payment](docs/analytics-review-20261212.md#december-15-original-cart-payment-status) must never count an open or expired form. [Pending payment checks](docs/analytics-review-20261212.md#december-15-pending-last-maker-receipts).

### Final homepage safety audit (2026-04-21)
- **Former homepage tile query (removed)** — this historical pass added `seller: { chargesEnabled, vacationMode: false, banned: false }`. The current single-photo hero performs no listing-photo query; do not recreate one from this note.
- **Featured maker fallback SQL** — added SellerProfile + User JOINs with safety filters (banned most-reviewed seller could be featured in Meet a Maker spotlight)
- **From Your Makers** — added seller safety filters to both `recentListings` and `recentBlogPosts` queries

### Dead code identified (not removed — low priority)
- `src/app/actions/toggleFavorite.ts` — orphaned server action; `FavoriteButton` uses REST routes. Zero import sites.
- `src/app/api/checkout/route.ts` — legacy single-item checkout was deleted in Phase 6. If this still exists, it's unreferenced dead code.

## Notification & Email Fixes (2026-04-21)

### Approval gating
- **Listing follower notifications** — gated on `finalListing.status === "ACTIVE"` after AI review. PENDING_REVIEW listings no longer trigger `FOLLOWED_MAKER_NEW_LISTING` notifications or emails. Previously, followers received notifications linking to 404 pages.
- **Blog comment notifications** — moved from POST handler (fires on creation with `approved: false`) to the `approveComment` server action in `src/app/admin/blog/page.tsx`. `NEW_BLOG_COMMENT` and `BLOG_COMMENT_REPLY` now fire only when an admin approves the comment.

### Notification dedup
- **Shared helper** — `createNotification()` owns notification dedup. It writes a database-enforced daily `dedupKey` based on UTC day + recipient + type + link, so copy changes in title/body do not bypass dedup.
- **Favorites/follows** — route-local fuzzy dedup was removed. Legitimate distinct users are no longer suppressed by follower-name substring or listing-link-only checks.

### Fulfillment notification matrix (complete)
| Action | Status | In-app notification | Email |
|---|---|---|---|
| `shipped` | SHIPPED | `ORDER_SHIPPED` to buyer | `sendOrderShipped` |
| `ready_for_pickup` | READY_FOR_PICKUP | `ORDER_SHIPPED` to buyer (NEW) | `sendReadyForPickup` |
| buyer receipt confirmation | DELIVERED or PICKED_UP | — | — |

### Other fixes
- **Staff case messages** — now notify both buyer AND seller (was buyer only). Staff role detected via `me.role`. Buyer link → `/dashboard/orders/`, seller link → `/dashboard/sales/`.
- **Seller refund notification** — `CASE_RESOLVED` notification sent to buyer with refund amount when seller issues a refund via `/api/orders/[id]/refund`.
- **Email subject escaping** — `safeSubject()` helper strips `<>"'&` from user names/titles in 6 email subjects.
- **Email img src escaping** — `safeImgUrl()` validates HTTPS + escapes quotes before inserting into `<img src>`.

## Scalability Optimizations (2026-04-18)

### Smart notification polling
`NotificationBell` uses adaptive polling instead of a fixed interval:
- **Active tab + recent activity**: poll every 60 seconds
- **Active tab + idle > 5 min**: poll every 5 minutes
- **Background tab** (`document.visibilityState === "hidden"`): poll every 15 minutes
- **Tab refocused**: immediate fetch + reschedule
- **Dropdown opened**: immediate fetch (unchanged)

Activity tracked via `lastActivityRef` (useRef, not state) — `mousemove`, `keydown`, `click` listeners with 10-second throttle. No re-renders on activity detection. The `setTimeout`-based scheduler reads the ref directly to determine the next interval.

### Homepage query deduplication
- `getBlockedIdsFor()` (new, `src/lib/blocks.ts`) returns both `blockedUserIds` (Set) and `blockedSellerIds` (string[]) in a single Block table query. Homepage previously called `getBlockedSellerProfileIdsFor()` + `getBlockedUserIdsFor()` separately, which queried the Block table twice per page load for logged-in users. Other pages that only need one set still use the individual functions.
- MapPoints query: added `take: 200` limit (was unlimited — serialized all opted-in sellers into the RSC payload). Added `user: { banned: false }` filter.

### Neon connection pooler
Documented in `prisma/schema.prisma`. `DATABASE_URL` should use Neon's pooled endpoint (`-pooler` suffix in hostname) for runtime. `DIRECT_URL` uses the direct endpoint for migrations (PgBouncer doesn't support DDL). Both configured in `prisma.config.ts`. Switch `DATABASE_URL` in Vercel env vars to the pooler endpoint — zero code changes needed.

### Pagination audit (2026-04-21)
Safety caps added to 12 previously unbounded `findMany` queries. These prevent full-table scans at scale without requiring full pagination UI:

| Page | Query | Cap |
|---|---|---|
| `dashboard/inventory` | Redirects to paginated `dashboard/listings?status=stock` | 30 per page |
| `messages` | Conversations inbox | `take: 50` |
| `dashboard/blog` | Author's blog posts | `take: 50` |
| `account/following` | Followed sellers | `take: 50` |
| `account/commissions` | Buyer's commission requests | `take: 30` |
| `account/blocked` | Blocked users | `take: 50` |
| `admin/reports` | Open reports | `take: 50` |
| `admin/blog` | All posts + pending comments | `take: 50` + `take: 30` |
| `admin/verification` | 4 application/member queries | `take: 50` each |
| `seller/[id]` profile | All seller listings | `take: 100` |
| `dashboard` | Saved searches | `take: 20` |

Already paginated (no change needed): `dashboard/sales` (PAGE_SIZE=25), `dashboard/notifications` (PAGE_SIZE=20), `dashboard/orders` (take:20), `admin/audit` (perPage), `admin/broadcasts` (pageSize), `account/saved` (PAGE_SIZE=24), `account/orders` (PAGE_SIZE=20), `browse` (paginated), `seller/shop` (paginated), `blog` (paginated), `admin/cases` (paginated), `admin/orders` (paginated), `admin/users` (paginated), `account/feed` (cursor-based).

Real pagination (PAGE_SIZE + Prev/Next) should be added per page as row counts grow past the safety caps.

### UTC timestamp fixes (2026-04-21)
5 server-side `toLocaleString()` calls replaced with `LocalDate` client component (renders in buyer/seller's local timezone instead of Vercel's UTC):
- `dashboard/sales/[orderId]` — order date, case message timestamps, pickup time
- `dashboard/sales` — order list date
- `checkout/success` — receipt date
- `dashboard/notifications` — notification timestamps

### Other fixes (2026-04-21)
- `checkout/success`: wrapped `stripe.checkout.sessions.retrieve` in try/catch — invalid/expired session_id redirects to `/cart` instead of showing error page
- Both checkout routes: `NEXT_PUBLIC_APP_URL` fallback to `"https://thegrainline.com"` (prevents `undefined/checkout/success` URL on missing env var)

### Remaining Batch 2 items (not yet done)
- Fix `getSellerRatingMap` N+1 on homepage (single JOIN like browse page)
- Parallelize featured maker + seller ratings + logged-in user data queries

## Security Status

Launch status lives only in `docs/launch-checklist.md` and `docs/deferred-launch-backlog.md`. A control counts as done only with a dated retained artifact.

### Security Maintenance Rules

**NEVER put secrets in CLAUDE.md or any tracked file.** This includes passwords, API keys, tokens, DSNs, connection strings, and secret values — even old/rotated ones. Referencing env var *names* (e.g. `SHIPPING_RATE_SECRET`) is fine; referencing their *values* is not. If a secret needs to be documented, write `[REDACTED]` and describe where to find it (e.g. "in Vercel env vars" or "in Neon dashboard"). This rule applies to all Claude Code output — never echo, log, grep for, or display credential values in conversation responses.

**Set-and-forget infrastructure** (already done in source; external dashboard items still need launch evidence):
- Upstash Redis rate limiters — `safeRateLimit` (fail-closed, used for mutations) vs `safeRateLimitOpen` (fail-open, used for analytics)
- Clerk security dashboard settings only after current launch evidence is recorded: bot protection, disposable email blocking, email subaddress blocking, strict enumeration protection, lockout policy, and any staff MFA/breached-password/spam controls available on the active plan
- `chargesEnabled` filter on all public listing queries — prevents ghost sellers
- Stripe `account.updated` and `account.application.deauthorized` webhook handlers

**Checklist for every new API route:**
1. Is it public? If no → add `auth()` as the first check, return 401 before any DB access
2. Add it to `isPublic` in `middleware.ts` only if truly auth-free
3. If it mutates state → add a rate limiter from `src/lib/ratelimit.ts` using `safeRateLimit` (all mutation routes now have rate limits)
4. If it accepts a request body → add a Zod schema at the top of the file
5. If it's public and mutates state → document why it's CSRF-safe in `src/lib/security.ts`

**CSP update procedure** (when adding a new third-party):
1. Add the domain to `next.config.ts` `securityHeaders` in the relevant directive
2. Deploy in report-only mode first; check Sentry for new violations
3. Once clean, enforce by changing `Content-Security-Policy-Report-Only` → `Content-Security-Policy`

**npm audit cadence**: Run `npm run audit:dependencies` after dependency changes. Fix moderate/high vulnerabilities unless they are in transitive deps with no compatible fix; exceptions must be exact, development-only, documented, and fail closed for every other advisory. Prefer targeted version bumps or npm `overrides` for safe transitive patches. Do NOT run `npm audit fix --force`.

## Production Deployment

- **Live at**: [thegrainline.com](https://thegrainline.com) — deployed to Vercel, DNS via Cloudflare
- **Next.js** 16.4.6
- **Clerk** v7.4.0 in lockfile
- **Stripe SDK** 19.3 (`src/lib/stripe.ts` explicitly pins API version `2025-10-29.clover`)
- **Prisma** 7.9.0 (direct `prisma`, `@prisma/client`, and `@prisma/adapter-pg` packages aligned)
- **React** 19.2.5, **@sentry/nextjs** 10.76.2, **maplibre-gl** 6.4.1, **resend** 6.12
- **All ESLint/build errors fixed** — zero `any` types, all `<a>` → `<Link>`, unescaped entities fixed, unused imports removed
- Live Stripe and Clerk webhook status belongs in `docs/launch-checklist.md`.
- **Stripe webhook** fully working in test mode — root cause of prior failure was webhook registered in live mode while app uses test keys (`sk_test_`); fixed by importing the webhook destination into test mode via Stripe Workbench. All notifications confirmed working: NEW_ORDER, NEW_FAVORITE, NEW_MESSAGE, NEW_REVIEW, LOW_STOCK, ORDER_DELIVERED. Webhook handler updated to handle Workbench Snapshot thin-event format (detects thin payload by key count ≤ 3, retrieves full event via `stripe.events.retrieve`).
- **Email system** fully live — Resend domain verified for thegrainline.com (auto-configure), `RESEND_API_KEY` + `EMAIL_FROM` added to Vercel, DMARC record added to Cloudflare DNS. Buyer and seller order confirmation emails confirmed working. Spam deliverability being addressed via DMARC + domain reputation warmup.

## Auth & Middleware

Clerk v7 handles auth. Public routes (no login required): `/`, `/browse`, `/listing/*`, `/seller/*`, `/sellers/*`, `/map/*`, `/blog/*`, `/sign-in`, `/sign-up`, `/api/me`, `/api/reviews`, `/api/blog/*`, `/api/search/*`, `/api/stripe/webhook` (called by Stripe servers — no Clerk session), `/api/clerk/webhook` (called by Clerk servers — no Clerk session). R2 upload routes are authenticated in-route. `/cart` is also public (it renders the anonymous cart). Protected routes (auth required): `/account`, `/account/orders`, `/dashboard/*`, `/checkout/*`, `/messages/*`, `/orders/*`. Everything else requires authentication.

**Clerk v7 component API** — `SignedIn`/`SignedOut` no longer exist; use `<Show when="signed-in">` / `<Show when="signed-out">` from `@clerk/nextjs`. The `fallback` prop on `Show` replaces paired `SignedOut` blocks. `afterSignOutUrl` is set on `<ClerkProvider>`, not `<UserButton>`. Any component using `useSearchParams()` must be inside a `<Suspense>` boundary.

Helper utilities:
- `src/lib/ensureUser.ts` — resolves Clerk session to a DB User
- `src/lib/ensureSeller.ts` — resolves Clerk session to a DB SellerProfile

## Payments

Stripe Connect is used so sellers receive payouts directly. Stripe webhook handler is at `src/app/api/stripe/webhook/route.ts`. The `stripe` client lives in `src/lib/stripe.ts`.

**Platform fee: 5%** of item subtotal (excluding shipping, gift wrapping, and taxes). Current embedded checkout routes retain the fee by setting an explicit `transfer_data.amount` equal to `itemsSubtotal + shipping + giftWrap - platformFee`; tax remains on the platform because it is excluded from the seller transfer. `application_fee_amount` is intentionally not used with this manual-transfer model; adding it on top of `transfer_data.amount` would change Connect accounting and must be treated as a separate payment-design migration. Public Terms, seller-handbook, and why-sell copy must not say Stripe processing fees are deducted from maker payouts or that gift wrapping is included in the platform-fee base under this model; the current public copy says Grainline absorbs Stripe processing and waives the corresponding platform-fee portion on refunded amounts.

**CHECKOUT REBUILD — Phase 1 complete**: User model now has `shippingName`, `shippingLine1`, `shippingLine2`, `shippingCity`, `shippingState`, `shippingPostalCode`, `shippingPhone` fields (migration: `add_user_shipping_address`). `GET /api/account/shipping-address` returns saved address. `PUT /api/account/shipping-address` saves address (Zod validated: 2-letter state, 5-digit zip, sanitized text). Both routes auth-required, rate-limited via `shippingAddressRatelimit` (30/10min per userId).

**CHECKOUT REBUILD — Phase 2 complete**: `ShippingAddressForm` component at `src/components/ShippingAddressForm.tsx`. Loads saved address from `GET /api/account/shipping-address` on mount (signed-in users). 50-state `<select>` dropdown. Client-side field validation with inline error messages. "Save this address" checkbox (default on, signed-in only) — calls `PUT /api/account/shipping-address` best-effort on submit. Loading skeleton while fetching. Calls `onConfirm(address)` on valid submit.

**CHECKOUT REBUILD — Phase 3 complete**: `ShippingRateSelector` component at `src/components/ShippingRateSelector.tsx`. Fetches rates from `POST /api/shipping/quote` on mount for a given `sellerId` + `ShippingAddress`. Auto-selects cheapest rate. Renders selectable rate rows (radio button style, amber highlight on selected). Falls back to a rate with `objectId="fallback"` on error — non-blocking, parent handles gracefully. `src/types/checkout.ts` holds the `isFallbackRate()` helper.

**CHECKOUT REBUILD — Phase 4 complete**: Cart page restructured into 3 steps: review → address (`ShippingAddressForm`) → payment (existing per-seller checkout buttons, pre-filled with confirmed address). Step indicator breadcrumb on all steps. URL state via `router.replace(?step=)` — browser back button exits cart (intentional; use in-page Back/Change buttons). Mount-time URL restoration with empty dep array (mount only, eslint-disable). Safety guard redirects to address if payment reached without address. `destBySeller` pre-filled in `onConfirm` callback — all 5 fields (`useCalculated: true`, `postal`, `state`, `city`, `country`) for all cart sellerIds. `renderSellerSections(showCheckoutButtons)` helper extracts shared seller section JSX — Step 1 shows items without checkout buttons, Step 3 shows items with checkout buttons + address summary header. Gift notes render inside per-seller sections on both steps. Existing checkout flow preserved end-to-end. Phase 5 next: update checkout-seller + single routes to accept selectedRate + return clientSecret; add ShippingRateSelector to Step 3; replace per-seller buttons with embedded checkout; set explicit transfer_data.amount + on_behalf_of.

**`on_behalf_of` REMOVED** (2026-04-15): was causing tax to flow to seller instead of platform. Removed from all 4 routes. Platform absorbs Stripe processing fees (~2.9% + 30¢) — covered by the 5% platform fee.

**Product tax code**: `txcd_99999999` (General - Tangible Personal Property) set on all product line items + gift wrapping. Was defaulting to `txcd_10000000` (Electronically Supplied Services — wrong for physical handmade goods).

**CHECKOUT REBUILD — Phase 5 complete** (2026-04-16):
- `checkout-seller` route rewritten: new payload schema (`shippingAddress` + `selectedRate` objects), `ui_mode: "embedded"`, returns `clientSecret`, explicit `transfer_data.amount` excludes tax (items + shipping + giftwrap - 5% fee), `on_behalf_of` intentionally deferred (fee allocation decision pending Terms update), `automatic_tax` with `liability: { type: "self" }`
- Shipping rate HMACs are bound to the authenticated buyer ID, checkout context, postal code, amount, carrier/service labels, and expiry. Cart quote requests reject mismatched `cartId` + `sellerId` combinations.
- `shipping_address_collection` removed from checkout-seller — address collected in cart UI
- Webhook: `reverseTaxIfNeeded` removed (no longer needed — explicit `transfer_data.amount` retains tax on platform automatically). Address now read from session metadata with fallback to Stripe fields for legacy sessions. Per-seller cart cleanup runs inside the locked order-creation transaction so order creation and seller-scoped cart cleanup commit atomically.
- CSP updated: `checkout.stripe.com` added to `frame-src` and `connect-src` (required for embedded checkout iframe)
- Quote route: falls back to cart lookup by `userId` when `cartId` absent; now returns Shippo `objectId` per rate
- `ShippingRateSelector`: real `objectId` preferred, `AbortController` on fetch, `useCallback` removed
- `EmbeddedCheckoutPanel` component created (`src/components/EmbeddedCheckoutPanel.tsx`)
- Cart page: 4-step flow (review/address/shipping/payment), `destBySeller` removed, `selectedRates` + `clientSecrets` state added, `sessionStorage` backup for payment step, multi-seller sequential payment via embedded checkout
- `/api/cart/checkout/single` NOT updated (Phase 6 — `BuyNowButton.tsx` still calls it with old payload)
- New Order fields: `quotedToName String?`, `quotedToPhone String?` (migration: `add_order_quoted_to_name_phone`)
- Historical fields retained: `taxReversalId`, `taxReversalAmountCents` (no longer written)
- ENV required: `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`
- Post-deploy fixes: `checkoutRatelimit` rate limiter restored; Sentry capture in catch block; `setSelectedRates({})` on "Change" button in Step 3; `redirect_on_completion: "if_required"` so `onComplete` fires for card payments; `onComplete` extracts session ID from last client secret (`split("_secret_")[0]`) and redirects to `/checkout/success?session_id=...`
- **Checkout success is read-only** — `/checkout/success` verifies the Stripe session is paid and that `metadata.buyerId` matches the signed-in local user, then only reads `Order` rows scoped by `buyerId`. The Stripe webhook is the sole order writer for cart and buy-now checkouts. Do **not** reintroduce success-page fallback `order.create` or transaction-based order creation; there is no current legacy hosted checkout route, and success-page writes can trust mutable post-payment cart/listing state or race the webhook. Final behavior: (1) order found on first query → full receipt; (2) order found on second query after webhook catches up → full receipt; (3) still not found → "Payment successful" processing message with "View my orders" + "Keep shopping" buttons.
- **Fixed shipping receipt display** — success page and Stripe webhook both now use `s.shipping_cost?.amount_subtotal` (pre-tax) instead of `amount_total` when writing `Order.shippingAmountCents`. `amount_total` includes tax on shipping which is already counted in the tax line, causing the receipt to double-count shipping tax.
- **Fixed order timestamp display** — new `src/components/LocalDate.tsx` (`"use client"`) renders `new Date(date).toLocaleString()` on the client so buyer's browser timezone is used. Server components (like `/dashboard/orders` and `/dashboard/orders/[id]`) otherwise run `toLocaleString()` in the server's timezone (UTC on Vercel), displaying stale/wrong times. Applied to order createdAt, pickupReadyAt, and case message timestamps. Updated 2026-10-27: it renders a `<time dateTime>` element in a readable format without seconds ("Oct 12, 2026, 5:45 PM"; `dateOnly` gives "October 12, 2026"). Server HTML and the hydration pass use `America/Chicago`, then the client re-renders in the viewer's own zone (via `useSyncExternalStore`), so first paint is never a raw ISO string. Invalid dates render nothing.
- Phase 6 next: Buy Now modal + checkout/single update

**CHECKOUT REBUILD — Phase 6 complete** (2026-04-16):
- `BuyNowCheckoutModal` (`src/components/BuyNowCheckoutModal.tsx`): new 3-step modal (Address → Shipping → Payment) reusing `ShippingAddressForm`, `ShippingRateSelector`, `EmbeddedCheckoutPanel`, `GiftNoteSection`. Sign-in gate on button click (redirects to `/sign-in?redirect_url=`). Payment state resets on close (address + rate preserved for quick re-open; `clientSecret` nulled because Stripe session expires). Escape key + backdrop click close handlers. Order summary shows items + shipping; tax shown as "Calculated at payment".
- `BuyNowButton` (`src/components/BuyNowButton.tsx`): thin wrapper — click opens modal via `useState`; uses `useUser()` from Clerk for sign-in check. Old inline ZIP/state form removed entirely. New required props: `listingTitle`, `listingImageUrl`, `sellerName`, `sellerId`, `priceCents`; optional `quantity`, `offersGiftWrapping`, `giftWrappingPriceCents`.
- `/api/cart/checkout/single` rewritten: new Zod payload (`shippingAddress` + `selectedRate` nested objects matching cart route), `ui_mode: "embedded"`, `redirect_on_completion: "if_required"`, explicit `transfer_data.amount = itemsSubtotal + shipping + giftWrap - 5% platformFee` (excludes tax; platform retains tax and absorbs Stripe processing fees), returns `{ clientSecret }`. `taxRetainedAtCreation: "true"` metadata flag set. Sentry import added. Preserves rate limiter, `chargesEnabled` pre-flight guard, `statement_descriptor_suffix` derivation. Removed `shipping_address_collection`, `billing_address_collection`, `application_fee_amount`, `success_url`/`cancel_url`, old Shippo re-quote logic, old `to*` Zod fields. Fallback rate: if buyer picks `isFallbackRate(selectedRate)` (objectId `"fallback"`), reads `SiteConfig.fallbackShippingCents` (default $15) for the transfer calculation.
- `ShippingRateSelector`: added `quoteBodyExtra?: Record<string, string>` prop for single-item mode (Buy Now passes `{ mode: "single", listingId }`). `quoteBodyStr = JSON.stringify(…)` stable dep for `useEffect`. Cart call site unchanged (omits prop → default cart behavior preserved).
- Legacy routes deleted: `src/app/api/checkout/route.ts` (entire directory removed) and `src/app/api/cart/checkout/route.ts`. Zero UI callers confirmed before deletion. Preserved: `/api/cart/checkout/single` (Buy Now) and `/api/cart/checkout-seller` (cart).
- Webhook: no change needed — both paths (cart + listingId) already write `quotedToName` and `quotedToPhone` from Phase 5.
- Quote route: no change needed — single-mode branch already returns `objectId` per rate (Phase 5 unified mapping).
- Listing page (`src/app/listing/[id]/page.tsx`): only call site updated with new props; no Prisma query change (seller fields already fully included via `seller: { include: { user: true } }`).
- Phase 7 deferred: `on_behalf_of` (Terms update needed) and billing address prefill (Stripe Customer objects). Apple Pay domain registration is complete for `thegrainline.com` in Stripe Payment method domains.

**Security fixes post-Phase 6** (2026-04-16):
- `checkout/single` reads gift wrap price from `listing.seller.giftWrappingPriceCents` (server-side), no longer accepts client input for this field. `giftWrappingPriceCents` removed from `CheckoutSingleSchema` and from `BuyNowCheckoutModal` fetch body. Prevents buyer from paying $0 gift wrap while seller's real price is charged downstream.
- Listing status/privacy guards added to `checkout/single`: rejects with 400 if `listing.status !== "ACTIVE"` (blocks DRAFT, SOLD, SOLD_OUT, HIDDEN, PENDING_REVIEW, REJECTED); rejects with 400 if `listing.isPrivate && listing.reservedForUserId !== me.id` (blocks direct-POST purchase of custom/reserved listings). Note: `Listing.soldAt` and `isPublished` fields do not exist in the schema — `status === "SOLD"` is covered by the ACTIVE-only check.
- `BuyNowButton`: `isLoaded` gate (`useUser()` → `{ isSignedIn, isLoaded }`) with `disabled={!isLoaded}` on the button element. Prevents Clerk hydration race where `isSignedIn` is briefly `undefined` and signed-in users get redirected to `/sign-in` if they click immediately on page load.

**Phase 6.5 — HMAC-signed shipping rate tokens + security parity** (2026-04-16):
- `src/lib/shipping-token.ts`: `signRate()` + `verifyRate()` use HMAC-SHA256 and fixed-length `timingSafeEqual` comparisons. The current `shipping-rate-v2` canonical JSON array binds the buyer, seller/listing context, exact rate/price/package subject, and normalized city/state/postal/country destination. Verification retains the predecessor postal-only v1 shape only for unexpired compatibility tokens. New tokens are always signed by `SHIPPING_RATE_SECRET`; a distinct optional `SHIPPING_RATE_SECRET_PREVIOUS` is verification-only during a reviewed rotation and must be removed after the 30-minute TTL plus 5-minute skew drain. Missing current secret fails loud.
- `/api/shipping/quote`: supports US destinations only, validates a real US state and ZIP, and signs each rate with `contextId` (sellerId for cart, listingId for buy-now) plus the normalized city/state/postal/country. Rate response adds `token` + `expiresAt` fields. `ShippingRateSelector` refreshes visible rates one minute before expiry so a buyer who spends a long time reviewing checkout is not left with an already-expired selection.
- `src/types/checkout.ts`: `SelectedShippingRate` gains `token: string` + `expiresAt: number`. The `objectId="fallback"` rate is recognized by `isFallbackRate()` before `verifyRate()` is called.
- Both checkout routes (`/api/cart/checkout-seller` and `/api/cart/checkout/single`): `verifyRate()` called after Zod parsing and before Stripe session creation. Fallback rates bypass verification via `isFallbackRate()` and use `SiteConfig.fallbackShippingCents` instead of the client-provided amount. `contextId` is `body.sellerId` in checkout-seller and `body.listingId` in checkout/single (concrete `const`, NOT `??` fallback — TypeScript catches misuse).
- **Security parity for `checkout-seller`**: the same gift-wrap, status, and isPrivate fixes that were applied to checkout/single are now applied here. Server-side gift wrap price from `sellerItems[0].listing.seller.giftWrappingPriceCents` (client input removed from Zod). `offersGiftWrapping` guard (400 reject). `status !== "ACTIVE"` guard per cart item (blocks DRAFT, SOLD, SOLD_OUT, HIDDEN, PENDING_REVIEW, REJECTED). `isPrivate && reservedForUserId !== me.id` guard per cart item.
- **`checkout/single`**: `offersGiftWrapping` guard added (400 reject). `offersGiftWrapping` added to seller select.
- `ShippingRateSelector`: `QuoteRate` type gains optional `token`/`expiresAt`. `toSelectedRate` uses `r.token ?? ""` (NOT `?? "fallback"`) — unsigned rates fail HMAC verification loudly with 400, rather than silently downgrading to `SiteConfig.fallbackShippingCents` via `isFallbackRate()` match. Failure is a surfaced bug, not a silent price change.
- **ENV**: `SHIPPING_RATE_SECRET` is the server-only current signer. `SHIPPING_RATE_SECRET_PREVIOUS` is optional, verification-only, and temporary; never issue new quotes with it. Rotate through a dual-verify deployment, wait at least 35 minutes, remove previous, redeploy, and prove the old key rejects. `.env.example` contains placeholders only.
- Status codes: 422 "Unprocessable Entity" for expired tokens (semantically correct), 400 for tampered/invalid tokens.

**Statement descriptor suffix**: all 4 routes add `statement_descriptor_suffix` from seller displayName (uppercase, alphanumeric, max 22 chars). Conditional spread — skipped if empty to prevent checkout breakage. Shows seller name on buyer's card statement to reduce chargebacks.

**Pre-flight chargesEnabled guard** (added 2026-04-15): both checkout routes verify `seller.chargesEnabled && seller.stripeAccountId` BEFORE calling `stripe.checkout.sessions.create()`. Returns 400 "seller not accepting orders" if incomplete.

Both checkout routes:
- `src/app/api/cart/checkout-seller/route.ts` — per-seller cart split
- `src/app/api/cart/checkout/single/route.ts` — single item from cart (buy-now)

Terms page (`/terms`) reflects 5% in sections 4.5 and 6.2.

**Automatic tax**: `automatic_tax: { enabled: true }` on embedded checkout routes. Tax stays with platform because the explicit `transfer_data.amount` excludes tax; webhook metadata includes `taxRetainedAtCreation: "true"` for these sessions.

**chargesEnabled enforcement** (audited 2026-04-15): all paths that can make a listing public check `seller.chargesEnabled`:
- `publishListingAction` (shop) — returns error
- `createListing` (new listing) — redirects to error
- Edit re-review (`dashboard/listings/[id]/edit`) — reverts listing to DRAFT if seller lost chargesEnabled
- Both checkout routes — pre-flight guard returns 400

### Seller Location & Map Opt-In (complete — 2026-04-03)
- **`SellerLocationSection.tsx`** — `"use client"` component; fully controlled checkbox state; wraps `LocationPicker` + `publicMapOptIn` checkbox
- **Privacy**: sellers with radius > 0 show approximate circle on seller/listing pages; cannot appear on makers map — checkbox force-unchecked and disabled with amber warning when `miles > 0`
- **Server action** enforces `radiusMeters = 0` when `publicMapOptIn = true` (unchanged at lines 53–58 of `dashboard/seller/page.tsx`)
- **Public projection**: map opt-in controls directory membership, not precision. Every public map, seller/listing map card, browse-distance calculation, and seller JSON-LD `geo` uses an approximate grid point. Raw coordinates remain owner/purpose-bound.
- `dashboard/seller/page.tsx`: `LocationPicker` + inline checkbox replaced with `<SellerLocationSection>`

### Stripe Connect Dashboard Access (complete — 2026-04-01)
- **`POST /api/stripe/connect/login-link`** — seller auth required; calls `stripe.accounts.createLoginLink(stripeAccountId)`; returns `{ url }` for one-time Express-dashboard link; opens in new tab. Accounts v2 creation keeps `dashboard: "express"` so this seller dashboard flow remains unchanged.
- **`StripeLoginButton`** (`src/app/dashboard/seller/StripeLoginButton.tsx`) — `"use client"`; renders "Go to Stripe Dashboard →" button when `hasStripeAccount=true`; handles loading/error states
- **`StripeConnectButton`** (`src/app/dashboard/seller/StripeConnectButton.tsx`) — `"use client"`; calls `POST /api/stripe/connect/create` with `returnUrl: "/dashboard/seller"`; the route creates Accounts v2 accounts for new sellers and resumes Account Links for existing `stripeAccountId`s.
- **"Payouts & Banking" section** on `/dashboard/seller`: three-state logic using both `chargesEnabled` and `stripeAccountId`: (1) both present → "✓ Stripe Connected" + `StripeLoginButton` + draft prompt; (2) `stripeAccountId` present but `chargesEnabled` false → "⚠ Stripe setup incomplete" + `StripeConnectButton` to resume; (3) neither → "Connect Stripe" + `StripeConnectButton` to start. `chargesEnabled` is the source of truth for full connection — `stripeAccountId` alone is insufficient (`stripeAccountId` is set when onboarding starts; `chargesEnabled` only becomes true when Stripe webhook confirms the account through legacy `account.updated` or Accounts v2 `v2.core.account[...]` thin events)
- **Draft prompt** shown in fully-connected state when `draftCount > 0` — amber card with count and link to `/dashboard/inventory`
- **`/dashboard/seller` page title** changed from "Seller Profile" → "Shop Settings"

### Listing Visibility Rules (complete — 2026-04-02)
- **Listing detail page** (`/listing/[id]`) — returns 404 for non-connected sellers (`!listing.seller.chargesEnabled`) unless the viewer is the seller themselves (checked via `listing.seller.user?.clerkId === userId`)
- **Preview bypass** (`?preview=1`) — if `preview=1` AND the authenticated user is the listing's own seller (`listing.seller.user?.clerkId === userId`), all visibility/chargesEnabled/block checks are skipped and the listing renders normally regardless of status. An amber banner reads "Preview mode — this is how your listing appears to buyers. It is not yet published." Dashboard shows "Preview →" link for DRAFT/HIDDEN/PENDING_REVIEW listings opening in a new tab.
- **`generateMetadata`** returns `robots: { index: false, follow: false }` for non-connected seller listings — prevents Google from indexing them
- **All public surfaces filter `chargesEnabled: true`**: browse, homepage, similar items, search suggestions (Prisma + raw SQL), sitemap — listings from non-connected sellers are completely private to the seller only

Cart checkout supports multi-seller orders (splits into separate Stripe sessions per seller) and single-item buy-now. Multi-seller receipt copy is driven by checkout session metadata (`cartSellerCount` / `multiSellerCheckout`) and should not be shown on one-seller cart or buy-now confirmations.

## Shipping

Shippo integration (`src/lib/shippo.ts`) provides live rate quotes and label generation. Sellers can configure flat-rate or calculated shipping. Package dimensions are stored per listing and per seller profile (defaults). Parcels are assembled in `src/app/api/shipping/quote/route.ts` and `src/app/api/orders/[id]/label/route.ts`.

`shippoRatesMultiPiece` returns `{ shipmentId, rates[] }`. Each rate includes `objectId` (the Shippo rate object ID). Buyer-facing quote responses prefix Shippo rate IDs with `quote-only:` before HMAC signing and checkout metadata storage, because those rates were produced from a minimized destination payload. The Stripe webhook preserves that `shippoRateObjectId` on the `Order`, and `POST /api/orders/[id]/label` must reject the prefix as non-purchasable so seller label purchase re-quotes with the full saved order recipient address.

Cart and Buy Now use the same `/api/shipping/quote` policy. A carrier outage or empty rate list can use configured maker pricing, pickup or a bounded platform fallback. If carrier preferences excluded the only usable same-currency offers, return permitted pickup or a carrier-preference message. Never sign a fallback just because a selected carrier also returned a row with an unusable price.

## Maps (Maplibre GL)

All maps use Maplibre GL JS v5 with OpenFreeMap tiles (free, no API key, OpenStreetMap data). Migration from Leaflet complete 2026-04-03.

### Components
- `MaplibreMap.tsx` — single pin display map
- `SellersMap.tsx` — multiple seller pins with popups
- `AllSellersMap.tsx` — full map with built-in GeoJSON clustering (no plugin needed)
- `MakersMapSection.tsx` — wrapper with geolocation button; wraps `AllSellersMap`
- `MapCard.tsx` — single pin or radius circle; privacy jitter via seeded PRNG preserved verbatim; accepts `className` prop
- `LocationPicker.tsx` — interactive draggable marker + locality search (city and state, or ZIP only; see **Address and seller-location search behavior**)

### Tile Provider
OpenFreeMap: `https://tiles.openfreemap.org/styles/liberty`
Free, no API key, no usage limits, OSM data

### Attribution
Maplibre automatically shows © OpenStreetMap contributors bottom-right. Legally required, cannot be removed.

### Key implementation notes
- `getClusterExpansionZoom`: Promise-based (v5 API) — use async/await NOT callback style
- `clusterId` cast: `features[0].properties?.cluster_id as number`
- `LocationPicker`: `map.panTo()` in both click and dragend handlers so viewport follows marker
- `LocationPicker` `drawCircle`: takes map as explicit parameter to avoid TypeScript closure narrowing
- `LocationPicker` radius circle: `map.once("idle", () => drawCircle(map))` fallback if style not yet loaded
- `LocationPicker`: accepts `onMilesChange?: (miles: number) => void` — fires on range slider change
- Embedded `MapCard` and homepage `AllSellersMap embedded`: `cooperativeGestures` only on a coarse primary pointer (Drew's R19). Desktop wheel/trackpad zooms at once with no click or Command/Ctrl; phones keep one-finger page scroll. Do not make embedded maps cooperative on desktop.
- `LocationPicker`: `cooperativeGestures` is on only for touch-primary devices (`(hover: none), (pointer: coarse)`), so a one-finger swipe scrolls the page instead of panning the map; the pin sets `touchAction: none` so dragging it still works. Tap-to-place is unchanged.
- `AllSellersMap`: handlers that touch the `sellers` source check `map.getSource("sellers")` first (`sellersSourceReady()`), because `isSourceLoaded()` on a missing source fires an error event before `load` adds it.
- City/state display goes through `formatCityState()` / `displayUsState()` in `src/lib/locationDisplay.ts`: 2-letter codes are uppercased and full state names map to codes, so "Austin, Tx" and "DeWitt County, Texas" render as "Austin, TX" and "DeWitt County, TX". Display only; stored values, slugs and canonical URLs are unchanged.
- `LocationPicker`: marker hidden (`display: none`) when `meters > 0` — circle replaces pin for privacy
- `MapCard`: `scrollZoom.disable()` + `NavigationControl` — pannable/zoomable, no scroll hijack
- `MapCard`: `className` prop with default `"h-48 w-full rounded-xl border overflow-hidden"`
- `MapCard` jitter: `xmur3`/`mulberry32`/`seededRand`/`jitterAround` copied verbatim from Leaflet version
- `AllSellersMap`: unclustered sellers rendered as `Marker` pins; rebuilt on `sourcedata` + `moveend` (NOT render loop); deduplication via `Set<string>` to handle tile boundary duplicates; cleanup removes all markers before `map.remove()`
- **Map accessibility behavior**: every interactive MapLibre container uses `role="application"` plus a specific `aria-label`. Multi-maker maps expose an `sr-only` text list of maker names/locations via `aria-describedby`; pickup maps describe drag/click behavior through visible helper text. Do not remove these labels when refactoring map wrappers.
- `maplibreSupported()` should probe with `failIfMajorPerformanceCaveat: false` so slower WebGL devices can still render maps; explicit unsupported results or thrown probes still use the fallback UI.
- `MakersMapSection`: `AllSellersMap` container wrapped in `rounded-2xl overflow-hidden`
- Maplibre popup global CSS in `globals.css`: `border-radius: 10px`, `padding: 12px 14px`, `box-shadow`, `font-family: inherit`
- Makers map queries (`/page.tsx` homepage + `/map/page.tsx`) require `chargesEnabled: true` — sellers without Stripe connected do not appear on the map even if they opted in

### Migration from Leaflet
Removed: `leaflet`, `react-leaflet`, `@types/leaflet`
Added: `maplibre-gl`
Clustering: native GeoJSON source `cluster: true` — no `leaflet.markercluster` plugin needed
Radius circles: GeoJSON Polygon 64-point approximation
CSP: removed `unpkg.com` from both `script-src-elem` and `connect-src`; added `https://tiles.openfreemap.org` to `connect-src`

## File Uploads (Cloudflare R2)

Files upload to Cloudflare R2. Images use the processed upload route so metadata can be stripped and images can be normalized; videos/PDFs use presigned browser-to-R2 PUTs. UploadThing (`uploadthing`, `@uploadthing/react`) removed as of 2026-04-02.

### Architecture
- `POST /api/upload/image` — auth required; Zod-validates type/size/count; strips image metadata via Sharp; writes processed images to R2; returns public URL
- `POST /api/upload/presign` — auth required; Zod-validates type/size/count for video/PDF uploads; returns presigned PUT URL + public URL; generates key: `{endpoint}/{userId}/{timestamp}-{random}.{ext}`
- Browser PUTs video/PDF files directly to R2 using the presigned URL
- `src/lib/r2.ts` — R2 S3-compatible client (`@aws-sdk/client-s3`)
- `src/lib/uploadRules.ts` — canonical upload endpoint labels, max sizes, max counts, allowed types, and user-facing validation messages shared by client and server routes
- `src/hooks/useR2Upload.ts` — upload hook; prevalidates type/size/count before fetch, uploads files sequentially, uses XMLHttpRequest for upload progress, downsizes oversized processed images before the app-route POST, and returns `UploadedFile[]` with `url` and `ufsUrl` alias fields for component compatibility.
- `src/components/R2UploadButton.tsx` — direct upload button used by current upload UI components; handles `content.button` as ReactNode or render function `({ ready }) => ReactNode`; accepts `onUploadProgress`, `appearance.allowedContent` for compatibility; renders inline upload errors and progress/spinner state.
- `src/components/ImageCropModal.tsx` — reusable pre-upload cropper for prominent image surfaces; exports cropped JPEG output through canvas before the existing R2 upload pipeline and resets processing/zoom/offset/naturalSize/error whenever the file changes so multi-file crop batches cannot inherit stale state.
- `src/components/ImageRecropButton.tsx` — reusable existing-image adjustment control; fetches the current R2 image via CORS GET, opens `ImageCropModal`, uploads the recropped JPEG through the existing R2 pipeline, and hands the replacement URL back to the caller.
- The old `src/utils/uploadthing.ts` compatibility shim was removed in the 2026-04-24 continuation cleanup; components now import `R2UploadButton` directly.
- Upload verification must fail closed on file signatures. `uploadFileSignatureMatches()` checks JPEG/PNG/WebP/PDF/MP4/QuickTime magic bytes and explicitly rejects SVG plus unknown content types. Processed image uploads run this check before Sharp, then Sharp processes with a bounded input-pixel limit; direct uploads run the same signature check during verification. Persistence write paths must not trust first-party URL shape alone for newly submitted media: use `verifyFirstPartyUploadForPersistence()`, `verifyFirstPartyMediaUrlForPersistence()`, or `filterVerifiedFirstPartyMediaUrlsForUser()` before writing new message attachments, listing photos, review photos, commission references, profile media, blog covers, or broadcast images. Existing DB-owned media may be preserved during edits by exact field/row match, but new first-party-looking URLs still need R2 HEAD/range/signature verification before persistence. Presigned uploads (`listingVideo`, `messageFile`, `messageAny` PDFs) create `DirectUpload` lifecycle rows at presign and move to `VERIFIED` during `/api/upload/verify`; processed image uploads create `VERIFIED` lifecycle rows only after public availability succeeds. Tracked uploads move to `CLAIMED` in the transaction that persists the durable URL. Unclaimed `PRESIGNED`/`VERIFIED` rows are deleted after their cleanup window by the separately credentialed `scripts/direct-upload-cleanup-worker.mjs`, never by the ordinary Vercel runtime. The protected GitHub workflow stays manual-only during the compatible retirement/activation handoff and receives its hourly schedule only after FORCE RLS plus cleanup-role postflight. Do not persist a tracked upload URL unless the persistence verifier sees a `VERIFIED` or already-`CLAIMED` lifecycle row matching owner, size, and content type, and the durable save calls the matching `sync<Source>DirectUploadReferences()` helper in `src/lib/directUploadLifecycle.ts` in the same transaction. A new stored media field needs a reviewed extension of that sync first; an unreferenced object stays `VERIFIED` and is deleted by the cleanup worker. Do not allow `PRESIGNED` rows to be claimed directly. Do not reintroduce a default-true path or raise/lower the image multipart cap without checking `bannerImage`'s 15MB max plus multipart overhead.
- A `CLAIMED` `DirectUpload` keeps its first-claim `claimedByType` and `claimedById`, which the database only sets through `COALESCE`. A private upload is an exclusive reference and never binds to another row; a public upload may have several `DirectUploadReference` rows. Private Case evidence uses `storageClass=PRIVATE`, persists no `publicUrl`, and returns only bounded attachment metadata from Case-message write responses. Account anonymization must retain claimed private-evidence lifecycle rows with the retained dispute record; only public-upload lifecycle rows are removed there. A future Case retention purge must enqueue private-object deletion before removing the attachment/lifecycle rows.

### Endpoints
| Endpoint | Max size | Max count |
|---|---|---|
| `listingImage` | 12MB | 10 |
| `messageImage` | 8MB | 6 |
| `messageFile` (PDF) | 8MB | 4 |
| `messageAny` (images/PDF only) | 8MB | 6 |
| `caseEvidenceImage` (private JPEG/PNG/WebP only) | 8MB | 4 |
| `reviewPhoto` | 8MB | 6 |
| `listingVideo` | 128MB | 1 |
| `bannerImage` | 15MB | 1 |
| `galleryImage` | 8MB | 10 |

### R2 CORS Policy
Must be set in Cloudflare R2 bucket settings → CORS Policy:
```json
[{ "AllowedOrigins": ["https://thegrainline.com", "http://localhost:3000"], "AllowedMethods": ["PUT", "GET"], "AllowedHeaders": ["Content-Type", "Content-Length"], "MaxAgeSeconds": 3600 }]
```

### Environment Variables
`CLOUDFLARE_R2_ACCOUNT_ID`, `CLOUDFLARE_R2_ACCESS_KEY_ID`, `CLOUDFLARE_R2_SECRET_ACCESS_KEY`, `CLOUDFLARE_R2_BUCKET_NAME`, `CLOUDFLARE_R2_PRIVATE_BUCKET_NAME`, `CLOUDFLARE_R2_PUBLIC_URL`

### Database migration (one-time, after deploy)
```
npx dotenv-cli -e .env.local -- npx ts-node --transpile-only scripts/migrate-uploadthing-to-r2.ts
```
Clears UploadThing URLs from: seller profile images, listing photos, review photos, blog post covers, commission reference images. Does NOT touch `User.imageUrl` (Clerk avatar URLs).

## npm audit status (2026-04-02)

All UploadThing-related vulnerabilities resolved — `uploadthing` and `@uploadthing/react` removed. `npm audit` reports 0 vulnerabilities.

2026-05-08 launch-readiness pass: transitive `hono` from Prisma dev tooling is locked to 4.12.18 in `package-lock.json`; `npm audit --audit-level=moderate` reports 0 vulnerabilities.

## Prisma 7 Migration (complete — 2026-03-31)

Upgraded from Prisma 6.16.2 → 7.6.0. Zero TypeScript errors; zero build errors.

### Breaking changes in Prisma 7

`url` and `directUrl` properties are no longer supported in the `datasource` block of `schema.prisma`. Database connection is now split:
- **Migrations/introspection**: defined in `prisma.config.ts` via `defineConfig({ datasource: { url } })`
- **Runtime client**: passed via a `@prisma/adapter-pg` driver adapter to `new PrismaClient({ adapter })`

### Files changed

**`prisma/schema.prisma`** — removed `url` and `directUrl` from datasource:
```prisma
datasource db {
  provider = "postgresql"
}
```

**`prisma.config.ts`** (new) — migration/introspection URL (uses `DIRECT_URL` for direct connection, falls back to `DATABASE_URL`):
```ts
import { defineConfig } from "prisma/config"
export default defineConfig({
  datasource: {
    url: process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? "",
  },
})
```

**`src/lib/db.ts`** — now creates a `PrismaPg` adapter with the pooled `DATABASE_URL` and passes it to `PrismaClient`:
```ts
import { PrismaPg } from "@prisma/adapter-pg"
import { requiredProductionEnv } from "@/lib/env"
const adapter = new PrismaPg({ connectionString: requiredProductionEnv("DATABASE_URL") })
export const prisma = new PrismaClient({ adapter, log: [...] })
```

**New package**: `@prisma/adapter-pg` + `pg` + `@types/pg` added to dependencies.

### No query API changes
`findUnique`, `findFirst`, `findMany` and all other query methods behave identically in Prisma 7. The 347 query call sites needed no changes.

## CI/CD

**CI pipeline**: GitHub Actions (`.github/workflows/ci.yml`) runs on every push to `main` and every PR:
1. `npm ci --ignore-scripts` (clean install)
2. `npm run audit:dependencies` (blocking)
3. `npx prisma generate` (required before tsc — Prisma 7 client generation), then the full-chain database proofs
4. `npx tsc --noEmit` (type check — blocks PR on failure)
5. `npm run lint` and `npm test`
6. `npm run build` (production build)

**Dependabot** (`.github/dependabot.yml`): weekly PRs every Monday for npm updates. Minor/patch updates are grouped into a single PR; major version bumps are grouped separately for manual review instead of being ignored. Limit: 10 open PRs.

**Deployment**: merging to `main` does not deploy (`git.deploymentEnabled: false`). Apply database changes first through the protected GitHub workflow for that release, from the exact clean `main` commit. Then deploy that same commit with `vercel deploy --prod --skip-domain`, inspect its aliases, smoke test, and run `vercel promote`. Vercel must never hold `DIRECT_URL`, `MIGRATION_DB_ROLE` or any owner URL; the build guard fails if it does.

## Commands

```bash
npm run dev        # Start dev server
npm run build      # Production build (runs prisma generate first)
npm run lint       # ESLint
npx prisma migrate dev   # Apply a new migration (uses prisma.config.ts for DB URL)
npx prisma studio        # Open Prisma Studio
```

## Homepage Visual Updates (2026-04-03)

### Amber warmth pass
Full amber color pass on `src/app/page.tsx`:
- Hero gradient: `from-amber-100 via-amber-50 to-stone-50` (richer amber start)
- Stats bar: `bg-amber-50` with `text-amber-300` separator dots
- Map section: `bg-amber-50/40`
- Category tiles: `bg-amber-50 border-amber-100 text-amber-700`
- Browse-all tile: `bg-amber-50/50 border-amber-200`
- Meet a Maker section: `bg-amber-50/60 border border-amber-100`
- Main content area wrapped in `bg-gradient-to-b from-amber-50/20 via-white to-white`

Also applied amber gradient to browse (`src/app/browse/page.tsx`) and listing detail (`src/app/listing/[id]/page.tsx`) pages: `bg-gradient-to-b from-amber-100/60 via-amber-50/30 to-white min-h-screen` on both `<main>` elements.

### Homepage photo hero + pinned frosted header (current contract — supersedes 2026-07-12)

The July 12 multi-tile collage contract is retired. Its anti-glass rule, its
cream-page-surface header rule, and its permanent mobile homepage search-bar
rule are explicitly superseded by the shipped design below. The old tiled hero
component was removed; do not recreate it or add listing-photo queries to the
homepage hero.

Hero behavior:
- `src/app/page.tsx` owns the hero directly and renders exactly one optimized
  local photograph, `/hero-maple-cabinets.jpg`, with `next/image`. It is
  decorative (`alt=""`, `aria-hidden="true"`), fills the hero, is preloaded at
  quality 88, and uses the tuned responsive crop positions already in the page.
  Preserve the breakpoint-specific crop and the warm espresso horizontal and
  vertical overlays so the cabinetry remains legible without sacrificing text
  contrast. Do not replace the photo with remote listing media, a photo grid,
  animated rows, or a generated fallback without explicit direction.
- The responsive hero height stays bounded with the current `clamp(...)` values
  rather than forcing a full viewport. The headline is left-aligned as exactly
  three non-wrapping lines: "Buy handmade.", "Buy local.", and "Buy quality.".
  The subtitle is "More than what's made for everyone." and belongs directly
  beneath the headline. The only hero actions are the frosted pill CTAs
  "Browse" and "Find Shops Near You". There is no search bar, trending-tag row,
  centered content card, or listing-data dependency inside the hero.
- Header (superseded 2026-10-30 by the motion prototype header; see "Motion
  Pass 2"): one pinned header on every page. On the homepage it is `fixed`
  and clear over the photo (cream text, cream masked logo, frosted-glass
  search pill) only at the top, then settles into the same frosted paper as
  soon as scrolling begins. The navigation padding is invariant across that
  color/frost transition so the logo, search and actions never shift. It uses
  the same
  frosted cream paper every other page uses (`sticky`, `bg-[#F7F5F0]/85` +
  backdrop blur on a separate `data-header-frost` layer, never on the header
  itself, because a backdrop-filter there would trap the menu's fixed
  click-catcher). The logo is one `.logo-mark` mask tinted by a `bg-*`
  utility. Desktop order is search (grows to 640px), text nav with a sliding
  underline (`aria-current` on the active section), then tools at the right.
  Header icon buttons use `text-current` so they follow the header color.
  Header popovers (notifications, account, menu, search suggestions) are
  solid in every state; the translucent `overlay` variants are no longer
  used by the header. `SearchBar` takes `tone="glass" | "solid"`; the box
  turns solid white while focused and has no "/" hint. Mobile search opens
  on demand from the header search button.
- The semantic four-item stats `<dl>` sits exactly half inside and half below
  the hero via the zero-height anchor plus `-translate-y-1/2`. Its surface is a
  rounded translucent cream panel with backdrop blur, not an opaque white card.
  Keep all four stats in one row on mobile and do not add spacing between the
  hero edge and the overlapping panel.
- The homepage map section sits directly on the cream page background. The map
  itself can be framed, but do not wrap the entire map/text area in another
  darker background panel. Keep the map frame tall enough to feel substantial
  and center-balance the copy/buttons against the map on desktop.

## Bad Word Filter (complete — 2026-04-21)

`src/lib/profanity.ts` — simple word-list profanity filter using whole-word `\b` regex boundaries. Prevents false positives like "class" matching "ass" or "passionate" matching "ass".

- **`containsProfanity(text)`** — returns `{ flagged: boolean; matches: string[] }`
- **Log-only** — does not block submissions; logs `console.error("[PROFANITY] ...")` with matched words
- **Word list**: common profanity, slurs (racial, homophobic, ableist), sexual terms, harassment phrases ("kill yourself", "kys")
- **Applied to 4 routes** (after Zod parse, before DB create):
  1. `POST /api/reviews` — checks `comment` text
  2. `POST /api/blog/[slug]/comments` — checks `body` text
  3. `POST /api/commission` — checks `title + description`
  4. `POST /api/reviews/[id]/reply` — checks seller reply text

## Seller Preferred Carriers (complete — 2026-04-21)

Sellers can restrict shipping quotes to specific carriers.

### Schema
- **`SellerProfile.preferredCarriers String[] @default([])`** — list of preferred carrier names (e.g. `["UPS", "USPS"]`); empty = show all carriers
- Migration: `20260421232433_add_preferred_carriers`

### Seller settings UI (`/dashboard/seller`)
- "Preferred carriers" checkbox group (UPS, USPS, FedEx, DHL) added below the "Use calculated shipping" toggle in the Shipping & Tax section
- Helper text: "Only show rates from selected carriers. Leave all unchecked to show all available carriers."
- Server action reads `formData.getAll("preferredCarriers")` and saves to profile

### Quote route filtering (`POST /api/shipping/quote`)
- `preferredCarriers` added to seller select in both cart and single mode queries
- Carrier filter applied to raw Shippo rates BEFORE the `.map()` that signs them (before HMAC signing, so filtered rates never get signed unnecessarily)
- Matches the carrier name case-insensitively, either exactly or followed by a space (UPS Ground matches UPS, UPSERT does not)
- Local pickup option always passes through regardless of carrier preferences

## Reporting & Admin Email (2026-04-21)

### Report buttons on reviews and blog comments
- **Reviews** — `BlockReportButton` added to each review in `ReviewsSection.tsx` with `targetType: "REVIEW"`. Gated on `meId !== reviewer.id` (can't report your own review). Positioned after the date.
- **Blog comments** — `BlockReportButton` added to top-level comments in `blog/[slug]/page.tsx` and L2/L3 replies in `BlogReplyToggle.tsx` with `targetType: "BLOG_COMMENT"`. `BlogReplyToggle` accepts new `meId` prop.
- **Report labels** — `BlockReportButton` now shows "Report this review" and "Report this comment" for the new target types.
- **Admin reports** — batch-resolves `REVIEW` → `listingId` and `BLOG_COMMENT` → post `slug` for contextual links ("View listing" / "View post") in the admin reports queue.

### Reporting coverage (complete)
| Surface | targetType | Component |
|---|---|---|
| Seller profiles | `SELLER_PROFILE` | `BlockReportButton` on `/seller/[id]` |
| Listings | `LISTING` | `BlockReportButton` on `/listing/[id]` |
| Message threads | `MESSAGE_THREAD` | `BlockReportButton` in `/messages/[id]` |
| Reviews | `REVIEW` | `BlockReportButton` in `ReviewsSection` |
| Blog comments | `BLOG_COMMENT` | `BlockReportButton` in blog detail + `BlogReplyToggle` |

### Admin email to existing users
- **`AdminEmailForm`** — accepts `defaultOpen` and is normally rendered with a `userId`. If an email query is supplied on the admin users page, the page must resolve it to an existing `User` before showing the form.
- **Admin email API** — Zod schema accepts `userId` OR `email`, but raw `email` is only a lookup key for an existing Grainline user. Do not use this route as an arbitrary external email sender; external support replies should go through the support/legal mailbox.
- **Admin users page** — "Email" link per user row navigates to `?email=user@example.com`. Standalone admin email UI renders only when that email maps to a known local user.

## UX Fixes Batch — Order Management, Blog, Counts (2026-04-21)

### Order management
- **SellerNotesForm** (`src/components/SellerNotesForm.tsx`) — new client component replaces raw HTML form POST for order notes. Uses `fetch()` with "Saving..." / "Saved!" feedback. Keeps text in textarea after save (persistent notes).
- **Carrier dropdown** — replaced free-text carrier input with `<select>` (UPS, USPS, FedEx, DHL, Other). Eliminates case sensitivity issues and typos.
- **OrderTimeline refund step** — when `sellerRefundId` exists, a "Refund issued" step with a red dot and the refund amount is appended to the timeline. Applied to both buyer and seller order detail pages.
- **Review images in admin** — admin reviews page and account reviews page now query and display review photo thumbnails.

### Blog
- **Featured blog card image** — `h-56` → `aspect-[16/9]` for consistent proportions on mobile.
- **SaveBlogButton on homepage** — added to each blog card in "Stories from the Workshop" section. Saved state queried via `SavedBlogPost` for signed-in users.
- **SaveBlogButton on featured blog card** — added to the featured post card on `/blog`.

### Counts & naming
- **About page seller count** — added `vacationMode: false`, `user: { banned: false }`, `listings: { some: { status: "ACTIVE" } }` filters. Added member count (`prisma.user.count({ where: { banned: false } })`).
- **Homepage stats bar** — added member count between "active makers" and "orders fulfilled".
- **"From Your Makers" → "Makers You Follow"** — renamed for clarity.

### Already done (no changes needed)
- Blog card hover states — already covered by `.card-listing:hover` CSS rule
- Upload error handling — R2UploadButton already has `uploadError` state with user-facing messages
- Fulfillment button gating — already working via status-based JSX visibility + route redirect

## Styling Consistency Pass (2026-04-22)

### Card surface unification
All card surfaces across the site now use the design system's `card-section` class (warm shadow + subtle border) instead of raw `border border-neutral-200 rounded-lg/xl`:
- **Dashboard orders** — order cards + empty state
- **Dashboard sales** — order cards + empty state
- **Messages inbox** — conversation list + empty state
- **Dashboard nav buttons** — all 12 buttons (Your Shop + Your Account), now with `hover:shadow-md transition-shadow`
- **Commission room** — empty state
- **Account page** — section empty states
- **Blog page** — featured card + no-results state

### Visual consistency fixes
- **Former homepage animation seam (removed)** — this historical sub-pixel overlap fix belonged to the deleted multi-tile hero. The current single photograph has no scrolling seam or hero animation.
- **SearchBar button** — added `rounded-none` to the submit button. The outer `rounded-full overflow-hidden` container clips it; the global `button { border-radius }` rule was creating visible inner-left corners.
- **"Makers You Follow" cards** — `h-36` fixed height → current listing-photo aspect (`aspect-[4/5]` as of 2026-05-09), `rounded-2xl overflow-hidden`, hover lift effect. Matches ListingCard modern look.
- **Meet a Maker featured listings** — added `hover:shadow-lg hover:-translate-y-1 transition-all` hover lift.

## Visual Polish — Hover Fix + Dividers + Dashboard (2026-04-22)

### ListingCard hover fix
Removed `hover:shadow-lg hover:-translate-y-1` from outer container. Hover now ONLY zooms the photo via `group-hover:scale-105`. No card emergence effect — text floats on the page background with no white card appearing around it. This matches the design intent of "floating cards" not "contained cards."

### Light dividers (site-wide)
All heavy default borders replaced with `border-neutral-100`:
- NotificationBell dropdown: header, list dividers, footer
- Messages inbox: conversation list dividers
- UserAvatarMenu dropdown: container, header, section separator
- Header hamburger drawer: top and bottom borders

### SearchBar button seamless
Added `style={{ borderRadius: 0 }}` inline on the submit button. The global `button { border-radius: 0.375rem }` CSS rule was overriding Tailwind's `rounded-none` in v4 cascade. Inline style guarantees no inner corners.

### Dashboard pages → card-section
- Analytics: all 14+ stat/chart/table containers
- Inventory: list containers + empty states + dividers
- Blog: post list + empty state
- Seller settings: Shop Updates section

### Former homepage media seam (removed)
The old duplicated-row overlap adjustment is obsolete. The current single-photo hero has no duplicated row or seam keyframes.

## Full Site Card/Divider Audit + Fixes (2026-04-22)

### Part A: Card-section applied to 15+ pages
Every remaining content container across the site now uses `card-section` or `card-listing` instead of raw `border border-neutral-200 rounded-xl`. All dividers use `border-neutral-100` (light grey) instead of default dark:

**Order pages**: buyer detail, seller detail, buyer list, seller list — all containers, receipt sections, item lists, case threads, fulfillment sections.
**Dashboard**: nav buttons, listing cards, profile form sections, FAQ items, featured listings.
**Account**: saved items (listings + blog posts), commissions, settings (all 8 preference sections).
**Public**: commission room, blog page (tag cloud, pagination), cart (seller sections, summary, dividers).
**Components**: FilterSidebar, MobileFilterBar (sheet headers, tag pills), NotificationBell (outer border removed — shadow only).

### Part B: Notification toggle mobile sizing
`NotificationToggle.tsx`: added `min-w-[44px] shrink-0` to prevent flexbox from compressing toggle buttons to varying sizes based on label text length on mobile.

### Part C: Message preview timestamp fix
New `MessageTime.tsx` client component replaces server-side `formatWhen()` in the messages inbox. Server-side `toLocaleString()` rendered UTC on Vercel — now renders in the user's local timezone. Also fixed `account/orders/page.tsx` timestamps with existing `LocalDate` component.

### Part D: Order list refund display
All three order list pages (buyer dashboard, seller sales, account orders) now show `Refund: -$X.XX` in red when `sellerRefundAmountCents > 0`. Added `sellerRefundAmountCents` to the account orders query.

### Part E: Refund max excludes tax
`SellerRefundPanel` now accepts `orderTotalCents` as the seller-visible refund ceiling. Helper text explains that tax is handled by Stripe in proportion to the refund amount. Seller sales detail page computes and passes the correct total.

## Final Polish Batch (2026-04-22)

### Styling
- **Notifications page** — `card-section` + `divide-neutral-100`
- **OrderTimeline** — `card-section` container
- **Order/sales item photos** — removed black border outline (kept rounded + object-cover)
- **Saved page** — "Back to My Account" link with ArrowLeft icon
- **Browse FilterSidebar** — consistent `rounded-md border border-neutral-200` on all inputs/selects, `accent-neutral-900` on radios, proper Apply/Reset button styling (historical; superseded by the 2026-10-30 floating filter column)
- **List view thumbnails** — forced a stable thumbnail aspect on containers (now `aspect-[4/5]` as of 2026-05-09; was non-square)
- **Featured blog card** — `aspect-[16/9] overflow-hidden` (was using original image proportions)
- **Cart mobile** — `flex-wrap gap-2` on price/qty/remove row + `shrink-0` on prices. Prevents overlap on large amounts.

### Functionality
- **Blog toolbar image upload** — Image button now opens a file picker, uploads to R2 via presign route, and inserts the public URL into the editor. Replaces the URL prompt. Link button unchanged.
- **Refund max** — restored full order total (items + shipping + tax) as the maximum refundable amount. Stripe allows refunding the full charge. Helper text about tax proportional refund kept.

### Alt Text for Images (SEO)
- **Schema**: `altText String?` added to both `Photo` and `ReviewPhoto` models. Migration: `20260422042621_add_photo_alt_text`.
- **ListingGallery** — main photo and lightbox use `photo.altText ?? title` for alt attribute.
- **Listing edit page** — alt text is edited through the `EditPhotoGrid` modal
  and staged in `photoManifestJson`; it is saved only when the parent listing
  edit form submits to `updateListing`. There is no separate "Save alt texts"
  server action on the edit page.
- **ActionForm** — `id` prop support added for form-attribute linking. Since 2026-10-27, the pending label follows the submitter recorded in `useFormStatus().data`: when a form's submit buttons share one `name` with different `value`s, only the clicked one shows its pending label; an unnamed button, or buttons with different names, all show it. All stay disabled. Give a form's submit buttons one shared name when they need distinct pending labels. Server errors render at the end of the form beside the submit buttons with `role="alert"`, scroll into view, and take focus only when focus had dropped to `<body>`. Success shows "Saved" through the site toast (`emitToast("Saved", "success")`).

## Site-Wide Border Audit + Final Fixes (2026-04-22)

### Border color consistency (16 files, ~35 edits)
Every remaining bare `border-b`, `border-t`, and `divide-y` across the site now has an explicit color class. No more inherited dark borders:
- All dividers: `border-neutral-100` (light grey)
- All button/container borders: `border-neutral-200`
- Files fixed: listing detail, checkout success, seller profile, commission detail, admin pages (cases/flagged/orders/verification), blog detail, seller settings, dashboard verification, map, metro browse, browse, homepage, makers, profile edit, custom order form

### Message thread query limit
`take: 200` added to both `messages/[id]/page.tsx` and `api/messages/[id]/list/route.ts`. Prevents unbounded query on long conversations (was loading all messages with no limit).

### Blog image upload error handling
`MarkdownToolbar.tsx` image upload catch block shows the error in a toast instead of silently failing.

### Server-side dates → LocalDate (3 files)
Replaced `toLocaleDateString()` with `LocalDate` client component in:
- `dashboard/orders/[id]`: shippedAt, estimatedDeliveryDate (3 instances)
- `dashboard/sales/[orderId]`: processingDeadline, estimatedDeliveryDate
- `seller/[id]`: vacation return date, broadcast date, blog post dates

## SEO Comprehensive Audit (2026-04-22)

### noindex on private pages (30 files)
Added `robots: { index: false, follow: false }` to all server component pages under `/dashboard/*` (17), `/account/*` (9), `/messages/*` (3), and `/checkout/success`. Prevents Google from indexing "Sign in required" pages and wasting crawl budget. Client components (`dashboard/analytics`, `cart`) are already blocked by `robots.txt` Disallow rules.

### Structured data additions
- **Homepage**: Organization JSON-LD (name, url, logo, description) + WebSite JSON-LD with SearchAction targeting `/browse?q={search_term_string}`. Enables Google sitelinks search box and brand knowledge panel.
- **Blog posts**: Article JSON-LD with headline, description, image, datePublished, dateModified, author (Person), publisher (Organization with logo). Enables rich snippets, Google Discover, and news carousel.
- **Listing detail**: Product availability now mapped dynamically — `InStock` (active + stock > 0, and made to order), `OutOfStock` (sold out). Not `PreOrder` (means not yet released) or `MadeToOrder` (not a value Google accepts). Was hardcoded to "InStock" regardless of status.
- **Seller profile**: `aggregateRating` (ratingValue + reviewCount) added to LocalBusiness JSON-LD when reviews exist. `sameAs` array of social URLs (Instagram, Facebook, Pinterest, TikTok, website) added.

### Sitemap additions
Added `/terms` (monthly, 0.3), `/privacy` (monthly, 0.3), `/map` (weekly, 0.5). `/blog` was already present.

### Alt text improvements
- Homepage Meet a Maker banner: `alt=""` → `alt="${displayName} workshop"`
- ListingGallery thumbnails: `alt=""` → `alt="${altText ?? title} — photo N"`

### SEO coverage summary
| Feature | Status |
|---|---|
| Sitemap | ✅ Complete — all public pages, listings, sellers, blog posts, commissions, metro pages, terms, privacy, map |
| Robots.txt | ✅ Blocks /dashboard, /admin, /cart, /checkout, /api, AI bots |
| Canonical URLs | ✅ On all 14 public page types |
| OpenGraph | ✅ Root layout + per-page on listings, sellers, blog, browse, commission |
| JSON-LD Product | ✅ On listings with dynamic availability + aggregateRating |
| JSON-LD LocalBusiness | ✅ On seller profiles with aggregateRating + sameAs |
| JSON-LD Article | ✅ On blog posts with author + publisher + dates |
| JSON-LD Organization | ✅ On homepage |
| JSON-LD WebSite + SearchAction | ✅ On homepage (sitelinks search box) |
| JSON-LD BreadcrumbList | ✅ On listings, metro browse, metro makers, metro+category |
| JSON-LD ItemList | ✅ On metro browse pages |
| JSON-LD Service | ✅ On commission detail pages |
| noindex on private pages | ✅ 30 pages |
| Alt text on images | ✅ Gallery photos use altText ?? title. Key images have meaningful alt. |
| metadataBase | ✅ https://thegrainline.com |

## Quality Score Ranking Infrastructure (2026-04-22)

### Schema
- `Listing.qualityScore Float @default(0)` — precomputed composite quality score
- Compound index `@@index([status, isPrivate, qualityScore])` for fast `ORDER BY qualityScore DESC` queries
- Migration: `20260422171857_add_quality_score`

### Scoring formula (`src/lib/quality-score.ts`, `src/lib/qualityScoreFormula.ts`)
8-factor weighted scoring with Bayesian dampening (C=50):

| Factor | Weight | Signal |
|---|---|---|
| Conversion rate (dampened) | 25% | orders ÷ views, pulled to site mean when views < 50 |
| Seller rating | 20% | average rating / 5.0 |
| Favorites (normalized) | 15% | min(1, favCount / 50) |
| Recency | 15% | 1/(1 + ageDays/60) — hyperbolic, reaches 0.5 at 60 days |
| Click-through rate (dampened) | 10% | clicks ÷ views, pulled to site mean |
| Guild status | 5% | GUILD_MASTER=1.0, GUILD_MEMBER=0.6, NONE=0 |
| Photo completeness | 5% | min(1, photoCount/4) × (hasAltText ? 1.0 : 0.8) |
| Description completeness | 5% | min(1, descLength/200) |

`qualityScoreState.ts` applies subtractive penalties after the weighted score and discovery bumps: missing/short descriptions, zero/one-photo listings, and persisted AI moderation flags lower ranking so sparse or flagged listings cannot ride the new-listing/new-seller boosts. `pending-ai-review` is treated as transient and is not a penalty flag. Raw SQL / legacy rows can produce null or malformed `aiReviewFlags`; `qualityPenaltyForListing()` must normalize through `normalizeQualityScoreAIReviewFlags()` and ignore non-string flags so the daily scoring cron fails soft on malformed rows instead of throwing. Final formula output must stay finite and bounded at `MAX_QUALITY_SCORE = 1.2` because the base score is 1.0 plus the temporary 0.15 new-listing bump and 0.05 new-seller bump.

Quality-score engagement inputs intentionally ignore unsafe or disputed signals: favorite counts exclude banned/deleted favorite users and users blocked in either direction with the seller; order/conversion counts exclude refunded orders and orders with open, lost, or unknown Stripe dispute ledger rows. Only `won` and `warning_closed` disputes can keep counting as successful conversion signal.

**Bayesian dampening**: `dampened = (views × raw + C × globalMean) / (views + C)`. When a listing has few views, the score is pulled toward the site average. As views increase, the listing's actual rate dominates. This means the formula works correctly from 20 listings to 100K — noise is suppressed when data is sparse, real signals emerge as traffic grows.

### Cron job
- `GET /api/cron/quality-score` — recalculates all scores daily
- Schedule: `10 5 * * *` (05:10 UTC) in `vercel.json`
- CRON_SECRET auth (same safe pattern as other crons)
- Zeros out inactive/private listings

### Homepage sections
- **"New Arrivals"** (was "Fresh from the Workshop") — newest ACTIVE listings, `orderBy: createdAt desc`
- **"Top Picks"** (was "Collector Favorites") — `orderBy: qualityScore desc`. Shows the highest-quality listings based on the composite score.
- **"Makers You Follow"** — unchanged (personalized, follow-based)

### Browse relevance
- **No search query + relevance sort**: `ORDER BY qualityScore DESC` with standard Prisma pagination. Eliminates the 200-listing JS scoring limit. Every listing is ranked.
- **Search query + relevance sort**: fetch 200 candidates by qualityScore, then apply text-match bonuses (exact title +0.5, starts-with +0.3, contains +0.15, exact tag +0.2) in JS.

### Listing JSON-LD rating
`aggregateRating` comes only from the listing's own reviews and is omitted when it has none. Never fall back to the seller's rating: Google requires the rating to be about the item and visible on the page.
Seller field in offers uses `Organization` type with profile URL.

### Scaling path
- **Current** (launch): formula works with sparse data via dampening. Conversion/CTR contribute minimally. Seller rating, favorites, recency drive ranking.
- **500+ listings**: conversion/CTR signals become meaningful for popular listings. Formula auto-adapts — no code changes.
- **10K+ listings**: consider adding `engagementScore` (favorites + views in last 7 days) for a "Trending" section.
- **100K+ listings**: consider hourly score updates for trending, daily for quality. Batch update via raw SQL instead of individual Prisma updates.

### RecentlyViewed styling
Updated to modern floating-text cards: `rounded-2xl overflow-hidden` with the current listing-photo aspect (`aspect-[4/5]` as of 2026-05-09), no borders, photo hover zoom, text floating on page background.

### New Listing Bump + New Seller Bonus (2026-04-22)

Added to `qualityScore` formula in `src/lib/quality-score.ts`:

- **New listing bump**: +0.15 for the first 14 days, linear decay to 0 by day 30. Prevents new listings from being permanently buried by established ones. Mirrors Etsy's documented "new listing boost" approach.
- **New seller bonus**: additional +0.05 for sellers with zero reviews during their first 30 days. First-time sellers need more visibility than established sellers adding their 50th listing. Disappears after the first review or after day 30.

Combined effect at launch:
- Brand-new seller's first listing: ~0.62 (competitive with established top sellers at ~0.70)
- After 14 days with no engagement: bump starts fading
- After 30 days: listing must stand on its own merits (rating, favorites, conversion)

Gaming risk analysis: relisting abuse (delete + recreate for permanent bump) is mitigated by AI review duplicate title detection, the 14-day window being too short to sustain, and the bump being additive (not multiplicative).

New Arrivals section on homepage now prefers listings from the last 30 days with fallback to newest if fewer than 6 recent results.

`sellerReviewCount` added to the quality score SQL query (used for the new seller bonus calculation).

### Browse Search — Word-Level Matching (2026-04-22)

**Before**: `ILIKE '%walnut dining table%'` — only matched if the exact phrase appeared in order. "Custom Walnut Table for Dining Room" would NOT match the query "walnut dining table."

**After**: query is split into individual words. Each word is matched independently against title, tags, and description via Prisma `OR` conditions. "walnut dining table" finds anything with "walnut" OR "dining" OR "table" in any field.

**WHERE clause**: per-word `contains` (ILIKE) on title + description, per-word exact tag match (`has`), partial tag matches via `ILIKE ANY(patterns)` on unnest, full-phrase match kept for exact-title bonus, seller name match kept.

**Scoring** (when search query exists):
- 60% text relevance: exact full-phrase title +0.5, full phrase in title +0.25, per-word in title +0.2, per-word exact tag +0.25, per-word partial tag +0.1, per-word in description +0.05. Normalized by term count.
- 40% qualityScore: among matching results, higher-quality listings rank first.

Search terms capped at 6 words. Partial tag unnest query now includes seller safety filters (chargesEnabled, vacationMode, banned).

## Photo Management + AI Alt Text + SEO + UX (2026-04-22)

### Photo management on create listing
New `PhotoManager` component (`src/components/PhotoManager.tsx`) replaces `ImagesUploader` on the create listing page:
- Upload photos via existing R2 pipeline
- Reorder with left/right arrow buttons
- Delete with X button
- "Cover" badge on first photo, "Make cover" button on others
- Alt text input per photo (max 200 chars, placeholder "Describe this image for SEO...")
- Hidden inputs serialize ordered URLs + alt texts as JSON for form submission
- Server action reads `imageAltTextsJson` and saves to `Photo.altText` on creation

### AI-generated alt text
`reviewListingWithAI` in `src/lib/ai-review.ts` returns `altTexts?: string[]` — 10-20 word SEO-friendly descriptions per reviewed image. GPT-4o-mini already receives images for safety review, and the same response backfills photos that have no seller-provided alt text. Seller's manual alt text always takes priority. Keep the moderation `max_tokens` budget high enough for the full listing photo cap plus the decision fields.

### Review JSON-LD (SEO)
Top 5 reviews added to Product JSON-LD on listing detail pages. Each review includes `Review` type with author, datePublished, reviewRating, and reviewBody (truncated to 200 chars). Enables Google's review carousel in search results.

### FAQ schema on commission pages (removed)
`/commission` has no `FAQPage` JSON-LD. Its questions were not visible on the page, which Google forbids. Add FAQ markup only for an FAQ the page renders.

### Blog search by maker
Clicking a maker name in blog search suggestions now navigates to `?author=sellerProfileId` (was text search by name only). Blog page filters by `sellerProfileId` when the `author` URL param is present. Suggestions API returns `sellerProfileId` for author-type suggestions.

### Gift wrap display in cart
Gift wrapping now shows as a separate line item in the cart order summary (shipping step) with the total cost across all sellers. Previously the price was only shown in the GiftNoteSection toggle.

### Section rename
"Stories from the Workshop" → "From the Blog" on the homepage.

### Notification preferences split
Settings page (`/account/settings`) now has two distinct sections:
- **"Your notifications"** (all users): From Makers You Follow, Orders & Cases, buyer email prefs
- **"Shop notifications"** (sellers only): Your Shop, Blog, seller email prefs
`CUSTOM_ORDER_LINK` and `COMMISSION_INTEREST` moved from seller to buyer section (they're buyer-facing notifications).

## Audit Reconciliation Pass (2026-04-28 → 2026-04-30)

This section summarizes architecture-level changes from the reconciliation/audit-fix run. `audit_open_findings.md` remains the source of truth for individual findings, statuses, and per-finding fix notes.

### New or expanded helpers
- **Account/admin/session helpers**: `accountAccessError.ts`, `clerkWebhookEmail.ts`, `clerkUserLifecycle.ts`, `clerkSessionSecurity.ts`, `termsAcceptance.ts`, `adminEmailRecipient.ts`, `adminPin.ts`, and `requestId.ts` centralize account-state errors, Clerk webhook primary-email selection, Clerk lifecycle/session invalidation behavior, server-side Terms/age acceptance state, admin email recipient checks, signed admin PIN cookies, and request correlation IDs. Production admin PIN cookies require `ADMIN_PIN_COOKIE_SECRET`.
- **Cron/observability helpers**: `cronMonitor.ts`, `cronMonitorState.ts`, and `serverErrorLogger.ts` provide explicit Sentry check-ins for App Router cron route handlers, privacy-bounded server-action error telemetry, and classify 5xx cron responses as failed check-ins. Reason-specific Guild Member revocation guards live in `grainline_seller_guild_member_revoke`. Do not rely on `automaticVercelMonitors` for App Router routes, and do not revoke Guild badges from stale cron reads without re-checking the exact revocation condition in the write predicate. New server/admin action catch blocks that need production evidence should use `logServerError(error, { source, tags?, extra? })` with bounded IDs/statuses only instead of raw `console.error` or raw PII-bearing extras.
- **Cart/checkout/order helpers**: `anonymousCart.ts`, `cartEvents.ts`, `checkoutAmounts.ts`, `checkoutSessionExpiry.ts`, `checkoutStockRestore.ts`, `checkoutSuccessState.ts`, `orderTotals.ts`, `sellerOrderState.ts`, `shippingQuoteState.ts`, `stockMutationState.ts`, and `transactionRetry.ts` keep cart merge/count behavior, checkout retry/rollback behavior, amount math, order total display math, seller order-availability blocks, stock restoration, and retryable transaction rules testable outside route handlers.
- **Prisma select discipline**: source must not use broad `include: { user: true }` or `select: { user: true }` relation loads. Narrow user relation fields explicitly (`select: { id: true, banned: true, deletedAt: true }`, etc.) so future changes do not reintroduce email/PII over-fetch. Regression coverage in `tests/verified-audit-followups.test.mjs` scans `src/**/*.ts(x)` for broad user relation selects.
- **Stripe/webhook helpers**: `labelClawbackState.ts`, `stripeConnectV2State.ts`, `stripeConnectV2.ts`, `stripeWebhookState.ts`, `stripeWebhookEventState.ts`, `webhookFailureSpike.ts`, and `webhookFailureSpikeState.ts` own label-cost clawback reconciliation notes, Accounts v2 creation params/raw endpoint calls, idempotent webhook state, checkout price-drift classification, dispute/refund order updates, failure-spike detection, and retry semantics. Time-critical checkout confirmation emails reserve deterministic `EmailOutbox` rows before asking the shared generation-fenced worker for one prompt attempt; the worker passes the reserved outbox `dedupKey` as the Resend idempotency key. Exact webhook replays do not dispatch an existing row, leaving it to its active claim or scheduled recovery. High-volume follower/back-in-stock fanout emails enqueue through `EmailOutbox` with stable dedup keys.
- **Email outbox rendering compatibility**: the shared generation-fenced worker accepts legacy rows with stored subject/HTML and version-one structured rows for the 14 reviewed templates. Structured payloads are strict closed objects: unknown templates, versions, fields, lane mismatches, invalid first-party media URLs, or invalid bounds fail before quota reservation or provider work. `case_message` stores `recipientSide = BUYER | SELLER`; the renderer derives the Grainline order/sale path from that enum and never accepts a URL from the payload. Account deletion and source-maker deletion redact each representation without switching it (legacy placeholders stay in subject/HTML; structured payload becomes an empty JSON object), account export includes the structured envelope but still excludes rendered HTML, and admin broadcast cancellation matches durable source identity instead of rendered copy. Keep the dual reader and those lifecycle rules deployed before any producer begins writing structured rows, and retain the dual reader until every legacy row and any rollback window have drained.
- **Stripe metadata helper**: `stripeWebhookMetadata.ts` validates buy-now selected-variant metadata before `OrderItem.selectedVariants` writes. Malformed metadata should be logged with session/listing context and dropped, not silently swallowed or blindly persisted.
- **Email/notification helpers**: `caseCreateState.ts`, `caseResolutionCopy.ts`, `emailRetry.ts`, `emailText.ts`, `emailOutboxQuota.ts`, `emailOutboxState.ts`, `emailOutboxRetention.ts`, `emailOutboxRetentionState.ts`, `emailOutboxSanitize.ts`, `followerListingNotifications.ts`, `messageRecipientState.ts`, `notificationDeliveryPreferences.ts`, `notificationEmailPreferences.ts`, `notificationLinks.ts`, `notificationPayload.ts`, `notificationPreferenceKeys.ts`, and `resendWebhookConfig.ts` split case-open copy, case-resolution copy, transient send retry, rendering, quota, retry, outbox retention, message recipient availability, dedup, preference, safe-link, bounded-payload, and webhook provider-config concerns from route code.
- **AI review helpers**: `aiReviewResultState.ts` owns `normalizeAIReviewResult()`, the fail-closed normalization boundary for OpenAI listing moderation responses. Missing, malformed, or semantically contradictory provider responses must return/normalize to `approved: false`, confidence `0` when absent or invalid, bounded flags/reason text, and padded safe alt-text placeholders; callers must not trust raw model JSON directly. Bulk review alt-text normalization must reuse `sanitizeAIAltText()` from `aiReviewSafety.ts` so per-photo and bulk AI outputs share the same Unicode/confusable/protocol/tag stripping.
- **UI/runtime helpers**: `apiError.ts`, `botUserAgent.ts`, `messageStreamState.ts`, `money.ts`, `recentlyViewed.ts`, `RecentlyViewedAuthBoundary.tsx`, `reviewPhotoState.ts`, `SellerProfileViewTracker.tsx`, and `stockNotificationState.ts` centralize API error extraction/retry guidance, likely-bot user-agent detection for analytics endpoints, message-stream terminal status handling, ISO-currency-aware cent formatting, strict money-input parsing, recently-viewed cookie normalization/clearing, auth-boundary privacy cleanup, review-photo caps/dedupe, seller-profile view tracking, and stock-notification response state. Client components that care about 429/retry copy should use `readApiErrorMessage()` instead of replacing API responses with generic text; email/order copy should use `formatCurrencyCents()` instead of hand-built `$${amount}` strings, and form/API code that converts user-entered dollars to cents should use `parseMoneyInputToCents()` instead of `parseFloat()` / `Number()`.
- **Address UI helpers**: `AddressAutocomplete.tsx`, `SellerShipFromAddressFields.tsx`, and `usStates.ts` centralize US address suggestions, state-code normalization, checkout shipping autofill, seller ship-from autofill, and pickup-map search. `AddressAutocomplete` starts at 2 characters, debounces browser-side searches at 350ms, calls the first-party `/api/address/autocomplete` proxy instead of sending partial addresses directly from the browser to Nominatim, and shows a cleaned `{street}, {city}, {state} {zip}` label instead of raw Nominatim neighborhood/county strings. The proxy must stay IP-rate-limited, `private/no-store`, US-bounded, and behind the shared Nominatim throttle. Reuse these instead of duplicating Nominatim fetch/dropdown logic across forms.
- **Support/legal helpers**: `supportRequest.ts` centralizes public support/data-request normalization, HTML rendering, recipient routing, storage-kind mapping, and 45-day SLA calculation. Support/data-request email input is normalized through `normalizeUserText()` and must match a strict email pattern before durable write or email delivery, rejecting CRLF/header-injection text instead of only checking for `@`. `SupportRequestForm.tsx` is the shared client form for `/support` and `/legal/data-request`; support intake keeps optional `orderId` and `listingId` as separate bounded fields and should not collapse them back into one free-text "Order/listing" reference.
- **Listing/media/content helpers**: `aiReviewSafety.ts`, `blogInput.ts`, `blogVisibility.ts`, `blogVideo.ts`, `formJson.ts`, `listingActionState.ts`, `listingDelete.ts`, `listingDeleteState.ts`, `listingPhotoReview.ts`, `listingPrice.ts`, `listingVisibility.ts`, `messageBodies.ts`, `qualityScoreState.ts`, `responseText.ts`, `searchSuggestionState.ts`, `sellerProfileText.ts`, `sellerVisibility.ts`, `uploadKey.ts`, `uploadVerificationToken.ts`, `uploadedFileUrl.ts`, `urlValidation.ts`, and `clientId.ts` centralize AI-review safety, media input validation, public blog/listing visibility predicates, listing form JSON parsing, listing lifecycle checks, history-aware delete/archive decisions, the shared listing price cap, message body parsing, quality-score penalty terms, search-suggestion query normalization/thresholds, seller-profile text caps, active seller visibility, upload ownership/verification, uploaded-file response parsing, write-path vs display-path media URL validation, and client temporary IDs. `urlValidation.ts` still allows legacy UploadThing/UTFS origins for existing production media while new uploads use R2; do not remove that allowlist without a verified data migration, and keep privacy/runbook disclosures in sync while legacy media can render.
- **Commission state helper**: `commissionState.ts` centralizes the shared open, non-expired, active-buyer guard (`openCommissionBaseWhere()`), and both public commission reads (`openCommissionWhere()`) plus PATCH/close and interest creation (`openCommissionMutationWhere()`) must compose from it instead of hand-rolling duplicate filters.
- **Messaging/custom-order helper**: `customOrderReadyLink.ts` owns the durable buyer-facing side effects for completed custom orders: `custom_order_link` message creation, conversation bump, in-app notification, and optional email. Use it from both seller immediate-approval flows and staff approval flows.
- **Small UI action helper**: `InlineActionButton.tsx` is the compact client wrapper for server actions inside dense dashboard action rows when failures need inline feedback instead of silent no-ops.
- **Pure regression tests**: each new state/helper module should have a small Node test where practical. Prefer this pattern before adding route-level mocks.

### Behavior changes future agents must preserve
- **Audit workflow**: every audit/fix pass must update `audit_open_findings.md`, update this file when architecture/env/schema changed, run verification, and land a scoped commit before starting the next batch.
- **Recommendation-routing workflow**: do not create a generic recommendations folder by default. During audit passes, route source fixes and guardrails to code/tests plus `audit_closed.md`; reusable future-agent behavior rules to `CLAUDE.md`; security posture and RLS strategy to `docs/security-hardening-plan.md` / `docs/rls-feasibility-plan.md`; maintainability debt to `docs/maintainability-plan.md`; runtime/vendor/dashboard evidence to `docs/runbook.md` and `docs/launch-checklist.md`; and strategic product/market decisions to `STRATEGY.md`. Create a new focused recommendations doc only when the existing docs cannot hold a cross-cutting backlog cleanly, and explain that decision in `audit_closed.md`.
- **RLS/security architecture behavior**: Application-layer Clerk/auth middleware plus route/action ownership predicates remain the primary control plane; RLS is defense in depth. Do not add broad policies as last-minute hardening. `SavedSearch` is the approved first production RLS table; `Notification` follows only after its cross-user service-write/delete model is explicit. Split migration-owner/runtime roles, keep the runtime role membership-free and from owning tables or having `BYPASSRLS`, and keep admin/cron/webhook bypasses explicit and audited. Multi-statement protected units use `src/lib/dbUserContext.ts`: set transaction-local `app.user_id` as the first statement from the server-resolved authenticated local `User.id`, return only a branded context transaction client, keep protected queries DB-only and sequential on that client, and put Serializable retry outside the transaction. The only approved one-statement exception is the two SavedSearch owner RPCs centralized in `savedSearchOwnerAccess.ts`; they must remain `SECURITY INVOKER`, non-leakproof ordinary PL/pgSQL functions, `VOLATILE`, `PARALLEL UNSAFE`, `search_path=pg_catalog`, explicitly owner-filtered, and limited to non-grantable runtime-role `EXECUTE` with no `PUBLIC` or other-role privilege. Never derive context from a request body, query, route parameter, or other client value. Large atomic units such as account deletion use `withDbUserContext(targetUserId, async (tx) => ..., { timeout: 30000, maxWait: 10000 })` as their outer transaction; do not nest another context transaction or expose/call `setDbUserContext` directly. Complete staging setup and both corrected Git-attested provider-runtime repeats on the same commit and exact manifest before Release 0. After Release 0, complete the exact real-table policy/RPC gate, route fixture proof, grant/canary checks, and rollback proof before Phase A enables RLS. Public discovery tables (`Listing`, `SellerProfile`, `BlogPost`, `Review`) require a separate public/private visibility design.
- **RLS locality/evidence behavior**: Laptop/workstation `audit:rls-context` runs must use `RLS_CONTEXT_GATE_LOCALITY_CONFIRM=diagnostic-only`; their `diagnostic_passed`/`diagnostic_failed` artifacts are never promotion evidence. The 2026-07-16 locality baseline selected Vercel `sfo1` for Neon `westus3.azure`; the 2026-07-17 provider slot-1 failure and the earlier `context-gate-failed-pre-pool-fix.json` workstation run are failed evidence and cannot satisfy a counted pass. `RLS_CONTEXT_GATE_EVIDENCE_PATH` is only for local owner-only prepare, rollback, and teardown invocations, and those non-counted files use mode `0600`. Provider repeats return sanitized candidate evidence in the protected Preview HTTP response; that response is not an `RLS_CONTEXT_GATE_EVIDENCE_PATH` artifact and must be captured separately outside the repository with mode `0600`. Before pushing the attested gate commit, configure branch-scoped `DATABASE_URL` and `RLS_CONTEXT_GATE_DATABASE_URL` to the same byte-for-byte pooled staging URL authenticated as `grainline_app_runtime`; neither value is trimmed or normalized, and the Preview route verifies their digest equality before claiming a run slot. Remote rollout database URLs may contain only one lowercase `sslmode=verify-full` plus an optional single lowercase `channel_binding=require`; duplicate, case-variant, fragment, or other connection parameters fail closed. Use a fresh trigger secret/run id, and set `RLS_CONTEXT_GATE_ALLOWED_COMMIT_SHA` to the exact Git-integrated Preview gate commit SHA—not the later cleaned production Release 0 SHA, because runner removal creates a different commit. Confirm a fresh read-only environment/deployment inventory shows no branch-scoped `DIRECT_URL`, admin URL, evidence path, or owner-only flags. Setup, rollback, and teardown first prove live `current_user` and `session_user` equal the exact direct-admin URL username and `current_database()` equals its reviewed path. Rollback cleanup must restore `ENABLE` and `FORCE ROW LEVEL SECURITY` without swallowed errors and positively verify both live `pg_class` flags are true. Setup then creates the persistent `SECURITY INVOKER` one-statement RPC fixture. Both counted repeats use one Git-integrated Vercel Preview in `sfo1` and the exact same manifest: `RLS_CONTEXT_GATE_CONFIRM=staging-only`, `RLS_CONTEXT_GATE_LOCALITY_CONFIRM=production-runtime`, expected execution/database regions `sfo1`/`westus3.azure`, endpoint/database `ep-bold-recipe-aavx4plv`/`neondb`, runtime role `grainline_app_runtime`, requests/warmup/turnover `500`/`50`/`64`, target/burst concurrency `8`/`16`, raw pool size `16`, connection/statement/query/transaction timeouts `10000`/`30000`/`35000`/`5000` ms, and schema/table `grainline_rls_canary.context_canary`. The code-pinned Prisma pool is `10`, run-claim table is `context_gate_run_claim`, policy is `context_canary_select`, and RPC is `context_canary_rpc`; changing any pinned or manifest value invalidates both-pass comparability. Each expected slot response must be HTTP 200 with `run.status=runtime_candidate_passed`, `result.issueCount=0`, `locality.runtimeEvidenceCandidate=true`, `locality.acceptanceEligible=false`, the expected `runner.runSlot`, and `run.commitSha`/`run.deploymentId` matching independent Git-integrated Vercel attestation. A `500`, timeout, or provider failure after durable claim consumes that slot: do not retry it, call slot 2, or edit/reset the run-claim ledger; fix the cause, use a fresh run id and fresh Git-integrated Preview deployment, and restart at slot 1. The Preview artifact alone contains the temporary runner, and middleware exempts only the exact `/api/internal/rls-context-gate` path; run the runner-only regression test before evidence capture. Release 0 and every production artifact must exclude the runner route, that exact middleware exemption, and any exact, renamed, copied, or symlinked runner-only regression test; the deploy guard recursively scans `tests` and treats every test-tree symlink as a production-blocking artifact. After both responses and attestation are retained, run owner-only RPC teardown, remove the temporary trigger secret/run id/allowed SHA/staging URL, and delete the Preview. Keep `vercel.json` as the single region authority and do not add route-level `preferredRegion` overrides. The warmed checked-out 25-query `SELECT 1` RTT proxy is locality diagnostics only; never subtract it from, normalize, discount, or otherwise change the existing latency or connection-hold thresholds.
- **RLS PostgreSQL URL determinism**: Every reviewed rollout/gate URL includes an explicit non-empty username and password, explicit `:5432`, and exactly one unencoded, bounded database path segment. Uppercase parameter values, fragments, encoded/reserved database delimiters, missing authority fields, `NODE_TLS_REJECT_UNAUTHORIZED=0`, and non-empty `PGOPTIONS` fail before migrations or provider evidence. The manual insecure loopback audit is available only with explicit `--allow-loopback-ci`; it cannot be combined with `--require-direct-url`. When optional `channel_binding=require` is present, Node `pg` is configured to prefer SCRAM-PLUS, but `pg` does not implement libpq's hard `require` semantic, so retained evidence relies on `sslmode=verify-full` for transport identity and must not claim channel-binding enforcement.
- **SavedSearch owner-RPC trust-boundary behavior**: `p_user_id` is asserted by application code; PostgreSQL validates its shape/context switch but does not authenticate it as the current Clerk/local user. The AST guard must pin every helper callsite and first argument: account/account-saved/dashboard/saved-search API paths use server-resolved `me.id`, account export uses its server-resolved `user.id`, and ops health uses only the strictly nonce-paired synthetic-canary `userId`. Direct named-import aliases and direct namespace calls must remain visible; local rebinding, computed namespace access, re-export, dynamic import, and CommonJS `require` fail review. A new callsite or changed argument requires explicit review. This source guard catches the enumerated callsite/import regressions; it does not catch every application/dataflow error or prevent a compromised runtime credential/arbitrary SQL execution from asserting another syntactically valid id through the RPC/GUC, so Phase A is not database-authenticated identity isolation against that principal. The list RPC must retain the explicit 16-column SQL projection in PostgreSQL physical `attnum` order from `20260717025000_harden_saved_search_owner_rpc_projection`, and the helper must reconstruct the same reviewed fields as an explicit application projection rather than returning future unknown columns. The live audit must read the raw `pg_proc.prosrc` and compare its exact unnormalized UTF-8 SHA-256 with the source inventory for both owner RPCs; unreadable source or body drift fails closed.
- **SavedSearch owner-RPC projection canary behavior**: the staging real-table acceptance gate must keep one full non-null user-A canary row with pairwise-distinct integer values, distinct exact-binary latitude/longitude values, distinct query/sort text, explicit enum values, two tags, and `notifyEmail=false`. Its filtered list-RPC probe must select and verify all 16 named `SavedSearch` fields while user B remains the isolation control. Do not weaken the probe back to `id`/`userId`/`query`; the full row is the runtime check for silent same-type positional projection swaps. Keep failures and retained evidence free of the synthetic values.
- **SavedSearch RLS activation sequencing (supersedes the pre-activation wording in the preceding RLS architecture rule)**: `SavedSearch` is the approved first production RLS table; app-layer ownership checks remain primary. The two corrected provider-runtime context/performance repeats must pass before production Release 0. Release 0: RLS remains off throughout. After the repeats pass, activation is three releases: (0) pre-RLS migrations `20260717024500_add_saved_search_owner_rpcs` and `20260717025000_harden_saved_search_owner_rpc_projection` run in order, then Git-attested `sfo1` RPC/context application code uses pooled, membership-free `grainline_app_runtime`; (A) exact SELECT/INSERT/DELETE policies with explicit `NO FORCE ROW LEVEL SECURITY` followed by `ENABLE ROW LEVEL SECURITY`, plus an exact runtime table grant of SELECT/INSERT/DELETE and explicitly no UPDATE; and (B) a separate `FORCE ROW LEVEL SECURITY` migration only after the full 12-hour Vercel skew window plus a safety margin and verified owner-backed app-session drain. After Release 0, the exact real-table SavedSearch gate, including policy/RPC, route fixture, grant/canary, and rollback proof, must pass before Phase A. Phase B remains a separate reviewed migration. Release 0 expects runtime CRUD while RLS is absent. The Phase-A provisioning artifact re-revokes SavedSearch UPDATE after its bulk table grant so reruns preserve the narrower posture; other tracked tables and future table defaults remain CRUD. Because production builds run `prisma migrate deploy`, the release-0 artifact must not contain the later phase-A RLS migration, temporary Preview runner route, exact middleware exemption, or runner-only regression test; construct the release from a clean, scoped commit/cherry-pick sequence, require Release-0 CI to assert those artifacts are absent, and verify migration status before traffic. The temporary provider-proof branch intentionally fails that clean-artifact CI assertion while its runner remains and must never be merged; only its later cleaned Release-0 derivative may promote. The production build guard requires `SAVED_SEARCH_RLS_DEPLOY_PHASE=release-0` only for the artifact containing both pre-RLS migrations; `SAVED_SEARCH_RLS_DEPLOY_PHASE=phase-a-reviewed` is an explicit human promotion authorization that may be set only after the required staging evidence passes and the exact artifact containing all three migrations is reviewed. Never use `phase-a-reviewed` merely to make a combined working branch deployable. Both values are temporary and deployment-specific: remove/reset them immediately after the intended release, and review or retire the guard before any later migration or phase-B release. Manual production migrations must use `npm run migrate:deploy:guarded`. Preview builds do not run this production migration guard. The real-table acceptance gate must prove the exact RPC catalog posture and raw-body fingerprints plus own/foreign list and delete behavior and same-connection context reset under the non-owner runtime role. Grant preflights are phase-aware: Release 0 requires schema USAGE plus SavedSearch SELECT/INSERT/UPDATE/DELETE; Phase A requires schema USAGE plus SELECT/INSERT/DELETE and fails if UPDATE remains effective or direct. A clock wait alone is never drain proof. Database rollback (`DISABLE ROW LEVEL SECURITY`) must precede any app rollback. Finish Bucket A through its production evidence; Bucket B is explicitly paused and requires a separate pass.
- **Current production migration separation (supersedes historical SavedSearch build wording)**: Vercel runtime builds run the database-environment, account-deletion and private-table readiness guards and the application build only; they do not run owner migrations. The historical SavedSearch sequencing sentence that says production builds run `prisma migrate deploy` describes the retired phase-specific rollout path, not current behavior. Current production database changes use the protected, exact-main Production Migrations workflow before the compatible runtime deployment, and owner/admin database credentials must remain absent from Vercel runtime environments.
- **Account-deletion runtime release gate**: Production Vercel builds must run `guard:runtime-db-env`, `guard:account-deletion-runtime-ready` and `guard:private-table-runtime-ready` before the application build. The second guard authenticates through the isolated `ACCOUNT_DELETION_DATABASE_URL` in a repeatable-read, read-only transaction and checks the exact `grainline_account_deletion_runtime` identity, restricted role attributes, schema/table authority, and the three preparation functions. Apply preparation migration `20261011170000_prepare_account_deletion_side_effect_claim_fence` before building or promoting the account-deletion worker release; a credential alone is insufficient. Do not weaken or skip this gate to ship an urgent fix. Before this release coupling is complete, construct an urgent hotfix from the last deployable production source and cherry-pick only the independent fix; after the preparation release, normal exact-main deployment resumes. The recurring grant audit must reject PUBLIC EXECUTE on every `grainline_*` function except the explicitly reviewed pure validator `grainline_notification_preferences_valid(jsonb)`, and must compare effective function authority for restricted staff/account-deletion roles with their reviewed direct grants. After the exact Vercel worker URL is independently re-read, the provider operator must atomically advance the private journal to `credential-installed`, replace the plaintext password and SCRAM verifier with digests, and durably delete its local provider-token file; a restart from that terminal state may complete deletion but must never reinstall or reconstruct the credential. If release ordering requires the older exact-live installer, follow it immediately with `account-deletion-worker-local-retirement.mjs`; that command may only read the exact provider row and retire local material, never mutate Vercel or reconstruct the credential.
- **SavedSearch RLS Phase-B contract**: the separate artifact adds only `20260720060000_force_saved_search_rls`, uses temporary `SAVED_SEARCH_RLS_DEPLOY_PHASE=phase-b-reviewed`, and changes the exact audit expectation to FORCE. For Phase-A deployment `dpl_H5tnmGyL8fK3oriwawjHBhg2Yomz`, do not promote before `2026-07-20T06:25:00Z`, after the 06:20 post-skew canary. Before promotion, rotate `neondb_owner`, update future migration `DIRECT_URL` without changing runtime `DATABASE_URL`, prove the prior credential fails, close rollout connections, and retain zero-other-owner-session `pg_stat_activity` evidence. Neon `neondb_owner` is the explicit `NOSUPERUSER BYPASSRLS` migration/service role; FORCE constrains the non-owner runtime but not that owner credential. The staging-only `npm run audit:rls-saved-search-force` must prove reversible owner maintenance under FORCE plus the separate emergency DISABLE/ENABLE/FORCE restoration path. Emergency app rollback disables RLS first. Retain mode-`0600` evidence, and externalize the owner credential from production Functions before Bucket B.
- **Post-Phase-B CI artifact contract**: after Bucket A reached accepted Phase B, main CI must run `verify:rls-release-artifact` with `SAVED_SEARCH_RLS_DEPLOY_PHASE=phase-b-reviewed`, not the historical `release-0` shape. The verifier still runs before CI migrations and pins the exact four-migration SavedSearch artifact. Review or retire this historical rollout verifier before adding any later migration; do not weaken it merely to admit an unreviewed fifth migration.
- **Audit-only follow-up queue**: the 2026-05-06 extended audit-only sweep reopened 10 verified follow-ups in `audit_open_findings.md` after the prior mechanical queue hit zero. They were closed in the follow-up route/docs pass. A later 2026-05-06 order-state/case-resolution follow-up closed the verified `acceptingNewOrders`, case-resolution race/refund amount, shipping quote parity, cart-add concurrency, admin UI error, and checkout-seller token logging findings. Stripe Connect v2 modernization is already on `main`; the stale `feature/stripe-connect-v2` branch must not be merged without rebasing onto current `main` and re-auditing its diff. Treat the audit file as the source of truth before assuming the queue is empty, and do not duplicate its per-finding detail here.
- **Stripe Connect v2 behavior**: new seller Connect accounts are created through raw `/v2/core/accounts` with API version `"2026-02-25.clover"`, `dashboard: "express"`, application-collected fees/losses responsibilities, and card-payment plus Stripe-transfer capabilities. Keep the existing destination-charge checkout model (`transfer_data.amount`, platform retains tax). Platform snapshot events stay on `/api/stripe/webhook` with `STRIPE_WEBHOOK_SECRET`; classic connected-account `payout.failed` events stay on `/api/stripe/webhook/connect` with `STRIPE_CONNECT_WEBHOOK_SECRET`; Stripe Connect v2 thin account events stay on `/api/stripe/webhook/v2` with `STRIPE_V2_WEBHOOK_SECRET`. Do not consolidate these destinations: platform and connected-account classic sources differ, Stripe does not permit mixing snapshot and thin events on one destination, and all three signing secrets/protocols remain isolated. Continue mirroring legacy `account.updated.charges_enabled` and Accounts v2 `v2.core.account[...]` thin events into `SellerProfile.chargesEnabled` by retrieving the account and reading `charges_enabled`, but local banned/deleted account state is authoritative: `mirrorStripeChargesEnabled()` must not write `chargesEnabled=true` for inactive local users, even if Stripe reports true. `account.updated` and `account.application.deauthorized` remain compatibility handlers on the predecessor route while their retirement is separately reviewed; they are not part of the new Connect payout subscription.
- **Checkout session expiry behavior**: open Stripe Checkout Sessions are proactively expired when a seller enters vacation mode, when Stripe/webhook mirroring flips `chargesEnabled` false, when an active listing leaves buyer availability through hide, mark-sold, archive, AI hold, disconnected-seller draft, or AI-error hold paths, or when either participant creates a reciprocal buyer/seller Block. Use `expireOpenCheckoutSessionsForSeller()` for seller-wide changes, `expireOpenCheckoutSessionsForListing()` for listing-specific changes, and `expireOpenCheckoutSessionsForBlockedPair()` for the two exact server-resolved user IDs. Pair expiry may match both marketplace directions when both users are sellers, and must require exact server-written `buyerId` plus `sellerId` session metadata so unrelated buyers and sellers remain untouched. Successful proactive expiration calls the idempotent reservation stock-restoration authority instead of waiting only on Stripe's expired-session webhook. Keep webhook payment-completion revalidation/refund logic as the final backstop; proactive expiry improves buyer UX and reduces stale-payment reconciliation, but it does not replace webhook state checks.
- **Checkout stock reservation behavior**: checkout routes must reserve stock through `createSnapshotCartCheckoutStockReservation()` or `createSnapshotSingleCheckoutStockReservation()` in `checkoutStockReservationAuthority.ts`, not route-local raw SQL. Those operations write a durable `CheckoutStockReservation` row and perform the atomic `Listing` decrement with listing id, seller id, `status = 'ACTIVE'`, `listingType = 'IN_STOCK'`, and sufficient stock in the same transaction. Routes must put `checkoutReservationId` in Stripe metadata, mark the reservation `SESSION_CREATED` before returning a client secret, restore through `abortCheckoutStockReservation()` on post-reservation failures, and let the webhook mark paid reservations `COMPLETED`. The `/api/cron/checkout-stock-reservations` repair job covers reservations that never made it to Stripe session creation and stale `SESSION_CREATED` rows whose Stripe session is unpaid/open or unpaid/expired. It must take the checkout-session advisory lock for known Stripe session ids before checking for an existing local order or claiming `RESTORED`, must skip/alert paid or complete sessions without a local order, and must leave unrecognized/unreachable Stripe states for later retry/review instead of restoring blindly. Unreachable, unrecognized, expire-failed, and restore-failed rows must be backed off by updating `expiresAt`/`restoreReason` while they remain in restorable statuses, so one old bad row set cannot starve newer repair candidates.
- **Checkout payment-method behavior**: embedded Checkout is intentionally card-only through `payment_method_types: ["card"]`. The webhook restores stock on `checkout.session.expired` and `checkout.session.async_payment_failed`; do not enable delayed/asynchronous methods or `automatic_payment_methods` without adding and testing the corresponding PaymentIntent failure lifecycle handling.
- **Seller operational route behavior**: vacation mode accepts native date-input values (`YYYY-MM-DD`) and stores them at UTC noon; invalid provided dates return 400. Only enabling vacation mode queues seller-wide checkout-session expiry with `source: "seller_vacation"`; disabling vacation mode must not expire sessions. The vacation warning UI must let sellers toggle back off while the confirm/cancel warning is open, and that toggle-off path is equivalent to Cancel. Manual stock updates first verify `listing.seller.userId === me.id`, cap quantities through `MAX_MANUAL_STOCK_QUANTITY` / `normalizeManualStockQuantity()`, and the final SQL mutation must keep the same seller guard (`AND "sellerId" = ${listing.seller.id}`) instead of updating by listing id alone. Listing create/edit/custom server actions and the `ListingTypeFields` stock input must preserve the same stock cap before Prisma Int writes. Seller listing server actions (dashboard status/archive buttons and public-shop hide/unhide/mark-sold/mark-available/publish/archive actions) use `listingMutationRatelimit` before ownership DB lookups so forged action posts cannot hammer listing state transitions. Seller broadcasts remain gated on `chargesEnabled && !vacationMode`, write only first-party media URLs, use a short pre-parse attempt limiter, consume the weekly send limiter only after validation plus DB cooldown checks, return cooldown dates as ISO `nextAvailableAt` for client-side local formatting, re-check the broadcast source and seller account/orderability state inside the deferred fanout callback before creating follower notifications/emails, and Sentry-capture non-blocking notification fanout failures with bounded IDs only.
- **Stripe account-version behavior**: `SellerProfilePrivate.stripeAccountVersion` is nullable because the diagnostics column was added after legacy Express-style test accounts already existed. Public and sellable code reads the mirror `SellerProfile.stripeAccountSupported`, never the private column. The accepted set is `stripeAccountVersion IN (null, "v2")`; `null` means a pre-diagnostics legacy account, not an unsupported account. Explicit unsupported strings such as `"v1"` should remain blocked. New accounts created through the v2 endpoint write `"v2"`. Do not tighten public or orderability filters to `"v2"` only, because that hides or blocks every pre-migration seller. Account deletion reads `stripeAccountVersion` and `stripeControllerType`, includes them in Stripe reject telemetry/manual reconciliation notes, and clears both fields during anonymization.
- **Stripe Connect route-local account-state behavior**: Connect create/status/login-link/dashboard routes must all call `ensureUserByClerkId()` (or equivalent) and pass `accountAccessErrorResponse()` before issuing account links, dashboard links, or status writes. Connect create and status routes also use fail-closed `stripeConnectRatelimit` before Stripe API calls; login-link and dashboard use the narrower `stripeLoginLinkRatelimit`. Login-link/dashboard link creation failures must return JSON 500s and route through `logServerError()` with `stripe_connect_login_link` / `stripe_connect_dashboard_link`, rather than throwing raw route errors or logging only to console. Connect create's existing-account `charges_enabled` refresh remains non-blocking so sellers can still receive an onboarding link, but refresh failures must emit sanitized telemetry (`stripe_connect_create_status_refresh`) with only bounded non-PII context such as account-version and prior local boolean state. Connect status refresh failures must emit `stripe_connect_status_refresh` with bounded account-version/prior-local-state context and return generic private 503 with stale local status plus `refreshUnavailable: true`, not provider text. Client components must pass returned Stripe navigation URLs through `safeStripeRedirectUrl()` and use `noopener,noreferrer` for new-tab dashboard links before assigning `window.location`/`window.open`. Do not rely only on middleware for Stripe dashboard-link surfaces.
- **Account deletion transaction behavior**: account deletion takes a short Redis `account-delete:${userId}` lock in the route before deleting the Clerk user, then after confirmed Clerk deletion writes a durable `AccountDeletionSideEffect` `LOCAL_ANONYMIZE` row before passing the already-held lock into local anonymization, Stripe connected-account rejection, and local redaction. This keeps double-clicks/Clerk webhook races from deleting the auth session first or rejecting the same Stripe account twice while avoiding a claimable local anonymization job when Clerk deletion fails. If Clerk deletion fails, the route must release the lock before returning 503. It uses `prisma.$transaction(..., { timeout: 30000, maxWait: 10000 })` for the local atomic deletion/redaction work, writes a retained `USER_ACCOUNT_DELETE` audit row with non-PII metadata before anonymizing the `User`, resets the retained user row to `role = USER` while keeping `banned = true` and `deletedAt` stamped, and explicitly sets `SellerProfile.chargesEnabled = false` plus `vacationMode = true` inside that transaction when Stripe connected-account rejection succeeds. After a confirmed Stripe rejection, anonymization also performs a small pre-transaction local `chargesEnabled = false`/`vacationMode = true` update and cache revalidation so a later large-transaction timeout does not leave the seller locally orderable until the retry cron runs. Before the large transaction, anonymization also best-effort cleans up active checkout stock reservations tied to the deleting buyer or seller profile: no-session rows can restore by reservation id, unpaid open Stripe sessions must be expired before restoration, unpaid expired sessions may restore, and paid/complete/unrecognized/unreachable sessions must be skipped or retried with Sentry evidence rather than blindly restoring stock. Inside the transaction, retained checkout reservation rows tied to the deleted account must scrub buyer/seller ids, raw checkout lock keys, and nested seller ids while preserving listing id/quantity data needed by later stale-reservation recovery. Seller deletion also removes derived seller metrics/rating summaries, removes commission interests, redacts seller-authored review replies, hides/private-scopes seller listings while replacing listing titles/descriptions and clearing tags/materials/SEO/media fields, scrubs MakerVerification narrative/portfolio/experience/reviewer/timestamp residue, clears seller private order notes, clears workshop gallery URLs and parallel `galleryAltTexts`, skips and scrubs every unsent `EmailOutbox` row for the deleted user's current or historical email keys (`PENDING`, `PROCESSING`, `FAILED`, and `DEAD`), deletes matching `EmailFailureCount` and `NewsletterSubscriber` rows, redacts account-linked `SupportRequest` contact/message/order/listing fields by stable user id plus current/historical email fallback while retaining status/SLA/closure-evidence process records, deletes `UserEmailAddress` history after using it for local scrubbing, removes account-owned `DirectUpload` lifecycle rows only after their owned media URLs have been queued as durable media-delete side effects, removes resolved report-note free text for reports involving the deleted account, and auto-resolves unresolved `UserReport` rows against the deleted account with a non-user system note. Buyer deletion and fulfilled-order PII pruning clear street/city/state/postal/country address snapshots plus tracking numbers, Shippo label URLs/IDs, gift notes, and seller notes while retaining non-PII order/tax/accounting rows; fulfilled-order PII pruning must skip `reviewNeeded` orders and active cases (`OPEN`, `IN_DISCUSSION`, `PENDING_CLOSE`, `UNDER_REVIEW`) so staff/case/reconciliation holds keep needed evidence. Notification, message, case-message text, support closure/error text, and audit metadata redaction handle two-character names only as bounded tokens so short names like "Li" are redacted without replacing embedded text inside unrelated words like "listing"; other participants' bodies are scanned only in direct messages sent to the deleted user or cases where the deleted user is buyer/seller. Outgoing block rows where the deleted user is `blockerId` are deleted; inbound block rows are retained for the other user's moderation controls. Stripe rejection, R2 media deletion, and audit-log redaction use durable `AccountDeletionSideEffect` rows with dedup keys and bounded retry state; the cron `/api/cron/account-deletion-side-effects` retries pending/failed rows and reclaims `PROCESSING` rows older than `ACCOUNT_DELETION_SIDE_EFFECT_STALE_PROCESSING_MS` every half hour. Audit redaction still scans after the transaction, but retry rows store already-redacted audit patches rather than raw account redaction needles; completed side-effect rows clear `payload`, and `DONE` side-effect rows are pruned after 90 days so deleted-user ids in `userId`/`dedupKey` do not persist indefinitely after recovery evidence is no longer needed. Audit redaction must scan and redact both `AdminAuditLog.metadata` and free-text `reason`. AdminAuditLog `adminId` may remain on retained administrative logs after an administrator account deletion so moderation/legal/undo records stay auditable; profile/contact metadata is anonymized or redacted, and the Privacy Policy must disclose this retention. R2 cleanup must collect media URLs inside the anonymization transaction, canonicalize them to object keys, and enqueue them through the claimed key-scoped database RPC so both the application and database bind the endpoint and Clerk-user key segment to the deleted user; markdown/blog/message content must not be able to delete another user's uploaded media by referencing its public URL. During the preparation overlap, the worker may process predecessor `{"url": ...}` jobs, but activation must reject any unfinished URL-form media job before it revokes the predecessor URL enqueue RPC. Message attachment media collection should use sender-owned messages only; receiver-side references are still protected by the first-party owner filter but should not be collected unnecessarily. Do not re-merge audit-log scans or R2 object deletion into the transaction, do not store raw redaction needles in retry payloads, and do not remove the explicit `chargesEnabled` writes even though Stripe webhooks also mirror capability state.
- **Account deletion seller-media authority behavior**: seller/profile/listing media discovery during local anonymization uses `grainline_seller_account_deletion_public_media_urls(text,bigint,uuid)`. The operation derives the user from the exact active `LOCAL_ANONYMIZE` claim through `grainline_account_deletion_claim_user`; it accepts no caller-selected user or seller id. It returns only the seller profile's public avatar/banner/workshop/gallery URLs and that seller's listing video/photo/original URLs. Ordinary runtime alone may execute it; PUBLIC and the isolated staff role may not. Keep the generation/token fence and claim-lease refresh when changing this path.
- **Account deletion RLS transaction override**: the older `prisma.$transaction` wording in the account-deletion transaction rule is superseded. The large atomic deletion/redaction unit now uses `withDbUserContext(userId, async (tx) => ..., { timeout: 30000, maxWait: 10000 })` as its outer transaction and keeps protected cleanup on the branded context client; do not nest another context transaction or expose/call `setDbUserContext` directly.
- **Account deletion privacy gate behavior**: `POST /api/account/delete` must remain a same-origin POST, require a fresh first-factor Clerk session through `reverificationErrorResponse(ACCOUNT_DELETION_REVERIFICATION)`, and require server-validated `{ confirmText: "DELETE" }` before rate limits, blockers, locks, Clerk deletion, or local anonymization. Client-only typed confirmation is UX only and must not be the sole destructive-action guard.
- **Account deletion redaction scope**: account deletion must treat user-authored `BlogPost.materialDisclosure` as exportable account data and scrub it when archiving deleted-account posts. Seller deletion must clear seller-owned retained-order fulfillment artifacts (`tracking*`, `shippo*`, label URL/carrier/tracking) after blockers prove the order is no longer operational. Retained `Order.reviewNote` free text for the deleted buyer or seller's orders must be redacted for deleted-account values because staff notes can quote contact, address, or account identifiers. Redaction needles must include seller contact/address/profile URL values that are cleared later (`shipFrom*`, social URLs, website, profile media URLs, etc.), and seller-linked `Case.description` rows that quote deleted-account values must be redacted just like related case messages.
- **Email suppression key behavior**: durable user/account email identity uses `normalizeEmailAddress()` only, and `UserEmailAddress` stores exact-normalized current/previous account emails captured by `ensureUserByClerkId()` plus a conservative migration backfill from current `User.email` and user-linked `EmailOutbox` recipients. `UserEmailAddress.currentSinceAt` is the current-email claim epoch; update it only when an address becomes current from a non-current/absent state, not on ordinary request-time refreshes. Suppression checks use `normalizeEmailSuppressionAddress()` / `emailSuppressionAddressKeys()`. Suppression is intentionally Gmail/Googlemail alias-insensitive by removing dots and plus tags for those domains only; do not apply that alias folding to durable account identity, order snapshots, support records, or audit identifiers. Suppression reads and one-click suppression clears must reverse-match legacy exact Gmail/Googlemail alias rows through folded SQL predicates, not only `email IN (exact, canonical)` checks. Account export/deletion must derive email-keyed local rows from current `User.email` plus `UserEmailAddress` history after excluding historical emails currently assigned to another non-deleted user and after excluding historical Gmail/Googlemail aliases whose expanded suppression key collides with another active user's exact or Gmail/Googlemail-suppressed address. Only then expand the retained account email set to suppression-key sets at `EmailSuppression`, `EmailOutbox`, legacy `EmailFailureCount` compatibility reads/deletes, and `NewsletterSubscriber` query/deletion boundaries. Clerk `user.created` should clear account-deletion suppressions for the same suppression-key set so intentional re-signup restores mailability without clearing unrelated bounce/complaint suppressions. Signed-in account notification preference opt-ins may clear only `EmailSuppressionReason.MANUAL` rows with `source = "one_click_unsubscribe"` for that user's suppression-key set; never clear bounce, complaint, or account-deletion suppressions from ordinary preference toggles. Account notification preference opt-ins must stamp `User.emailPreferenceOptInAt`; `/api/email/unsubscribe` must reject tokens issued before that later opt-in, before a later `UserEmailAddress.isCurrent` `currentSinceAt` claim for the same suppression-key set, and before a later newsletter confirmation, so Gmail/Googlemail aliases and recycled email addresses cannot replay old unsubscribe links after renewed consent. One-click unsubscribe and account deletion may create/update lower-priority manual suppression rows, but they must not overwrite existing `BOUNCE` or `COMPLAINT` provider suppressions; account deletion must skip only the specific hard-suppressed email keys, not the whole account-key set. Account deletion may replace one-click/manual suppression with `source = "account_deletion"` so intentional re-signup can clear the deletion row without clearing bounce/complaint rows. Central email sends use `isEmailDeliverySuppressed()` so one-click unsubscribe does not block transactional/order/account emails; hard delivery suppression is reserved for bounce, complaint, and account-deletion suppression rows. Newsletter signup may use `isEmailSuppressedForNewsletterSignup()` so public double opt-in can recover from one-click manual unsubscribe while still blocking bounce, complaint, account-deletion, and other manual suppressions. Admin direct email uses `isEmailDeliverySuppressed()` too: a one-click unsubscribe does not stop a staff message about an account.
- **Clerk welcome email behavior**: the Clerk `user.created` webhook reserves `welcomeEmailSentAt`, renders buyer/seller welcome emails, sends them directly with `sendRenderedEmail(..., { throwOnFailure: true })`, and enqueues idempotent `welcome-buyer:${user.id}` / `welcome-seller:${user.id}` outbox fallbacks if direct sends fail. Do not mark direct welcome email failures as handled without the outbox fallback.
- **Account deletion terminal UX behavior**: after `POST /api/account/delete` returns success, the client clears recently viewed state, signs out through Clerk, and redirects to public noindex `/account/deleted`. If Clerk deletion succeeded but local anonymization returns a 5xx with `clerkSessionDeleted: true`, the client treats the response as terminal and signs out to `/account/deleted?status=support` instead of letting the user retry with a dead session.
- **Account deletion route ordering**: `POST /api/account/delete` must not enqueue the route-level `LOCAL_ANONYMIZE` side-effect before `clerkClient().users.deleteUser()` succeeds. If Clerk deletion fails, release the Redis deletion lock and return a retryable private 503 without leaving a claimable local anonymization job. After Clerk deletion succeeds, enqueue the local recovery row before calling `anonymizeUserAccount(..., { lockAlreadyAcquired: true })`; the lower-level anonymization path still enqueues/dedupes its own local recovery row before Stripe rejection so post-Clerk local failures remain retryable. If the Clerk `user.deleted` webhook races the user-initiated deletion lock and `anonymizeUserAccountByClerkId()` returns `inProgress`, do not mark the Svix event processed; mark the local `ClerkWebhookEvent` failed/reclaimable and return 503 with `Retry-After` so provider retries and ops-health can see the unfinished local anonymization.
- **Clerk deletion confirmation**: a signed `user.deleted` payload is not sufficient authority for irreversible local anonymization. After Svix verification and event reservation, re-read the exact user from Clerk. Continue to `anonymizeUserAccountByClerkId()` only when Clerk returns its definitive not-found response. If Clerk still returns the user, emit privacy-safe hashed telemetry, leave the event failed/reclaimable, and return retryable 503 because Clerk's read can lag the delete; every other provider error also remains failed/retryable. Do not weaken this boundary even after the webhook signing-secret rotation is complete.
- **Account deletion blocker/refund behavior**: active or case-window buyer/seller orders block account deletion unless the order row proves a full refund with a non-pending `sellerRefundId` and `sellerRefundAmountCents >= itemsSubtotalCents + shippingAmountCents + giftWrappingPriceCents + taxAmountCents`. Partial refunds, pending refund locks, failed/canceled ledgers, or raw `OrderPaymentEvent` rows alone must not waive deletion blockers because order/shipping/case PII may still be needed. Clerk `user.deleted` webhooks are provider-side deletes, not proof that Grainline obligations cleared: `anonymizeUserAccountByClerkId()` must call `getAccountDeletionBlockers()` first, and when blockers remain it must defer local anonymization, mark the retained user blocked/non-orderable, disable seller orderability, invalidate account-state caches, create or refresh one open `DATA_REQUEST` support row for the required follow-up/closure evidence, and emit support-review telemetry instead of scrubbing local PII.
- **Terms acceptance behavior**: Terms/Privacy acceptance and 18+ attestation are enforced server-side from `User.termsAcceptedAt`, `User.termsVersion`, and `User.ageAttestedAt` through middleware. Do not rely on `/sign-up` form rendering, Clerk OAuth metadata, or Clerk-hosted legal UI; any signed-in account missing current durable DB acceptance must be routed to the full-page `/accept-terms` gate before account features are available. Clerk sign-in and sign-up completion URLs intentionally bounce through `/accept-terms?redirect_url=...`; do not restore a separate pre-Clerk Grainline clickwrap or direct post-auth redirects to `/`, `/browse`, `/dashboard`, `/account`, or `/messages`. Successful `POST /api/account/accept-terms` writes a retained `TERMS_ACCEPTED` user audit row with the accepted Terms version and acceptance timestamps, in one transaction with the update through `logUserAuditActionOrThrow()`.
- **Terms acceptance redirect behavior**: after `POST /api/account/accept-terms` succeeds, the client performs a full document navigation with `window.location.assign(redirectUrl)` so middleware and server components re-read durable DB acceptance on the next request. Avoid replacing this with a cached client-only transition.
- **Clerk OAuth callback behavior**: `/sign-in/[[...sign-in]]` and `/sign-up/[[...sign-up]]` use Clerk path routing (`routing="path"` with explicit `path`) because these are App Router catch-all pages. Do not switch them back to hash routing; OAuth callbacks should complete on the route path and then continue through the durable `/accept-terms?redirect_url=...` post-auth gate.
- **Signed-out route behavior**: middleware owns signed-out UX instead of relying on Clerk's default `auth.protect()` response. Non-public page requests without a session redirect to `/sign-in?redirect_url=...`; non-public API requests return JSON 401. `/cart` remains middleware-public because it renders the anonymous cart and sign-in merge prompt, while `/api/cart` still enforces signed-in account state for server cart data. `/accept-terms` remains middleware-public so the full-page gate can redirect signed-out users to sign-in without Clerk rewriting the page to 404.
- **Middleware account-state cache behavior**: middleware reads ban/deletion/Terms/age state through `getCachedAccountStateForMiddleware()` with a 60-second Redis TTL and a database fallback on Redis miss, parse failure, or Redis outage. Redis `null` means cache miss; cached missing users use the `{ exists: false }` sentinel so a cache miss can never be confused with "no local user." Invalidate this cache on every trusted write that changes middleware decisions: the dedicated terms-acceptance route, ban/unban, admin undo-ban, and account deletion. Clerk `unsafeMetadata` is end-user-writable and must never write or invalidate durable legal acceptance state. The dedicated terms update and its `TERMS_ACCEPTED` audit row are one transaction. Do not increase the TTL without reviewing ban/deletion propagation risk.
- **Seller onboarding summary behavior**: the final onboarding summary must keep a primary "Connect Stripe Payouts →" action visible whenever Stripe is not ready. It posts to `/api/stripe/connect/create` with `returnUrl: "/dashboard/onboarding?stripe_return=1"`; after Stripe returns, the wizard calls `/api/stripe/connect/status` to retrieve the connected account and persist `chargesEnabled` so the checkmark can update without a second Connect click. The dashboard completion button stays disabled until Stripe charges are enabled. The final summary headline is conditional: only show "Your shop is ready!" when Stripe is ready and `listingCount > 0`; incomplete sellers need step-level edit/finish/create controls plus a direct latest-listing edit link so saved drafts remain reachable.
- **Onboarding-incomplete dashboard access behavior**: onboarding-incomplete sellers (`onboardingComplete = false`) have read + draft access to `/dashboard`, `/dashboard/inventory`, `/dashboard/listings/new`, `/dashboard/listings/[id]/edit`, `/dashboard/seller`, `/dashboard/profile`, and `/dashboard/notifications`. Publish-state mutations (`createListing` publish path, `publishListingAction`, checkout routes, broadcast send) remain gated by `chargesEnabled`. Sales/analytics surfaces redirect or show setup empty-state until there is a paid-order context. Do not re-add the `!onboardingComplete` redirect from `/dashboard`.
- **Listing publish gating behavior**: disconnected sellers may save drafts, but the new-listing Publish button stays disabled until `chargesEnabled === true`; the server action still returns an inline `PUBLISH_REQUIRES_STRIPE_MESSAGE` instead of redirecting so rejected publish attempts do not clear the form. Do not reintroduce `/dashboard/listings/new?error=stripe` redirects for this guard.
- **Edit listing redirect behavior**: `updateListing` redirects based on the post-edit listing status, never blindly to `publicListingPath`. ACTIVE/SOLD/SOLD_OUT redirect to the public listing page; PENDING_REVIEW redirects to `/listing/[id]?preview=1` so the seller sees their listing in buyer-perspective preview (the edit page would block them via `editBlockReason` and the public path 404s); DRAFT/HIDDEN/REJECTED redirect to `/dashboard/listings/[id]/edit?saved=1`. The preview banner is status-aware — for PENDING_REVIEW it reads "Under review — your listing will go live once our team approves it. This is the buyer-facing preview"; otherwise it shows the generic "Preview mode — this is how your listing appears to buyers. It is not yet published" message.
- **Dashboard My Listings card link behavior**: card thumbnail/title links target `publicListingPath` for ACTIVE/SOLD/SOLD_OUT and `${publicListingPath}?preview=1` for DRAFT/HIDDEN/REJECTED/PENDING_REVIEW so the owner can click any current listing without hitting the public 404. Rows with `archivedAt != null` are excluded from Dashboard My Listings and the owner shop query.
- **Seller listing lifecycle — Hide vs Delete**: Hide is reversible and is allowed for ordinary and private custom listings; it preserves saves, subscriptions, media, and listing history. Delete is permanent and chooses its storage outcome inside one SERIALIZABLE transaction. `grainline_listing_delete_reference_state(text,text)` is the narrow owner-bound authority for classifying `OrderItem`, `Review`, `Conversation`, `Message`, and active checkout-reservation references because the application runtime cannot directly inspect all of those FORCE-RLS tables. An active `RESERVED` or `SESSION_CREATED` checkout blocks deletion until it completes or expires so a seller cannot invalidate an in-flight buyer payment. A listing with no retained reference or custom-order conversation is hard-deleted after all current photo/video URLs are verified in the DirectUpload ledger; the existing Listing delete trigger releases those references for R2 cleanup. A listing with retained historical data is instead marked `archivedAt`, hidden/private, removed from carts/saves/back-in-stock subscriptions, and excluded from seller lists and listing-detail routes. The archive path keeps listing media because retained order snapshots may still reference those URLs. The legacy backfill must exclude any current non-undone staff `HOLD_LISTING` audit row, because staff holds are moderation state and remain undoable. Every locked edit witness must include `archivedAt` so a stale edit cannot revive or mutate a deleted listing. There is no restore-to-draft or copy-listing path.
- **AI alt-text backfill helper**: `src/lib/photoAltTextBackfill.ts` exports `backfillEmptyAltTexts(listingId, altTexts)` and the pure planner `planPhotoAltTextBackfill()`. It writes to photos with empty `altText` only — never overwrites seller-provided alt text — and pairs `altTexts[i]` with `photos[i]` in `sortOrder` ascending. Generated text is sanitized and capped before persistence. Failures are non-fatal and logged in non-production. Every server path that calls `reviewListingWithAI` must call this helper to backfill. Currently wired on `dashboard/listings/new/page.tsx createListing`, `dashboard/listings/custom/page.tsx createCustomListing`, `seller/[id]/shop/actions.ts publishListingAction`, and `dashboard/listings/[id]/edit/page.tsx updateListing`.
- **Active listing edit photo behavior**: edit-listing photos are staged inside `EditPhotoGrid` and submitted as `photoManifestJson` with the main listing form. Upload, reorder, delete, re-crop, and alt-text edits must not create/update/delete `Photo` rows until the seller presses Save. `updateListing` persists the full manifest, then reviews the current text, price, variants, and saved photo set, backfills missing alt text from that Save-time AI result, and redirects based on the post-save status. Save-time ACTIVE listing status follow-up mutations must keep `sellerId: listing.sellerId` in their final `updateMany` predicates. Existing-photo `updateMany` calls must check `count`; if a photo row disappeared concurrently, return a refresh error and best-effort delete newly uploaded R2 URLs so staged recrops/additions do not leak objects. `POST /api/listings/[id]/photos` is disabled with HTTP 410 to preserve this boundary.
- **Listing photo upload-time crop behavior**: `PhotoManager` (new listing) and `EditPhotoGrid` (edit listing) intentionally do NOT pass `cropAspect` to the initial `R2UploadButton` — uploaded listing photos preserve their original aspect ratio so the lightbox can show the full image (`max-w-full max-h-[85vh] object-contain`). Cards (`ListingCard.tsx`) display via `aspect-[4/5] object-cover` so the grid layout stays consistent; the listing detail main photo (`ListingGallery.tsx`) uses `LISTING_GALLERY_FRAME_HEIGHT` with `object-contain` (#1725). Sellers who want explicit thumbnail framing can use the `ImageRecropButton` "Re-crop" affordance in `PhotoManager` and `EditPhotoGrid`, which keeps `cropAspect={4/5}` and replaces the staged/displayed URL while preserving `Photo.originalUrl` for future re-crops. Banner, avatar, and workshop uploads keep their force-crop behavior because for those surfaces the thumbnail IS the only view.
- **Header layout behavior**: header `<nav>` uses `max-w-[1600px]` matching the body content width — not the previous `max-w-6xl` — so the header has the same visual reach as the page below. The search bar wrapper uses `min-w-[220px] max-w-[640px] flex-1` so it grows fluidly between the logo and right-side nav up to a strong desktop presence.
- **Header icon button hover behavior**: every icon-only `<button>` or `<Link>` in the desktop header uses the same hover affordance — `relative inline-flex h-10 w-10 items-center justify-center rounded-full text-neutral-900 hover:bg-black/10`. Applies to the message envelope (signed-in `MessageIconLink` and signed-out fallback), the cart `ShoppingBag`, and `NotificationBell`. Notification/cart badges position on the icon edge inside the 40px hover circle. Do not let icon-only header controls drift away from this pattern.
- **ImageCropModal portal behavior**: `ImageCropModal` renders through `createPortal(modal, document.body)` after a client-mount guard so any pointer/drag interaction inside the modal (zoom slider, image pan) does not bubble into draggable ancestors. The modal opens above any `<li draggable>` photo card in `PhotoManager` and `EditPhotoGrid` without dragging the card around. It must remain a real modal dialog (`role="dialog"`, `aria-modal`, labelled title, Escape close, focus trap, focus return, and body scroll lock through `useDialogFocus`/`useBodyScrollLock`). Do not move the modal back to inline rendering.
- **EditPhotoGrid staged-manifest behavior**: `EditPhotoGrid` keeps `photos` and `altTexts` in local state for optimistic interactions, writes `photoManifestJson` as a hidden field inside the edit form, and syncs with the `initialPhotos` prop via a `useEffect` keyed on `${id}:${url}` per photo. Alt-text merge keeps in-progress local edits per existing photo id. Do not reintroduce immediate server actions for reorder/delete/re-crop/alt text; these changes must commit only through the parent listing Save action. Photo cards are keyed by photo, never by position, so a move glides instead of remounting.
- **Message stream fallback behavior**: `ThreadMessages` opens an `EventSource` for live updates and falls back to 3-second polling on stream error. Stream errors are noisy (visibility change, network blips, idle drops), so `es.onerror` does NOT call `setStreamError` — polling carries messages silently. Only TERMINAL polling failures (401/403/429) surface the user-visible warning via `messageStreamStatusMessage(res.status)`. Do not re-add the SSE-error warning, it fires too often and confuses users when polling is working fine.
- **Message thread + cart empty-state behavior**: `ThreadMessages` renders a centered `MessageCircle`-on-amber-50 empty state ("Start the conversation" / "Say hi to {name}") when `msgs.length === 0`. Cart loading uses `CartLoadingSkeleton` (animate-pulse) instead of plain "Loading…" text; cart empty state uses `CartEmptyState` — a `card-section` with `ShoppingBag`-on-amber-50, primary "Browse the workshop" CTA, plus the secondary Sign in CTA when not signed in. Same pattern should be used for any future empty-state surface — neutral container with iconic visual + headline + supporting copy + clear CTA.
- **Edit-page Publish behavior**: the listing edit form exposes a Publish button alongside Save changes for DRAFT, HIDDEN, and REJECTED listings. Both submit the same `<ActionForm>` to `updateListing`; the Publish button posts `publish=true`. After the standard save (and any ACTIVE re-review), `updateListing` re-reads the current listing status and calls `publishListingAction(listingId)` only when the status is still publishable (DRAFT/HIDDEN/REJECTED). Publish failures from `publishListingAction` propagate as `{ ok: false, error }` and `preserveOnError` keeps the edit form populated. The Publish button is disabled when `chargesEnabled` is false; the server still defends in depth via `publishListingAction`'s own `chargesEnabled` check.
- **Dashboard My Listings publish surface**: dashboard cards for DRAFT listings render `<ResubmitButton listingId={l.id} label="Publish" />`; HIDDEN cards render `<ResubmitButton ... label="Unhide" />`; REJECTED cards render `<ResubmitButton ... label="Resubmit" />`. All three flow through `publishListingAction`. PENDING_REVIEW and ACTIVE/SOLD/SOLD_OUT do not get a publish surface from the dashboard cards. Dashboard card photos use `aspect-[4/5]` portrait to match the site-wide listing photo standard from commit 11dd300.
- **AI alt-text backfill consistency**: every server path that runs `reviewListingWithAI` must backfill empty `Photo.altText` with `aiResult.altTexts` through `backfillEmptyAltTexts()`. Currently wired on `createListing` (`dashboard/listings/new/page.tsx`), `createCustomListing` (`dashboard/listings/custom/page.tsx`), `publishListingAction` (`seller/[id]/shop/actions.ts`), and `updateListing` (`dashboard/listings/[id]/edit/page.tsx`). When future paths add `reviewListingWithAI`, call the shared helper there too. The admin approve route does not run AI and therefore does not need the backfill.
- **Blog publish gating behavior**: seller blog posts are content/marketing and are intentionally not gated by Stripe/`chargesEnabled`; a disconnected seller may draft or publish a blog post. Non-staff authors must still have a real `SellerProfile` before creating maker-authored posts, and maker posts must write `sellerProfileId` so public visibility, comments, saves, and feed surfaces can apply seller/profile safety filters. Blog create/edit/delete server actions must also check suspended/deleted account state inside the action rather than relying only on page render or middleware. Blog edit writes must use an `id` + `authorId` + current `status`/`updatedAt` `updateMany` guard before follower fanout, so stale edit tabs cannot overwrite a newer status transition.
- **Shop profile canonical fields**: `/dashboard/profile` is canonical for public identity/profile content: display name, tagline, bio, story, avatar/banner/workshop image, workshop gallery, social links, public policies, custom-order availability, gift wrap, FAQs, and featured listings. `/dashboard/seller` is operational: payouts, vacation mode, city/state map location, pickup, shipping/tax, ship-from, package defaults, notification preferences, and broadcasts. Do not re-add display name, bio, or workshop gallery editing to `/dashboard/seller`.
- **Image upload error UX behavior**: all upload validation should use `uploadRules.ts` so client and server agree on max size, max count, allowed types, labels, and error copy. Client-side prevalidation runs before network upload so users are not waiting on multi-MB files that will be rejected. User-facing errors should include the actual file size and endpoint limit when size is the problem, and should spell out allowed formats when type is the problem. All uploader components must wire `onUploadError` to `emitToast(e.message, "error")` or render `R2UploadButton`'s inline error; do not swallow upload errors.
- **Private message images (live 2026-12-12)**: new message images go to the private R2 bucket, not the public one. Migration `20261208010000_prepare_private_message_attachments` was applied by protected run `48942981374` (exact main `b535f81b5`), after the direct-message email repair run `48938249611`. `MESSAGE_PRIVATE_ATTACHMENTS_ENABLED=true` is set in Vercel Production and also gates the CSP image origin at build time, so changing it needs a redeploy. Rollback is turning the flag off and redeploying; the database functions stay. Participants read an image through a 60-second signed redirect with `Cache-Control: private, no-store`; non-participants get 404 and signed-out callers 401. PDFs are still unsupported in messages. Older public-bucket attachments keep rendering through the legacy path.
- **Usability read projections (live 2026-12-12)**: migration `20261212010000_prepare_usability_read_projections`, applied by protected run `49001371426` (exact main `1e2e55a02`, CI `48996506016`; Production grant audit passed) and served by deployment `dpl_FW9XJRsvGYwSBF48nFsuaGcD2YK2`, replaces only the staff Case queue body (seller label is the shop name, then account name, then email; same signature and row shape) and adds `grainline_order_seller_group_counts`, `grainline_order_seller_group_page` (To ship / Sent / Done / All plus the ship-by deadline), the owner-only `grainline_order_seller_list_group`, and the SECURITY INVOKER `grainline_notification_filtered_page`. An Order counts as Done when it is delivered or picked up, or when one recorded refund covers its whole total; partly refunded orders stay under To ship. The seller Orders page and Notifications page fall back to their predecessor reads when `isMissingDatabaseFunction()` (`src/lib/databaseErrors.ts`) sees PostgreSQL 42883, so the app can never break before the release. Notification money text is reformatted only at display time by `presentNotificationText()`; stored text, email and exports are unchanged. Release only through `usability-read-projections-production.yml`, which holds the same four unrelated pending migrations as the private-message release.
- **UI contracts from Drew's 2026-12-12 feedback**: (1) See "iOS Safari toolbar rule" below. Bottom bars float (`inset-x-[6vw] bottom-[calc(0.75rem+env(safe-area-inset-bottom))]`, rounded) and are `invisible` when hidden. (2) `BlockReportButton` has no covering click layer, so its trigger receives the second press; `useOutsidePress` closes it. Use `appearance="button"` beside pill buttons. (3) `ThreadMessages` follows content growth with a `ResizeObserver` while the reader is at the bottom. Opening timers and same-thread refreshes must respect reader scrollback. Use “Sent” only for the viewer’s newest saved outgoing message outside staff review. Keep the draft on uncertainty and ask the sender to check the thread before retrying. Keep `ActionForm` locked through pending controlled-input edits even when `useFormStatus` clears early. Let Next navigation signals propagate. (4) Footer pages use `PublicPageHeader`, `max-w-4xl`, `font-display text-2xl font-medium` section headings and 16px body text; write `prose-a:hover:`, never `hover:prose-a:`. (5) Clerk popups are excluded from the base button rules by `:not([class*="cl-"])`. (6) Copy: avoid leaning on "real" and "maker"; say seller or shop where it reads better.
- **iOS Safari toolbar rule (2026-12-12, from WebKit `LocalFrameView::fixedContainerEdges` and `Page::updateFixedContainerEdges`)**: Safari hit-tests the middle of the bottom edge and walks up the hit element's ancestors for a `fixed`/`sticky` one. Invisible layers (no background, no children) are skipped and the walk continues to their pinned ancestor; anything 90% of the viewport width or wider counts. It then paints a solid strip behind its toolbar and REMEMBERS that element: the strip stays until the element is removed, `display:none` or `visibility:hidden`, even after it stops touching the edge. So: (a) never add a `fixed inset-0` click-catcher, use `src/hooks/useOutsidePress.ts` (a transparent layer inside the header once made the header itself the remembered element, so one menu open turned the toolbar solid on every later page); (b) floating bottom bars stay under 90% wide and never slide through the edge; (c) a full-width sticky bar that starts below the fold is pinned only once it nears the top (`SectionTabs`); (d) sheets opened on demand are fine because closing unmounts them. `tests/outside-press.test.mjs` guards (a) and (c).
- **Map page**: `MakersMapExplorer` keeps `AllSellersMap` and a list of shop cards in step through `onVisiblePointsChange` (every shop in view, clustered ones included, nearest the middle first). Cards load `/api/seller/[id]/map-card` only once on screen. Do not bring back a plain list of names.
- **City pages**: `cityLocationFilter()` (`src/lib/cityCatalog.ts`) defaults to the larger of stored and nearby results for major cities. Those sets can overlap only partially. Leave `CITY_CATALOG_UNION_ENABLED` off until the [catalog correction](docs/deferred-launch-backlog.md#december-13-city-catalog-acceptance) is installed and verified. Suburbs borrow nearby pieces only if this viewer sees no tagged ones. Browse and footer share the signed-out directory in `cityDirectory.ts`. An existing city never 404s for being empty.
- **Icons**: `Commission` (square with pencil) is the Commission Room everywhere; `CustomWork` (carpenter's square) is a custom order asked of one shop; `BookOpen` is the blog.
- **Badges**: Guild and Founding Maker explanations share `BadgePopover`. **Destructive actions** in buyer flows are red (`text-red-700`), including Remove in the cart.
- **Optional Vercel page counts** run only through `src/components/SiteAnalytics.tsx`. Keep `NEXT_PUBLIC_SITE_ANALYTICS_ENABLED` off pending the [privacy and hosted verification gates](docs/analytics-review-20261212.md). Enabling a build alone does not opt in a browser. Enforce the exact public URL allowlist, current saved permission, browser GPC and referrer checks on mount and send. Update the Privacy draft, `docs/checkout-script-inventory.md` and the analytics tests together. Keep unrelated listing activity and essential storage distinct. Do not change the middleware fingerprint or add Speed Insights for this feature.
- **Message attachment upload behavior**: message attachments use the `messageAny` endpoint for images and PDFs only. Do not allow MP4/MOV on `messageAny` or `messageFile`; listing videos belong on the seller-only `listingVideo` endpoint. The message composer copy, picker accept list, `uploadRules.ts`, and server presign validation should stay aligned. Message file bodies parsed on read must also require `isR2PublicUrl()` by default and sanitize/cap name/type metadata through the shared text sanitizer so legacy or malformed rows cannot render arbitrary external URLs.
- **Commission reference-image upload behavior**: `/commission/new` uses the non-seller `messageImage` endpoint for reference photos, and `/api/commission` validates submitted reference URLs with `filterFirstPartyMediaUrlsForUser(..., ["messageImage"])`. Do not switch commission references back to `listingImage`; that endpoint is seller-only and breaks buyer commission requests.
- **Image upload crop UX behavior**: `bannerImage` uploads from `ProfileBannerUploader` use a 3:1 crop and the public seller banner displays at 3:1 from the `sm` breakpoint up (`h-56` fallback on mobile). `ProfileAvatarUploader` uses a 1:1 crop. Listing photos preserve their original upload aspect on the initial upload path (`PhotoManager`, `EditPhotoGrid`, and related R2 upload buttons do not force `cropAspect`) so the lightbox can show the full image; listing cards, management previews and browse/home listing tiles display those photos with `aspect-[4/5] object-cover`, while the listing detail gallery uses `LISTING_GALLERY_FRAME_HEIGHT` with `object-contain` (#1725). Sellers who want explicit thumbnail framing use the 4:5 `ImageRecropButton` flow. Workshop photo and workshop gallery uploads use 3:2 crops and 3:2 public/profile previews. `ImageCropModal` exports a JPEG with max 2400px long edge through `canvas.toBlob(..., 0.95)` and then uploads through the existing R2 pipeline. Message/chat uploads skip the crop step to avoid extra friction. `ImageCropModal` must reset processing/zoom/offset/naturalSize/error when the `file` prop changes so multi-file listing-photo batches cannot get stuck after the first crop.
- **Image recrop behavior**: existing banner, avatar, workshop, gallery, new-listing photos, and edit-listing photos expose "Adjust crop" / "Re-crop" controls through `ImageRecropButton`. Profile recrops update the form's hidden URL and still require the profile form save. New-listing recrops update hidden `imageUrlsJson` before submit. Edit-listing recrops update `photoManifestJson` and are saved only when the parent listing form is saved; if the listing is active, that save goes through the existing AI review/PENDING_REVIEW flow because the image bytes changed.
- **Workshop gallery behavior**: `GalleryUploader` supports upload, crop adjust, remove, alt text per item, and reordering through the shared photo sorter (see **Photo sorting**). Alt text persists as `SellerProfile.galleryAltTexts String[]` parallel to `galleryImageUrls`; `galleryAltTexts[i]` describes `galleryImageUrls[i]`. Public `SellerGallery` uses these strings as image `alt` attributes for accessibility and SEO, but alt text is not rendered as visible buyer-facing copy.
- **Single-slot upload behavior**: single-image surfaces (`ProfileBannerUploader`, `ProfileAvatarUploader`, `ProfileWorkshopUploader`, `BlogPostForm` cover, and `ImageUploadField`) pass `allowMultiple={false}` even when they reuse a multi-capable endpoint such as `galleryImage`; do not rely only on endpoint heuristics for single-slot UI.
- **Avatar visibility behavior**: prefer the cream-cutout treatment — thick rings/borders that MATCH the surface behind the avatar (`ring-4 ring-[#F7F5F0]` on page bg, `border-[3px] border-[#F7F5F0]`/`border-[#EFEAE0]` on cream cards). Hairline rings on content avatars are rejected (see "Avatar rings" above); the header avatar trigger button is the sole hairline exception. Do not use white rings/borders for avatar boundaries on white cards. The legacy `style={{ borderRadius: "9999px" }}` inline workaround on avatar trigger buttons is no longer required — see "Global button border-radius behavior" below.
- **Global button border-radius behavior**: the global `button { border-radius: 0.375rem }` rule in `globals.css` is wrapped in `@layer base` so Tailwind utilities in `@layer utilities` (`.rounded-full`, `.rounded-lg`, `.rounded-none`, etc.) win on `<button>` elements without needing inline-style hacks. Do not move the rule back out of `@layer base`. New code that needs a non-default radius on a button should just use the Tailwind utility (`className="rounded-full"`); legacy inline `style={{ borderRadius }}` overrides in `UserAvatarMenu`, `SearchBar`, etc. are kept for now but can be cleaned up incrementally.
- **Variant editor MADE_TO_ORDER behavior**: `ListingTypeVariantSection` owns shared listing-type state for `ListingTypeFields` and `VariantEditor`. When the listing is `MADE_TO_ORDER`, `VariantEditor` hides per-option "In stock" checkboxes and serializes `inStock: true` for all options. In-stock listings keep per-option stock toggles.
- **Variant price input behavior**: variant price adjustments keep raw text drafts while focused and parse/format to cents on blur or submit. Do not reintroduce `.toFixed(2)` formatting on every keystroke because it causes cursor jumps and dropped digits.
- **Listing form Enter/error behavior**: listing create/edit forms pass `preventEnterSubmit preserveOnError` to `ActionForm`. Enter in text/number inputs must not publish/save; textareas still accept Enter. On server validation errors, `ActionForm` restores submitted field values so user work is not cleared.
- **Address and seller-location search behavior**: checkout shipping and seller ship-from fields use the shared address autocomplete/dropdown. The seller workshop map uses a separate authenticated, explicit-submit locality search that accepts only `City, ST`, a US state name, or ZIP; it must never send a street address, free-form place, dragged pin or precise coordinates to public Nominatim. Keep all Nominatim use globally throttled and country-scoped to US, keep state-code normalization through `usStates.ts`, and never fall back to county, suburb, neighbourhood, city district, hamlet, or parsed `display_name` chunks as the city. City extraction intentionally uses official city-like locality fields only (`city -> town -> village -> municipality`). If no trustworthy city can be found, leave city blank so the user can correct it; writing a neighborhood into checkout/shipping city is worse than requiring a manual city entry. Suggestion labels may use a stripped `display_name` fallback for display only, but that fallback must not populate `city`. After a suggestion is selected, the search field clears and the destination address fields show the chosen address. If Nominatim returns no match, the dropdown must show a short "add city or ZIP" hint instead of silently closing.
- **Address-field normalization behavior**: account saved shipping addresses, seller ship-from addresses, checkout shipping payloads, and shipping quote destination fields must pass through `src/lib/addressFields.ts` before persistence, Stripe metadata, Shippo quote requests, or label-purchase reuse. Address/name/phone fields are single-line only: collapse `\r`, `\n`, `\u0085`, `\u2028`, and `\u2029` to spaces, collapse repeated whitespace, bound the field, and reject required checkout address fields if normalization empties them. Do not call plain `sanitizeText()` directly for shipping or ship-from address lines. Buyer-facing Shippo quote calls must not send recipient name or street lines; they send city/state/postal/country plus a quote-only placeholder street and return `quote-only:` rate IDs. Seller label purchase must re-quote quote-only IDs with the saved full order recipient name/address before buying a label.
- **Form accessibility behavior**: variant choices render as accessible radio groups (`role="radiogroup"` plus `role="radio"`, `aria-checked`, and arrow/Home/End keyboard support). Checkout address and case-opening validation errors must be tied to their controls with `aria-invalid`, `aria-describedby`, stable error IDs, and `role="alert"` so screen readers receive the same error state sighted users see. Browse desktop/mobile filter controls need visible labels tied to inputs with `htmlFor`/`id` or semantic `fieldset`/`legend`, and geolocation failures should be announced with `role="alert"` on both filter surfaces. Data tables must include a `<caption>` (visually hidden is fine for admin/compact tables) and every header cell must declare `scope="col"` or `scope="row"`; do not add bare `<th>` cells.
- **Mobile gallery swipe behavior**: `ListingGallery` main photo and lightbox keep visible previous/next controls and attach native `touchmove` listeners with `{ passive: false }` for horizontal gesture locking. Once horizontal movement exceeds 10px and dominates vertical movement, the gesture is locked to the gallery and page scroll is suppressed for the rest of that touch. Do not rely on `touch-pan-y` alone for mobile photo swipes.
- **Mobile listing detail constraints**: listing detail keeps `min-w-0` on grid columns, `overflow-x-hidden` on the main/purchase-panel wrappers, flex-wrap on variant rows, and `max-w-full whitespace-normal break-words` on variant chips so long options or image controls cannot widen the mobile viewport.
- **Seller onboarding entry behavior**: `/become-a-maker` is the public discovery route for seller onboarding. Signed-out users redirect to `/sign-up?redirect_url=/dashboard`; signed-in users redirect to `/dashboard`, where `ensureSeller()` creates/loads the seller profile and sends incomplete sellers to onboarding. Keep the footer link, desktop avatar-menu "Start Selling", mobile drawer "Start Selling", and non-seller `/account` CTA visible so seller onboarding is not only discoverable by manually typing `/dashboard`.
- **Onboarding visual behavior**: `/dashboard/onboarding` uses the site warm page background, `card-section` surfaces, `font-display` headings, rounded-md action controls, and a visible final-summary Stripe reconnect CTA. Keep future wizard edits aligned with the Grainline design tokens instead of falling back to generic gray hard-corner panels.
- **Site background behavior**: every page inherits `bg-[#F7F5F0]` warm cream from the `<body>` element in `src/app/layout.tsx` AND from the `html, body { background: #F7F5F0 }` base rule in `globals.css`. The body is `flex flex-col min-h-[100dvh]` and the `<div id="main-content">` is `flex-1` so the footer always sticks to the bottom of the viewport even when page content is short — don't break this flex chain by adding intermediate wrappers without `flex-1`. Do not override the page bg to `bg-white` on `<main>` elements; cards and `card-section` panels already provide the white surface where needed. **Never** put an unlayered `html, body { background: ... }` rule in `globals.css` — unlayered CSS beats Tailwind's `@layer utilities` and silently overrides every `<body className="bg-...">` class. The current rule is wrapped in `@layer base` precisely to avoid that trap; if you change the default page bg, change it there.
- **Warm color palette behavior**: site chrome uses two cream tones plus espresso — body cream `#F7F5F0`, darker accent `#EFEAE0` (`.section-warm`) for inset panels/strips that sit one step darker than body, and espresso `#2C1F1A` (hover `#3A2A24`) for primary action buttons and brand moments. The former chrome green `#3F5D3A` and related green-family hexes were removed from site chrome on 2026-07-10 and are guarded by `tests/chrome-color-guardrails.test.mjs`; GuildBadge wreath artwork and semantic Tailwind `green-*` status colors remain intentionally exempt. Header and footer are cream (`#F7F5F0` header without a bottom divider; `#EFEAE0` footer with `border-t border-stone-200/60`) with neutral text and the espresso logo rendered unmodified, with no invert filters. Header icon buttons use `text-neutral-900 hover:bg-black/10 rounded-full`. Do not promote `#EFEAE0` to body bg — it is the section accent only. Do not reintroduce green chrome tones; pick from `#F7F5F0`, `#EFEAE0`, `#2C1F1A`, or the existing amber-50 / amber-100 utilities.
- **Focus indicator behavior**: the global `:focus-visible` outline + amber box-shadow rules live inside `@layer base` in `globals.css` **without** `!important`. Per-component focus utilities (`focus-visible:outline-none`, `focus-visible:shadow-none`, `focus-within:ring-*`) win because Tailwind utilities are in a later layer. When an input lives inside a rounded pill/round container (e.g. `SearchBar`, messages search input, `TagsInput`), put `field-shell` on the container (see **Field focus standard**) and add `focus-visible:outline-none focus-visible:shadow-none` to the inner input so the visible ring follows the container's border-radius instead of drawing a rectangle inside a pill.
- **FavoriteButton hover affordance**: keep the button itself as a fixed 44×44 accessible target (`h-11 w-11`) anchored at the photo corner. The visible circle is a separate centered 36×36 span (`h-9 w-9`) so it has breathing room against the image edges without shrinking the tap target. Do not move that circle back onto the full button or replace the fixed target with padding-based sizing. `SaveBlogButton` remains a separate control with its own compact treatment.
- **Seller order-availability behavior**: `SellerProfile.acceptingNewOrders === false` is a hard server-side purchase blocker, not just a badge. Cart add, buy-now checkout, seller cart checkout, shipping quotes, and custom-order requests should call `sellerOrderBlockReason()` / `sellerOrderBlockMessage()` before mutating cart state, requesting Shippo rates, or creating Stripe sessions. Listing detail should hide purchase controls when the same state says the seller is blocked.
- **Cart add concurrency behavior**: signed-in cart creation uses `cart.upsert`, then `/api/cart/add` locks the buyer's `Cart` row inside a transaction (`SELECT ... FOR UPDATE`) before re-reading cart caps and creating/incrementing `CartItem` rows. Existing cart item quantity increments use an `updateMany` guard against the 99-item cap. Do not reintroduce find-then-create cart creation, read-then-increment quantity checks, or cart-wide cap checks that run only outside the transaction lock.
- **Admin case resolution behavior**: staff case resolution must write the terminal case state with an atomic unresolved-case precondition and return 409 on stale resolution attempts. Full case refunds store the computed order refund amount in `Case.refundAmountCents`; do not persist the nullable full-refund form input.
- **Public blog visibility behavior**: public blog page, detail, API list, comments, saves, sitemap, tag cloud, and suggestions should use `publicBlogPostWhere()`, which filters on the database-maintained `authorAccountActive` and `authorSellerPubliclyOrderable` mirror columns. Raw SQL mirrors those columns and never joins `SellerProfile`. Published posts attached to suspended/deleted/vacation/disconnected seller profiles are not public, and public helpers require `publishedAt <= now` so manually future-dated posts cannot leak before their timestamp.
- **Public listing detail behavior**: `publicListingWhere()` remains ACTIVE-only for browse/sellable surfaces. `publicListingDetailWhere()` also admits public SOLD_OUT rows; listing detail (`canViewListingDetail()`), stock notifications and saved listings (their fixed operations) apply the same rule, so public SOLD_OUT in-stock listings can show an out-of-stock page and notify-me UI without becoming buyable.
- **Public capped-query behavior**: public marketplace caps and paged surfaces must have a unique final ordering key before `take`, `LIMIT`, `skip`, or `OFFSET` (`id` is the usual final tie-breaker; use ascending only when preserving oldest-first discussion order). Clamp requested pages after counting and before fetching/rendering instead of letting out-of-range pages reach Prisma/raw SQL or 404 inconsistently. Curated ID arrays such as featured listings should fetch all eligible IDs, then map back to the curated order and slice after ordering; do not `take` an arbitrary subset before order restoration. Blog detail comments share the 100/50/25 top/reply/nested caps in `blogCommentLimits.ts`, and `ReviewsSection` keeps public listing reviews bounded/ordered in the database instead of loading every review and sorting in JS.
- **Public analytics tracking behavior**: listing view/click routes must guard counter writes with `publicListingWhere()` and skip tracking cookies plus daily aggregate rows when the listing is not currently public.
- **Visible vs sellable seller behavior**: a visible seller can be publicly viewed and followed (`chargesEnabled` plus active user, vacation allowed). A sellable seller also has `vacationMode: false`, which `Listing.sellerPubliclyOrderable` mirrors. The fixed operations in `sellerFollowAccess.ts` and `sellerProfilePublicAccess.ts` own these predicates for follow, account following and seller-profile view tracking; DELETE may still clean up stale follow rows by id.
- **Seller profile view behavior**: seller profile views are tracked by the client `SellerProfileViewTracker` calling public `/api/seller/[id]/view`. Do not reintroduce server-render mutations; the endpoint skips owners, likely bots, non-visible sellers, and recent duplicate views before incrementing.
- **Seller owner account-summary behavior**: `/api/me`, `/account`, and `/account/settings` use `sellerOwnerAccountSummary()` rather than reading `SellerProfile` directly. Its database operation derives the owner from transaction-local `app.user_id`, rejects missing/banned/deleted context, and returns only profile id, avatar and active-listing count.
- **Seller owner core behavior**: seller analytics, seller broadcast, seller-only upload gates, and seller sales list/detail setup gates use `sellerOwnerCore()` rather than reading `SellerProfile` directly. Its database operation derives the owner from transaction-local `app.user_id`, rejects missing/banned/deleted context, and returns only profile id, display name, UTC-normalized creation time, charges-enabled state and vacation state.
- **Seller owner blog-editor behavior**: dashboard blog create/edit surfaces use `sellerOwnerBlogEditor()` rather than reading `SellerProfile` directly. Its database operation derives the owner from transaction-local `app.user_id`, rejects missing/banned/deleted context, and returns only profile id plus active listing ids/titles in stable editor order. A seller with zero active listings remains distinct from an account without a seller profile, and staff may still author without one.
- **Seller owner listing-review behavior**: new and custom listing creation use `sellerOwnerListingReview()` for the post-create moderation inputs rather than reading `SellerProfile` directly. Its database operation derives the owner from transaction-local `app.user_id`, rejects missing/banned/deleted context, and returns only profile id, display name and the total count of all seller listings. The count deliberately includes every listing status to preserve the predecessor `_count.listings` behavior.
- **Seller owner listing-metro behavior**: post-create listing metro assignment uses `sellerOwnerListingMetroSource()`. Its database operation derives the active owner from transaction-local `app.user_id`, binds the caller's expected seller profile id, and returns only that id plus the exact coordinate pair to the server-side metro mapper. Never reuse this operation for public maps or send its exact coordinates to the browser.
- **Seller owner listing-publish-review behavior**: seller-initiated listing publish/reactivation uses `sellerOwnerListingPublishReview()` rather than separate direct readiness and moderation-count reads. Its database operation derives the active owner, binds the expected seller profile id, and returns only display name, charges/vacation gates and the count of `ACTIVE`, `SOLD` and `SOLD_OUT` listings. Do not substitute the all-status create-listing count; the predecessor publish flow deliberately used this narrower history.
- **Seller owner listing-edit behavior**: listing edit ownership and readiness reuse `sellerOwnerCore()` and scope Listing reads directly to its returned seller profile id; edit-time AI re-review reuses `sellerOwnerListingReview()` for the predecessor all-status listing count. Do not restore SellerProfile relation filters or projections in this page. Upload persistence and stock mutation actor ids come from the already-gated account actor, while seller ids come from the owner authority.
- **Seller owner dashboard behavior**: the workshop dashboard uses `sellerOwnerDashboardState()` for Guild, vacation-return and payout-readiness presentation. Its listing status/delete/withdraw actions derive the active seller id from `sellerOwnerCore()` and use the `Listing.id_sellerId` key; do not restore SellerProfile relation joins for action ownership.
- **Seller owner featured-listing behavior**: featured picks are a draft in `/dashboard/profile` until Save profile. The form sends what was shown and what is chosen; `saveSellerProfileDrafts()` toggles only the differences through `toggleSellerOwnerFeaturedListing(tx, ...)`, inside the profile's own transaction, rather than separate SellerProfile read/write and Listing ownership queries. The database operation derives the active owner from transaction-local `app.user_id`, locks the exact SellerProfile row, verifies Listing ownership, and atomically removes or appends the listing id while enforcing the six-listing cap. Do not restore application-side read/compute/write logic for `featuredListingIds`. A listing already in the wanted state is never toggled, a refused change (`SellerProfileDraftRefusal`) rolls the whole save back with its message, and a hidden or sold featured piece the picker can't show makes room for a new pick.
- **Seller owner auxiliary-update behavior**: avatar removal uses `grainline_seller_owner_avatar_clear(text)` inside the same `withDbUserContext()` transaction that synchronizes DirectUpload references, so clearing the profile pointer and retained upload references remain atomic. Automatic profile metro assignment uses `updateSellerOwnerMetroAssignment()` / `grainline_seller_owner_metro_assignment_update(text,text,text)` after geocoding. Both database operations derive the active owner from transaction-local `app.user_id`; do not restore direct SellerProfile writes or split avatar reference cleanup into another transaction.
- **Seller owner onboarding-read behavior**: onboarding page rendering and onboarding server-action setup both use `grainline_seller_owner_onboarding_state(text)` through transaction-local actor context. The optional expected profile id binds the page render; the action passes null to derive the active owner's sole profile. The projection owns all-status listing count plus latest-listing ordering by `createdAt DESC, id DESC`; callers combine it sequentially with `SellerProfilePrivate` state in the same context transaction. Do not restore direct SellerProfile onboarding reads or app-side listing summary queries.
- **Seller owner dashboard-read behavior**: the Guild verification dashboard and Shop Settings page read public seller state only through `grainline_seller_owner_guild_dashboard_state(text)` and `grainline_seller_owner_shop_settings_state(text)`. Both derive the active owner from transaction-local context and bind the expected seller id. The Guild operation owns its bounded MakerVerification projection; each caller then reads `SellerProfilePrivate` sequentially in the same context transaction. Do not restore broad Prisma SellerProfile/MakerVerification dashboard reads or combine the public and private reads with `Promise.all` on one transaction client.
- **Seller owner profile-editor behavior**: Shop Profile rendering uses `grainline_seller_owner_profile_editor_state(text)`, which binds the active owner and returns only editable public fields plus ordered FAQ id/question/answer rows. Profile saves use `grainline_seller_owner_profile_update(...)`; the operation locks the exact active-owner row, bounds editable values, applies gallery fields only when the form marked them touched, clears gift-wrap price when gift wrapping is off, and returns the soft duplicate-name warning from the same operation. Keep this update and DirectUpload-reference synchronization sequential in one `withDbUserContext()` transaction. FAQ and featured drafts (`sellerProfileDrafts.ts`) save first in that transaction, because the FAQ operations lock the account before the shop, the order account deletion uses; `createOwnerSellerFaq(tx, ...)` and `removeOwnerSellerFaq(tx, ...)` take that client. For changed drafts, read the saved FAQs, featured IDs and eligible cards on that same transaction client. Use Serializable isolation and retry aborted transactions from those reads so concurrent saves see each other's changes. Keep rate limits and cache invalidation outside the retry. A form without the draft fields (an older tab) changes neither. Do not restore separate duplicate-name reads or direct SellerProfile editor reads/writes.
- **Seller conversation participant-card behavior**: message inbox/thread seller names, avatars and custom-order/shop-link gates use `sellerConversationParticipantCards()`. Its database operation derives the active actor from transaction-local `app.user_id`, accepts at most 51 unique target user ids, and returns seller-card fields only for users who already share a conversation with that actor. It deliberately preserves historical seller identity for blocked or unavailable counterparties; the existing user-state and seller-readiness checks still suppress live actions and public shop links. The SQL return expressions must explicitly cast the Prisma-managed `varchar` seller fields to `text`; PostgreSQL 16 otherwise rejects the declared table return type with `42804`, a mismatch that miniature all-text fixtures do not expose.
- **Seller owner vacation mutation behavior**: `/api/seller/vacation` writes through `sellerOwnerVacationUpdate()` rather than direct SellerProfile authority. The operation derives the active owner from transaction-local context, binds the expected seller id, bounds the optional message, and receives the return date as epoch milliseconds so PostgreSQL reconstructs the exact UTC wall-clock date without session-timezone drift. Cache revalidation remains after the committed database update; checkout-session expiry remains an asynchronous post-commit provider side effect only when vacation mode is enabled.
- **Public seller blog-author behavior**: `/blog/author/[slug]` loads its seller header through `sellerPublicBlogAuthor()`. The fixed database projection returns only id, owner user id, display name, tagline and the three rendered image fields for an active seller with at least one `PUBLISHED`, due and active-author blog post. The owner id is purpose-bound to the page's reciprocal-block check, which must continue to run before canonical redirect handling. Post count and pagination remain filtered separately through `publicBlogPostWhere()`.
- **Account-feed seller-card behavior**: `/api/account/feed` resolves followed makers through `sellerActorAccountFeedCards()`. The database operation derives the active actor from transaction-local context, verifies each returned seller is actually followed, applies reciprocal blocks and active-seller readiness, and returns only id, display name and Guild level. Re-check the bounded authority after fetching feed rows so a concurrent block, vacation or deactivation suppresses stale content; do not restore direct SellerProfile preflight or nested seller joins.
- **Customer-photo seller-header behavior**: `/seller/[id]/customer-photos` resolves its seller header through `sellerPublicCustomerPhotoHeader()`. Anonymous metadata preserves visible vacationing sellers; an active owner may still resolve their own disabled seller for canonical handling. The returned `publicPhotosEligible` gate owns vacation/readiness state, and authenticated non-owners are subject to reciprocal blocks. The page uses direct listing status/privacy predicates only after that gate and rechecks the header after reading photos; do not restore a nested SellerProfile relation filter.
- **New-listing readiness behavior**: the new-listing page reuses the active owner bootstrap returned by `ensureSeller()` for `chargesEnabled` and `vacationMode`; do not add a second direct `SellerProfile` read merely to render the same publish gates.
- **Workshop gallery clearing behavior**: `GalleryUploader` submits `galleryImageUrlsTouched=1`. Seller profile saves must persist an empty `galleryImageUrls` array when that sentinel is present; do not reintroduce length-gated writes that make clearing all gallery photos a no-op.
- **Public visibility helper behavior**: public reads filter Listing and BlogPost through `publicListingWhere()`, `publicListingDetailWhere()` and `publicBlogPostWhere()`, which use the database-maintained mirror columns. Never read or join `SellerProfile` from application code or raw SQL; seller fields come from the fixed operations in `sellerProfilePublicAccess.ts` and its siblings. `stripeAccountVersion` is on `SellerProfilePrivate`; public code uses `stripeAccountSupported`. This includes homepage, about, saved-listing favorites, browse metros/categories, makers pages, maps, footer metro links, sitemap routes, public search suggestions, popular tags, quality-score/site-metrics snapshots, and similar-listing raw SQL. Metro browse listing counts, seller counts, category counts, and nearby links should derive from the same viewer block-aware visibility inputs used by the visible listing grid. If raw SQL on Listing is unavoidable, mirror the helper's columns exactly. `canViewListingDetail()` must treat banned or deleted viewers as inactive before owner/reserved/staff/public detail checks; middleware usually blocks those sessions, but shared authorization helpers must not grant preview access when route context changes.
- **Message-start context behavior**: `/messages/new` must verify the current user, target user, mutual block state, and optional listing context before creating/updating a conversation. Listing context may attach only when `conversationStartState.ts` says the listing is active with an active seller, `stripeAccountSupported` is true, the listing seller is one of the conversation participants, and the listing is either public or a private reserved listing between the seller and reserved buyer.
- **User report target behavior**: `/api/users/[id]/report` writes through `createUserReport()` / `grainline_user_report_submit(...)`, which derives the active reporter from transaction-local `app.user_id` and atomically verifies both sides of an optional target: the target belongs to the reported user, and the reporter may inspect it. The accepted resource vocabulary is deliberately limited to `LISTING`, `MESSAGE_THREAD`, `REVIEW`, `BLOG_COMMENT`, and `SELLER_PROFILE`, plus a generic report with no target. Review attribution belongs to the review author, never the listing seller; a thread target must contain both the reporter and the distinct reported user. Do not restore unsupported target types or split target validation from insertion, because report submission must not become a private-object existence oracle or false moderation evidence.
- **User report staff/read behavior**: the unresolved report count, oldest-first stable-cursor queue, 30-day top-reporter aggregate, and resolution mutation run only through the separately authenticated `grainline_staff_read_runtime` credential. Ordinary app runtime must never receive those four EXECUTE grants. The staff page intentionally shows the true open count and pages oldest-first so old reports cannot disappear behind a newest-50 cap.
- **User report resolution behavior**: `/api/admin/reports/[id]/resolve` requires a bounded JSON body with a non-empty participant-visible rationale (500 code points) and an optional internal staff note (1,000 code points). `grainline_user_report_staff_resolve(...)` locks the unresolved row and atomically writes `resolutionNote`, private `internalResolutionNote`, and the privacy-minimized `AdminAuditLog` witness. The participant rationale appears in both parties' account exports; the internal note never does. The UI must label both audiences explicitly. Do not restore body-less resolution, put private evidence in `resolutionNote`, expose `internalResolutionNote` in exports, or split the audit witness from the state change.
- **User report compatible-preparation behavior**: `20261030020000_prepare_user_report_authorities` is additive only: it adds the private internal-note column and eight fixed operations while intentionally retaining predecessor table CRUD with RLS off until a separately reviewed activation. Account export and deletion use actor-/claim-bound projections; account deletion redacts participant details and both note classes without deleting retained trust evidence. Preparation must stay deployable before the app; activation must not proceed until direct-denial, lifecycle, deletion, rollback, and every-target behavior proofs are complete.
- **Review helpful-vote behavior**: `/api/reviews/[id]/vote` must call the actor-bound `toggleOwnerReviewVote()` authority; do not restore a separate listing preflight or direct Prisma `ReviewVote` mutation. The database operation binds the signed-in actor, visibility, reciprocal blocks and the row mutation in one transaction. The insert guard uses canonical `User -> Review -> ReviewVote` locking during deployment skew; because PostgreSQL locks a child tuple before its row-level delete trigger, the predecessor delete guard must use `FOR NO KEY UPDATE NOWAIT` and fail with `55P03` rather than wait into a parent-delete deadlock. Fixed toggle and owner cleanup lock `Review` before mutating `ReviewVote`. Hidden, private-to-someone-else, banned-seller, vacationing, disabled-seller, unsupported Stripe-account, self-review and own-listing targets remain unavailable.
- **Review/report/favorite/block observability behavior**: non-blocking review rating-summary refreshes, review notification emails, review-photo R2 cleanup, listing-report notifications, favorite notifications, favorite upserts, and block follow-cleanup failures must leave Sentry evidence keyed only by bounded internal IDs or media hostnames. Do not send raw emails, review/comment text, report details, full media URLs, or address-like data to Sentry extras/tags from these paths. These side effects remain non-blocking unless the primary database mutation itself failed.
- **Favorite compatible-preparation boundary**: migration `20261028010000_prepare_favorite_authorities` shipped before its converted application. Owner state/add/remove/export, seller-range analytics, and listing cleanup use `favoriteAccess.ts`; creating a Block deliberately keeps existing helpful votes and favorites. Browse/shop popular ordering and visible counters use the transactionally maintained raw `Listing.favoriteCount`. Quality score keeps its stricter eligible-favorite authority. Do not restore direct Prisma Favorite access, permit Favorite UPDATE, or silently substitute the raw projection for quality-score eligibility.
- **Favorite activation boundary**: migration `20261028050000_activate_favorite_rls` is live as combined ENABLE plus FORCE (run `41078151160`, exact main `12a4dfc49`). The final table posture has owner-direct SELECT and DELETE policies only. Do not grant direct INSERT or UPDATE: `grainline_favorite_owner_add(text)` remains the sole ordinary-runtime insert boundary so active-account, public-target, self-favorite, reciprocal-block and race checks cannot be bypassed. The complete PostgreSQL 17 proof must retain guarded add, runtime/no-context/cross-user isolation, both FK cascades, exact projection reconciliation, database-first rollback and reactivation.
- **Staff reported-thread behavior**: staff may open reported message threads from `/admin/reports` even when they are not a participant, but that view must stay read-only. Do not mark participant notifications read, show archive/custom-order actions, render the message composer, or start participant-only SSE/polling fetches for staff-review mode.
- **Commission mutation behavior**: commission close/fulfill and interest creation must use `openCommissionMutationWhere()` inside the write predicate so terminal, expired, or inactive-buyer requests cannot be mutated after a stale read. Commission-interest creation must commit the opening `commission_interest_card` message in the same transaction as the `CommissionInterest` row before returning a conversation id; buyer notification can remain a non-blocking side effect.
- **Commission observability behavior**: non-blocking commission geo assignment, auto-created geo-metro lookup/upsert failures, close/fulfill seller notifications, and interest-created message/notification side effects must leave Sentry evidence keyed only by commission/conversation/user/seller-profile IDs or source labels. Do not select unused buyer email data in commission interest routes, do not swallow `findOrCreateMetro()` failures silently, and do not send commission titles/descriptions/reference-image URLs or raw coordinates to Sentry extras.
- **Order total behavior**: buyer, seller, admin, analytics, email, and refund-cap displays should use `orderTotalCents()` when showing or capping a full order total. Hand-rolled `itemsSubtotal + shipping + tax` formulas drop gift wrapping and should not be reintroduced.
- **Cross-user display-name behavior**: public or cross-user surfaces must not derive display names from email local-parts. Use seller `displayName`, sanitized account `name`, or generic labels such as "Maker", "Buyer", "User", "Participant", or "Someone". Notification links rendered from stored `Notification.link` values must pass through `safeNotificationPath()` before becoming Next `Link` hrefs.
- **Order timeline behavior**: order timelines show processing-window context (`Ships in N-M days`, or `Ready for pickup in N-M days` on pickup orders) and estimated-delivery context when available, but do not add a separate "Payment confirmed" step because persisted `Order` rows already imply successful payment. Label purchase marks an order `SHIPPED`; this is intentional shipping-commitment behavior, not a test-mode artifact.
- **Seller order mutation/read ownership behavior**: `/api/orders/[id]/refund`, `/api/orders/[id]/fulfillment`, `/api/orders/[id]/label`, and the seller sales detail page require every `OrderItem` in the order to belong to the acting seller. Grainline creates one-seller orders through seller-scoped checkout. Do not loosen these routes/pages to "owns any item" authorization, because a malformed mixed-seller order would let one seller refund, fulfill, buy a label for, or inspect buyer/order details for the whole order. Seller refund, fulfillment, label-purchase, and staff case-resolution money/order mutation POSTs must reject explicit cross-origin browser headers through `getExplicitCrossOriginPostRejection()` before auth/body parsing/provider calls/mutation work.
- **Seller order side-effect observability behavior**: fulfillment, refund, label purchase, and checkout-stock restoration paths must not silently swallow non-blocking side-effect failures. Once the primary order/refund/label/checkout mutation succeeds, buyer notifications and transactional emails should be best-effort with Sentry evidence (`fulfillment_notification`, `fulfillment_email`, `seller_refund_notification`, `seller_refund_email`) instead of returning a false 500. Label lock rollback/orphan-record failures and best-effort checkout stock restoration failures must also emit Sentry evidence with bounded IDs/counts only; never send full label URLs, tracking numbers, addresses, or email bodies to Sentry extras.
- **Label clawback retry behavior**: after Shippo returns a successful label purchase, any fallback/orphan path that records label cost must also preserve label clawback state. If the order has a historical `stripeTransferId`, queue `labelClawbackStatus: "RETRY_PENDING"` with a due `labelClawbackNextAttemptAt` so `/api/cron/label-clawback-retry` can use the same idempotency basis. If no transfer exists, mark `MANUAL_REVIEW`; do not leave a purchased paid label with only a free-text review note.
- **Seller order read ownership behavior**: seller-facing order read surfaces that expose whole-order totals, buyer/order state, or deletion/ban blockers must also require whole-order ownership with both `items.some({ listing: { sellerId } })` and `items.every({ listing: { sellerId } })`. This applies to recent-sales analytics, dashboard sales, account seller stats, account export, seller profile processing-time stats, account deletion blockers, and ban blockers. Do not reintroduce partial `items.some`-only seller order reads.
- **Seller analytics refund behavior**: seller analytics, recent-sales, Guild seller metrics, Guild Member eligibility/admin checks, public seller stats, site metrics snapshots, homepage order stats, account seller stats, review eligibility, and quality-score order counts must count only paid Stripe-backed orders: `paidAt` plus at least one durable Stripe reference (`stripeSessionId`, `stripePaymentIntentId`, or `stripeChargeId`). Sales, revenue and trust numbers come only from `orderSellerAnalyticsAuthority.ts`, `orderSellerMetricsAuthority.ts` and `orderPublicAggregateAuthority.ts`. Do not add Prisma or raw reads of `Order` or `OrderPaymentEvent`. These same surfaces must exclude refunded orders through both local `Order.sellerRefundId` state and durable `OrderPaymentEvent` refund ledger rows: `REFUND` ledger rows with `status` `failed`, `canceled`, or `cancelled` are non-blocking, while null/other refund statuses are blocking. Do not restore bare `NOT EXISTS (... eventType = 'REFUND')` predicates in analytics, metrics, verification, site-metric, or quality-score SQL because failed/canceled Stripe refund attempts should not erase sales, revenue, repeat-buyer, processing, top-listing, Guild, site, or ranking metrics.
- **Post-delivery case behavior**: delivered/picked-up orders may still open buyer cases for damaged/not-as-described/wrong-item issues. `OpenCaseForm` accepts `allowNotReceived={false}` for terminal orders so the UI does not offer a no-longer-valid not-received reason.
- **Guild Member listing-count behavior**: dashboard eligibility copy and `/api/verification/apply` must count only active public listings (`status: "ACTIVE"`, `isPrivate: false`) for the five-listing Guild Member criterion. Private/reserved custom-order listings do not satisfy public marketplace eligibility.
- **Guild private/custom-order trust-metric policy**: current Guild sales/review metrics count real paid Stripe-backed seller sales and reviews regardless of listing privacy, while the five-listing Guild Member inventory criterion remains active-public-listing only. Excluding private/reserved custom-order commissions from Guild sales or review thresholds is a product-policy change; do not make that scope change without explicit product signoff.
- **Admin Guild action role behavior**: `/admin/verification` has staff-wide review actions and admin-only escalation actions. `requireStaff()` permits `EMPLOYEE` and `ADMIN` for ordinary Guild Member/Master approve/reject/revoke review work. `requireAdminOnly()` must guard `reinstateGuildMember`, `featureMaker`, and `unfeatureMaker` because those restore lost trust status or change homepage promotion. Do not collapse those helpers back into a staff-wide `requireAdmin()` misnomer.
- **Guild verification transition behavior**: paired `SellerProfile.guildLevel` and `MakerVerification.status` transitions must guard both sides with current-state predicates inside the same transaction. Guild Master applications, cron/admin revocations, and reinstatement should update `MakerVerification` with explicit expected status sets in the SQL transition functions and roll back if the paired seller-profile transition no longer matches.
- **Guild listing-threshold sync behavior**: listing state changes that can move a seller above or below the five-active-public-listing Guild Member threshold call `syncGuildMemberListingThreshold()`. That helper owns a single SQL `UPDATE "SellerProfile" ... CASE WHEN (SELECT COUNT(*)) < 5 THEN COALESCE(...) ELSE NULL END` statement, including `isPrivate = false`, so parallel listing mutations cannot leave a stale `listingsBelowThresholdSince` value that later causes a false revocation.
- **Listing edit transaction behavior**: listing edit must keep the listing row update and variant-group delete/recreate work inside one Prisma transaction. Do not reintroduce a separate listing update followed by non-transactional variant replacement, because failures can leave price/content and variants out of sync.
- **Account deletion messaging behavior**: account deletion anonymizes the `User` row in place and preserves conversations for the other participant. Do not delete `Conversation` rows during anonymization; redact the deleted user's sent `Message.body` values instead.
- **Account export/deletion retention behavior**: account export must include seller `shipFrom*` address fields because label purchase stores/uses them as seller-controlled account data. Account deletion must scrub matching `EmailOutbox.recipientEmail`, `subject`, and `html` for sent and unsent rows while separately marking retryable unsent rows `SKIPPED`; do not retain rendered email bodies until cron retention after a local account deletion. Buyer-PII pruning and account deletion must also delete `OrderShippingRateQuote` rows for purged/deleted buyer orders and whole-seller-owned orders, because provider shipment IDs are tied to address-bearing Shippo quote requests. Retention pruning must not permanently skip a fulfilled/picked-up order solely because `buyerDataPurgedAt` is already set; if any retained buyer/order PII field is reintroduced, including seller notes, the prune should catch it again. Seller-note write paths and UI must not allow non-empty notes after `buyerDataPurgedAt` is set, while still allowing null clears.
- **Analytics bot-filter behavior**: listing view, listing click, and seller profile view endpoints must all call `isLikelyBotUserAgent()` before counter/cookie mutation so crawlers and preview bots do not inflate marketplace analytics.
- **Email fail-closed behavior**: email preference lookup errors return `false`, and inactive-account lookup failures skip direct sends after retry attempts. Do not treat uncertain preference/account state as permission to send.
- **Media URL validation behavior**: new write paths for user-supplied media must use the upload persistence verification helpers (`verifyFirstPartyMediaUrlForPersistence()` or `filterVerifiedFirstPartyMediaUrlsForUser()`) so newly submitted Grainline media URLs are first-party, scoped to the current Clerk user segment and expected endpoint, present in R2, within the endpoint size cap, file-signature-compatible with the stored content type, and, when a `DirectUpload` lifecycle row exists, matched to the current local user id plus a `VERIFIED` or already-`CLAIMED` lifecycle state. Existing DB-owned media may be preserved during edits by matching the existing row/field value, but hidden fields must not let one signed-in user attach another user's public Grainline media URL, a first-party-shaped URL that was never verified/uploaded, or a tracked URL that is still only `PRESIGNED`. Blog author image uploads use the `blogImage` endpoint so staff users without seller profiles can add blog cover/inline images without opening seller-only `galleryImage`; blog write validation accepts existing `galleryImage` rows and new `blogImage` URLs after persistence verification. Account-deletion media cleanup must include `blogImage` keys. `isFirstPartyMediaUrl()` / `filterFirstPartyMediaUrls()` are origin-only helpers for legacy preservation or broad first-party display cases; `isFirstPartyMediaUrlForUser()` / `filterFirstPartyMediaUrlsForUser()` are shape/ownership helpers only and are not sufficient by themselves for new persistence writes. Email `<img>` URLs also use `isFirstPartyMediaUrl()` so legacy UploadThing tenancy cannot leak into Grainline-branded emails. `isR2PublicUrl()` remains intentionally broader for legacy UploadThing/display compatibility in AI review and legacy display-only reads; do not use it as a first-party write-path validator.
- **Upload cleanup behavior**: `/api/upload/image` must delete the processed R2 object if public availability verification or lifecycle-row creation fails after `PutObjectCommand`; `/api/upload/verify` must delete direct-uploaded objects whose size/type does not match the signed verification token or whose first bytes do not match the expected PDF/video signature. Verified processed images and verified direct uploads that never become durable app content are tracked through `DirectUpload.cleanupAfter` and retried by the separately credentialed `scripts/direct-upload-cleanup-worker.mjs` using stored object keys, not bucket listing. The ordinary-runtime `/api/cron/direct-upload-cleanup` route and Vercel schedule are retired before DirectUpload FORCE RLS; do not reintroduce them. Provider failures must be fenced through the cleanup lease/fail functions and preserved in the worker's sanitized evidence artifact. Failed cleanup attempts should be Sentry-captured with `source: "upload_image_cleanup"`, `source: "upload_image_lifecycle_cleanup"`, `source: "upload_verify_cleanup"`, or direct-upload cleanup sources; do not leave written-but-unusable media objects untracked.
- **Unsubscribe/newsletter mutation behavior**: `GET /api/email/unsubscribe` verifies the signed token and renders a confirmation page only. `POST /api/email/unsubscribe` is the only mutating path, preserving `List-Unsubscribe-Post` one-click support while preventing scanner/prefetch GET requests from changing email preferences. Generic legacy one-click unsubscribe disables every optional email preference and newsletter delivery; it may leave legacy `false` values stored for always-on keys, but central delivery ignores those values, and the confirmation/success copy must say that order, case, and refund mail continues. Category-specific optional unsubscribe remains a separate product improvement. POST requests reject explicit cross-origin browser headers (`Origin` or `Referer` present and not same-origin) but must allow absent origin headers because RFC 8058 one-click unsubscribe providers commonly POST server-to-server without browser origin metadata. POST requests are rate-limited by IP (`unsubscribeRatelimit`) and by signed email hash (`unsubscribeEmailRatelimit`, 1/minute) before the unsubscribe mutation. Email addresses in newsletter signup and unsubscribe-token generation are trimmed, NFC-normalized, lowercased, and suppression-checked before persistence or token signing; keep Unicode email normalization aligned with `normalizeEmailAddress()`. Newsletter signup responses must stay uniform for suppressed/already-unsubscribed addresses (`{ subscribed: true, confirmationRequired: true }`) so the public endpoint cannot enumerate suppression history. Public newsletter signup is double opt-in: `POST /api/newsletter` stores an inactive pending row and sends a confirmation email; it must reserve `confirmationSentAt` before sending so parallel requests cannot send multiple tokens for the same pending row. `GET /api/newsletter/confirm` must render only a confirmation form, while `POST /api/newsletter/confirm` is the only route that activates the subscriber, clears the token, and clears only one-click manual suppression for that email. Unsubscribe and durable email suppression must also clear pending newsletter confirmation token fields. The unsubscribe email query parameter is an accepted one-click-unsubscribe tradeoff; keep `Referrer-Policy: strict-origin-when-cross-origin`, do not add third-party resources to the unsubscribe confirmation page, and do not log raw query strings/tokens to Sentry.
- **Field-level Prisma relation behavior**: public/read-heavy routes must not use `include: { user: true }` or `select: { user: true }` on Prisma relations. Select only the needed fields (`imageUrl`, `clerkId`, `banned`, `deletedAt`, etc.) and avoid public email fallbacks for display names. `tests/privacy-telemetry.test.mjs` recursively guards this source pattern.
- **Dependency override / CI audit behavior**: `package.json` uses npm `overrides` for audited transitive fixes that should not require risky major/downgrade churn. Current overrides force `@hono/node-server` 1.19.13 and `hono` 4.12.25 for Prisma dev tooling, `postcss` 8.5.10 for Next's nested dependency, `js-cookie` 3.0.7 for Clerk's transitive cookie helper, and the direct `svix` spec for Resend/Svix webhook dependencies. GitHub CI runs `npm audit --audit-level=high`; any dependency or lockfile change must run that exact command before push. Keep `npm audit --audit-level=moderate` at zero unless a new advisory is explicitly documented. CI installs with `npm ci --ignore-scripts`, then explicitly runs `npx prisma generate`; Vercel production installs use normal npm lifecycle behavior before `prisma generate && next build`. That asymmetry is intentional for production package build hooks, so do not treat CI's ignored scripts as proof that production install scripts are disabled.
- **Money input behavior**: user-entered dollar amounts are parsed as decimal strings with `parseMoneyInputToCents()` so exponent notation, extra precision, disallowed negatives, and unsafe values do not cross into cents math. Empty/null input returns `null` and `"0"` returns `0`, so callers must explicitly decide whether zero is allowed. This applies to listing prices, custom listings, seller shipping/gift-wrap fields, refunds, commission/custom-order budgets, browse/saved-search price filters, and variant adjustments. Display code should use `formatCurrencyCents()` for minor-unit amounts; it respects zero-decimal currencies such as JPY instead of blindly dividing every currency by 100 and returns `INVALID_CURRENCY_AMOUNT` for non-finite values instead of rendering malformed cents as zero.
- **Shared input/error helper behavior**: public slug routes must extract only validated route ids before Prisma lookups; malformed slug-only segments should return no id instead of being queried as raw ids. `slugifyPathSegment()` uses a stable FNV-64 base36 suffix for labels that do not produce readable ASCII slugs; listing/seller route IDs remain the source of truth. `normalizeTag()` and support email normalization must strip bidi/control characters after Unicode normalization. Client API error rendering may use structured JSON errors and bounded text/plain 4xx bodies, but must not surface raw 5xx or HTML framework error bodies to users.
- **Listing photo creation behavior**: new and custom listing flows share `PhotoManager` and submit `imageUrlsJson` plus `imageAltTextsJson`. Existing-listing photo changes use `EditPhotoGrid` inside the edit form and submit `photoManifestJson`; moderation review for ACTIVE listings remains tied to the seller pressing Save in `updateListing`. Create-time AI review may only update a just-created listing while it is still `PENDING_REVIEW`; use `updateMany({ id, status: PENDING_REVIEW })` so a concurrent staff removal/rejection cannot be reverted by a late AI result.
- **Content quality/search behavior**: search suggestions normalize/cap user query text and use shared conservative pg_trgm thresholds (`0.35` listings, `0.25` blog posts). Fuzzy suggestion SQL must set `pg_trgm.similarity_threshold` transaction-locally with `set_config(..., true)`, include `title % q` so the trigram indexes remain usable, and still keep the explicit `similarity(title, q) > threshold` predicate plus deterministic tie-breakers. Do not use a session-level `SET` on pooled connections. Blog slugs for non-ASCII titles include a stable FNV suffix to avoid diacritic/homograph collapse. Blog relevant-search raw SQL must apply type/tag/author/block filters before the 500-row ranked cap and use stable publishedAt/id tie-breakers before refetching rows. Quality-score ranking subtracts penalties for missing/short descriptions, low photo count, and persisted AI moderation flags after discovery boosts.
- **Public seller stats behavior**: `/seller/[id]` uses `getCachedPublicSellerStats()` for the public sold-count and recent shipping-speed line. Keep order/orderItem aggregate queries out of the page component render path; the cached helper owns the five-minute cross-request refresh window and the 180-day/latest-30 shipped-order average. Public sold count means purchased item quantities, not `OrderItem` row count, and must exclude locally recorded seller refunds plus blocking refund-ledger rows. Seller-profile favorite hydration must query saved state for the union of normal preview listing IDs and seller-curated featured listing IDs so older featured cards do not render stale heart state.
- **Query parameter bounds behavior**: API routes and server-rendered pages that turn `page`, `limit`, or millisecond timestamp params into Prisma `skip`/`take`/date filters should use `parseBoundedPositiveIntParam()` or `parseTimestampMsParam()` from `src/lib/queryParams.ts`. Private/admin paginated pages should count first, clamp the requested page before calculating `skip`, and then fetch with stable ordering; private capped lists should also end timestamp sorts with a unique tie-breaker before `take`. Decimal URL params that feed numeric filters or raw SQL should use `parseBoundedDecimalParam()` with domain bounds. Do not use bare `parseInt()` / `Number()` for those params; malformed strings and huge numeric values should fall back instead of reaching Prisma as `NaN`, `Infinity`, out-of-range coordinates, or invalid dates. Browse location filtering only runs when latitude is `[-90, 90]`, longitude is `[-180, 180]`, and radius is `1..500` miles; browse ships-within filtering is capped at 365 days. Free-text URL params that feed Prisma `contains` filters should be trimmed and length-bounded before query construction.
- **Env validation behavior**: do not use TypeScript non-null assertions on `process.env.*`. Server runtime code should use `requiredProductionEnv()` or a domain-specific resolver that throws in production and stays deliberately permissive only for local/test contexts. Seed/backfill/manual data scripts should fail immediately with an explicit missing-env error because they are manual data operations. Public client envs such as `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` should resolve through a small helper before component render instead of `process.env.NAME!`.
- **Public search/blog API behavior**: public blog/search/commission endpoints must stay IP-rate-limited through the shared `getIP()`/fail-closed `safeRateLimit(searchRatelimit, ...)` helpers, keep query/tag/page/limit inputs capped before Prisma/raw SQL, and apply the shared public visibility helpers (`publicBlogPostWhere`, `publicListingWhere`) and fixed seller operations instead of hand-rolled filters. `/api/search/suggestions` and `/api/blog/search/suggestions` additionally honor current-user block filters when signed in. Public blog comment reads, blog detail related/featured sections, seller shop pages, commission list/detail/metro pages, commission read APIs, and listing review aggregates/lists must apply viewer block filters plus active author/reviewer/buyer/seller filters at the query/aggregate level so counts and rendered rows use the same visibility predicate. Do not use `safeRateLimitOpen()` for Prisma/raw-SQL search/list reads; limiter outages should stop the expensive read instead of letting bots hit the database unbounded.
- **Homepage/public capped-query behavior**: homepage and public discovery queries with hard caps must have deterministic ordering before `take`/`LIMIT`. The homepage makers-map preview orders exact-pin sellers before the 200-row cap, `/sellers/map` orders exact-pin sellers before the 500-row cap, and the personalized "Makers You Follow" row orders followed sellers plus listing/blog rows with stable timestamp/id tie-breakers. Browse relevant search and similar-listing recommendations use stable createdAt/id tie-breakers before slicing. Mixed listing/blog homepage feed items must keep a `date` and stable `id`, sort with `compareAccountFeedItemsDesc`, then slice; do not concatenate listings before posts and slice without a merged recency sort. Equal-count public tag caps should order by tag text after count.
- **API read limiter behavior**: optional-public GET handlers that do Prisma work before requiring a signed-in user must run `safeRateLimit(searchRatelimit, getIP(req))` before the first public read. This includes blog comment reads, commission detail reads, follow-count reads, public search/list reads, and similar-listing reads. Signed-in fan-out GET routes for cart contents, message history polling, notification lists, seller analytics, and seller broadcast history use dedicated fail-closed read limiters before Prisma work; keep lightweight header identity/unread-count endpoints small rather than moving heavy joins into them.
- **Auth-aware API response cache behavior**: JSON API routes whose body contains account data, Stripe account links, Checkout `clientSecret`/session IDs, upload presigned URLs/verification tokens, signed shipping-rate tokens, terms/account-deletion state, or anything that varies by Clerk cookie/current user must return through `privateJson()` or wrap existing responses with `privateResponse()`. This sets `Cache-Control: private, no-store, max-age=0` and `Vary: Cookie` while preserving route-specific headers such as `Retry-After` and `Content-Disposition`. Account export downloads use the same private header contract through `accountExportHeaders()`. Middleware API rejections for auth/account-state/terms/Admin PIN must use the same private response contract while preserving `x-request-id`. Tokenized unsubscribe/newsletter-confirmation HTML and JSON responses are public but token-specific and should also be no-store/private. Optional-auth telemetry routes that read/set tracking cookies or use Clerk state should keep no-op 200 bodies but wrap JSON responses with `privateResponse()`. Optional-auth public discovery reads that apply current-user block filters, including blog suggestions, blog comments, and commission list/detail APIs, are auth-varying and must return through private response helpers even when signed-out callers are allowed. Authenticated SSE streams must include `Vary: Cookie` and private no-store/no-cache headers. Checkout creation final catches should return generic 500 copy and route through `logServerError()` instead of echoing raw error messages.
- **Public API auth inventory behavior**: unauthenticated API routes are intentionally allowlisted by `tests/public-api-auth-inventory.test.mjs`. Any new API route that lacks `auth()` / `ensureUser*()` / `ensureSeller()` / webhook verification / cron verification must be added to that test with a reason, and public Prisma/raw-SQL routes must be rate-limited or statically cached. `/api/listings/[id]/similar` is public but must stay `searchRatelimit`/`getIP()` guarded before DB work. `/api/address/autocomplete` is public so anonymous checkout can suggest addresses, but it must remain IP-rate-limited, must not expose browser-origin direct Nominatim calls, and Sentry request URL/query context must redact the typed `q` value.
- **Public request body bounds behavior**: unauthenticated public form/report/webhook endpoints must bound request bodies before JSON parsing, Sentry/report processing, or vendor signature verification. `src/lib/requestBody.ts` owns `readBoundedText()` / `readBoundedJson()` with `Content-Length` pre-check plus streamed byte caps. Current public caps: newsletter 8 KiB, support/data-request 24 KiB, CSP reports 32 KiB, Stripe snapshot webhooks 1 MiB, Stripe v2/Clerk webhooks 512 KiB, and Resend webhooks 256 KiB. Do not call raw `req.json()` / `request.text()` on those routes.
- **API JSON body bounds behavior**: API route handlers must not call raw `req.json()` / `request.json()`. Required JSON bodies use `readBoundedJson()` before Zod parsing; permissive optional bodies use `readOptionalBoundedJson()` so invalid or empty bodies keep their previous fallback semantics while oversized bodies still return 413. Current capped clusters cover every JSON-reading API route, including checkout/session/rollback, cart, shipping quotes, direct uploads, seller/admin actions, reports/cases/reviews/comments/custom-order/commission, account settings, notification reads/preferences, unsubscribe JSON fallback, Stripe Connect return URL, and the local dev order fixture. Regression coverage: `tests/authenticated-json-body-bounds.test.mjs` recursively scans all `src/app/api/**/route.ts` files for raw JSON reads.
- **API form-data body bounds behavior**: API routes that must use `formData()` should run `assertContentLengthUnder()` first when a practical cap exists. Current form-data caps: processed image uploads 16 MiB (covers the 15 MiB banner-image cap plus multipart overhead), order fulfillment form fallback 24 KiB, unsubscribe form fallback 8 KiB, and newsletter confirmation form fallback 8 KiB. This is a header pre-check for multipart/form submissions; file-specific upload limits still come from `uploadRules.ts` after parsing. Processed image uploads must also reject a Sharp output buffer whose `processed.byteLength` exceeds that endpoint's `UPLOAD_MAX_SIZES` cap before any R2 `PutObjectCommand`; public-availability probe failures should log the detailed R2/CDN diagnostic with `logServerError()` and `uploadTelemetryKeyHash(key)`, then return generic 502 copy rather than exposing provider/config text. Direct upload verification must likewise probe the final public R2 URL after HEAD/signature checks and delete the object on public-availability failure before returning generic 502 copy, so clients do not persist first-party URLs that only exist in the private S3 API. Regression coverage: `tests/form-data-body-bounds.test.mjs`.
- **Route duration behavior**: long-running payment, webhook, label/refund, upload, shipping, stream, and cron route handlers should use route-level `export const maxDuration = ...` rather than relying on a broad `vercel.json functions` override. Keep every registered cron route and every Stripe/checkout/label/refund/shipping/upload-heavy route, including direct upload verification, covered by `tests/route-max-duration-guardrails.test.mjs` so platform-default duration changes or route moves do not silently reintroduce 10-second limits. Upload cleanup/read-signature telemetry should send `uploadTelemetryKeyHash(key)`, not full R2 object keys.
- **HSTS preload behavior**: `next.config.ts` sends `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, but Chromium preload-list status for `thegrainline.com` was last checked on 2026-06-02 as `unknown`. Treat actual preload submission as an ops/legal decision because it commits the apex and every subdomain to HTTPS for a long-lived browser preload list. Do not claim Grainline is preloaded unless the live `hstspreload.org` status API reports `pending` or `preloaded`.
- **Deployed security header proof behavior**: source-configured headers in `next.config.ts` are not launch evidence by themselves. Before closing deployed-header runtime evidence, run `npm run audit:deployed-headers` with `DEPLOYED_HEADERS_PROOF_CONFIRM=production-read` against `https://thegrainline.com` and retain the sanitized artifact. Do not close deployed-header or HSTS-preload items from source review alone; securityheaders.com, SSL Labs, and hstspreload.org records remain separate external evidence.
- **Stripe webhook subscription proof behavior**: source webhook handlers and checklist text are not launch evidence by themselves. Before closing Stripe webhook subscription evidence, run `npm run audit:stripe-webhooks` with `STRIPE_WEBHOOK_SUBSCRIPTIONS_PROOF_CONFIRM=live-read` and retain the sanitized artifact proving the platform snapshot endpoint, classic Connect payout endpoint, and Connect v2 thin event destination URLs/event families. Stripe does not return webhook signing secrets after creation, and the classic API response does not expose connected-account source scope, so this script does not prove deployed `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET` or `STRIPE_V2_WEBHOOK_SECRET` values or the Connect source flag; retain separate Stripe/Vercel dashboard evidence for endpoint-secret matching, Connect scope and rotation records.
- **Sentry cron alert proof behavior**: source `withSentryCronMonitor()` calls and local cron tests are not launch evidence by themselves. Before closing Sentry cron alerting evidence, run `npm run audit:sentry-crons` with `SENTRY_CRON_PROOF_CONFIRM=live-read` and retain the sanitized artifact proving every `vercel.json` cron has a matching Sentry monitor plus alert-routing configuration for the launch-critical warning terms. This script reads provider configuration only; retain separate dashboard screenshots or exported evidence for actual notification delivery/routing tests.
- **Shipping currency drift proof behavior**: current source binds newly signed shipping rates to server-derived listing/cart currency, but historical live rows still need evidence. Do not close historical shipping-rate currency drift from source review alone. Before launch, run `npm run audit:shipping-currency` with `SHIPPING_CURRENCY_PROOF_CONFIRM=read-only` against production data and retain the sanitized artifact, or retain written not-applicable evidence if no historical seller/listing/order data exists.
- **Launch evidence inventory behavior**: Do not claim launch evidence is complete from chat summaries, audit ledger counts, or individual proof commands alone. After the required machine artifacts and dashboard/legal/provider records are retained, run `npm run audit:launch-evidence` with `LAUNCH_EVIDENCE_INVENTORY_CONFIRM=local-read` and retain the generated inventory. Manual evidence belongs in `launch-evidence-manifest.json` or the path provided by `LAUNCH_EVIDENCE_MANIFEST_PATH`; do not put secrets or raw provider tokens in that manifest.
- **Rendering security behavior**: JSON-LD must be serialized with `safeJsonLd()`, which escapes `<`, `&`, line/paragraph separators, and bidi controls before embedding data in `<script type="application/ld+json">`. Blog markdown must render through `sanitize-html` with `allowedSchemes: ["https", "mailto"]` and first-party image filtering, and every `target="_blank"` link must include `rel="noopener noreferrer"`. Do not add raw `dangerouslySetInnerHTML` for user content outside the existing `safeJsonLd()` / sanitized-blog-markdown paths.
- **Social interaction route behavior**: review/follow notification side effects must not mask successful review/follow mutations; failures are captured in Sentry with bounded IDs only. Review creation converts duplicate-submit `P2002` races into `409 Already reviewed`; helpful-vote toggles go through `toggleOwnerReviewVote()`. Block creation and reciprocal Follow cleanup commit together in `blockMutationAccess.ts` through `grainline_user_block_follow_cleanup(text)`; if cleanup fails, the Block rolls back. The authenticated blocker comes from transaction-local context, the exact outgoing Block must exist, and the shared sorted user-pair lock orders cleanup with block/unblock mutations. Do not reintroduce broad SellerProfile identity reads in the route. Blog comment reads are capped by depth (`100` top-level, `50` replies, `25` nested replies), replies may attach only to approved comments whose authors are active, and admin comment approval uses `updateMany({ approved: false })` so duplicate approval clicks do not duplicate audit/notification side effects. Commission-request reports must target an open public commission via `openCommissionWhere()`. Seller profile reports use the canonical `SELLER_PROFILE` target type and must verify the reported user owns a public seller profile before accepting the report.
- **Follow/block race behavior**: `createSellerFollow()` runs `grainline_seller_public_follow_create`, which shares the sorted Block-pair lock and revalidates the seller after that lock, so a follow cannot race a block. Do not move follower counting or seller notifications before that committed operation.
- **Follower fanout block behavior**: follower listing/blog/broadcast notification and email fanout must exclude reciprocal `Block` pairs before creating in-app notifications or enqueueing email. A user who blocked the maker, or was blocked by the maker, should not receive maker fanout even if an old `Follow` row still exists.
- **Message first-response metric behavior**: `sendActorOrdinaryMessage()` runs a fixed operation that locks the conversation and stamps `firstResponseAt` only while it is null, so concurrent replies cannot rewrite the first-response timestamp. Guild metrics response rate still derives from `Message` history so legacy null cached timestamps do not undercount sellers. The ordinary `updatedAt` bump stays separate.
- **Blog slug collision behavior**: dashboard blog creation catches unique-slug `P2002` races and retries with the next `baseSlug-N` value before returning a user-facing failure. Do not leave `BlogPost.slug @unique` collisions as generic 500s. Account deletion must archive posts through the `deletedAccountAvailableBlogSlug()` allocator instead of writing `deleted-${post.id}` directly, because `BlogPost.slug` is unique and sellers can already own colliding slug text.
- **Server action hardening behavior**: admin server actions must repeat active-staff checks locally (`role`, `banned`, `deletedAt`) even though middleware also protects admin routes. Onboarding and seller profile actions stay current-seller scoped through `ensureSeller()` after action-local rate limits; profile media mutations such as avatar removal must not fall back to a minimal `prisma.user.findUnique()` that skips banned/deleted checks. Uploaded profile media remains first-party-only. Listing activation/listing-create follower fanout, maker-blog follower fanout, admin blog-comment approval notifications, and listing-create AI-review failure handling are non-blocking but must emit Sentry evidence with bounded listing/seller/post/comment IDs; do not reintroduce silent `catch {}` blocks for those paths.
- **Message/custom-order request behavior**: message list/read/stream routes must resolve the current local user, require conversation participation, and cap message reads through `MESSAGE_POLL_LIMIT` with deterministic `createdAt`/`id` ordering. Message inbox search must not predicate on `User.email`; deleted-account placeholder emails and hidden account emails must stay non-searchable. `ThreadMessages` renders image/PDF/download bubbles only for trusted Grainline/legacy media URLs via `isTrustedMediaUrl()`; arbitrary `https://...jpg/pdf` text remains plain message text. A PIN-authorized staff view of a reported thread must identify both durable conversation participants on every message-card shape, visually separate their sides, and label an impossible third sender as unknown instead of attributing it to either party. Custom-order requests validate seller eligibility, listing context, and budget before creating/upserting a conversation or message; notification/email side effects are non-blocking and emit Sentry evidence with bounded IDs only.
- **Message attachment metadata behavior**: file/message attachment names and content-type labels are display metadata only, but both write-path attachment normalization and read-path file-message parsing must sanitize dangerous protocol text, strip C0/DEL control characters, and cap lengths before persistence or rendering.
- **Custom-order ready-link behavior**: custom listings created from message threads may enter `PENDING_REVIEW`; when they later become `ACTIVE`, the buyer must receive the same `custom_order_link` message path as immediately approved custom listings. `sendCustomOrderReadyLink()` owns buyer notification for custom listings that become active. It takes a transaction-scoped advisory lock keyed by `conversationId:listingId`, re-checks conversation participants, buyer/seller availability, reciprocal blocks, and existing `custom_order_link` messages inside that lock, and only then creates the message/bumps the conversation. Do not move the duplicate read or policy checks back outside the transaction; immediate seller publish, admin approval, account-state changes, and blocks can race.
- **Operations runbook**: `docs/runbook.md` is the operational reference for incident triage, rollback, secret rotation, webhook recovery, database restore drills, cron/email-outbox triage, and support/legal queue handling.
- **Homepage featured-maker authority**: homepage spotlight selection uses `sellerPublicFeaturedMakers()` / `grainline_seller_public_featured_makers()`. The operation returns at most two rows, owns current admin-featured, weekly Guild and top-four-reviewed fallback selection, and exposes `userId` only so the homepage can suppress the current seller's follow control. Keep the cache key versioned when its output shape changes; viewer block filtering remains outside the global cache.
- **Cron/health/reporting route behavior**: every `/api/cron/*` route must verify `verifyCronRequest()` before doing work and must use `beginCronRun`/`completeCronRun`/`failCronRun` plus `withSentryCronMonitor` so duplicate/retried jobs are visible. Cron/system state transitions that revoke trust status, close/escalate cases, or prune retained analytics rows should write `SystemAuditLog` rows; Stripe webhook order creation, refund ledger, dispute ledger, and Stripe account-state transitions also co-commit `SystemAuditLog` rows with the cron/webhook actor id where available. Co-commit the audit row with the mutation via `logSystemActionOrThrow({ client: tx, ... })` when the mutation is transactional. `cronAuth.ts` intentionally supports `CRON_SECRET_PREVIOUS` for rotation and constant-time digest comparison. Low-frequency maintenance crons in `vercel.json` are intentionally spread across the UTC day to reduce database-pool contention; keep the `vercel.json` schedule, route `withSentryCronMonitor(... { value })`, and route comments in sync, and keep `tests/cron-schedule-guardrails.test.mjs` passing when changing schedules. `/api/cron/ops-health` partial-cron checks count array-valued `failures`/`errors` and scalar `failed`/`manualReview`/`partialIssueCount`; new completed cron result shapes should use one of those names for partial record failures that should alert without failing the whole route. `/api/cron/ban-side-effects` is a half-hourly repair job for modern BAN_USER audit rows whose Clerk ban/session sync did not finish or last failed; do not remove the `originalActionId` metadata link from ban side-effect audit logs. DirectUpload cleanup is intentionally not an `/api/cron/*` route: it runs only in the separately credentialed protected GitHub workflow, which remains manual-only until its post-activation scheduler release. `/api/csp-report` stays public but IP-rate-limited and sanitized before Sentry; `/api/health` stays IP-rate-limited and exposes backend check details only when `HEALTH_CHECK_TOKEN` is supplied by header, never by query string.
- **Cron batch termination behavior**: cursor-paginated crons should use `runCronCursorPages()` so empty pages, partial final pages, and full-page-then-empty termination stay covered by direct unit tests. Bounded retention/delete loops should use `runBoundedDeletionBatches()` so time-budget exhaustion reports `{ complete: false }` instead of risking unbounded route runtime. Keep `tests/cron-termination-state.test.mjs` passing when changing guild, notification-prune, or similar batch loops.
- **Public URL behavior**: listing/seller stale slug variants redirect permanently to canonical `id--slug` paths after access checks. Metadata paths call `notFound()` for missing/non-public records instead of returning `{}` soft defaults.
- **Anonymous cart behavior**: signed-out add-to-cart uses browser storage and `cartEvents.ts`; signed-in cart APIs remain server-authoritative. Header/cart count must account for both flows. Guest Add, quantity changes and Undo share the last known listing stock across in-stock options. Legacy carts may reduce an excess. Undo must never evict another line. Recheck inventory on sign-in. Explicit sign-out, account deletion sign-out, signed-out auth transitions, and signed-in user switches must call `clearSignedOutLocalAccountState()` so anonymous cart rows, recently viewed state, and cart checkout session storage cannot carry into the next browser user. Sign-in merge must only remove successfully merged or terminally rejected anonymous-cart lines; retryable failures such as auth, rate-limit, network, or 5xx responses stay in local storage for a later retry. Keep merge attempts bounded. Use the nested `restore` request on sign-in. Restore missing option lines only, keep matching account quantities, and alert the buyer to quantity differences. Explicit Add is incremental for stock items. Neither a repeat Add nor a quantity edit accepts a changed price.
- **Cart browser-session behavior**: full checkout shipping addresses, selected rates, and Stripe Checkout `clientSecret` values must stay in React state only and must not be persisted to `sessionStorage`/`localStorage`. `clearCartSessionStorage()` defaults to clearing legacy address/rate/checkout-secret keys, and the cart page listens for `LOCAL_ACCOUNT_STATE_CLEARED_EVENT` so same-tab sign-out or user switches clear in-memory address/rate/payment state.
- **Cart price-version behavior**: `Listing.priceVersion` and `CartItem.priceVersion` detect stale cart snapshots. Checkout routes refresh changed items and return `PRICE_CHANGED` instead of silently charging old prices.
- **Cart update race behavior**: `/api/cart/update` uses `deleteMany` / `updateMany` scoped by both cart item id and cart id so concurrent checkout webhook cart cleanup cannot turn ordinary quantity changes/removals into Prisma `P2025` 500s. Lock the owner cart then the specific item with FOR UPDATE before comparing expectedQuantity or accepting a price. A missing or changed line at lock time returns 409. Each queued step compares against the last confirmed quantity. Clients without expectedQuantity can only detect changes since the route read. The paid-cart remainder correction is staged outside automatic migrations. Release 20261214010000_preserve_paid_cart_remainder separately after refund lifecycle and the compatible cart UI and route rollout. See docs/analytics-review-20261212.md for the release sequence and tests.
- **Cart update identifier behavior**: `/api/cart/update` should prefer `cartItemId`. The legacy listing-id fallback may update only when exactly one cart row matches that listing; once variants or duplicate rows make the listing-only target ambiguous, return a 400 asking the client to use `cartItemId` rather than choosing an arbitrary row.
- **Cart size cap behavior**: signed-in cart additions cap each cart item at 99 quantity, each cart at 50 distinct item/variant rows, and each cart at 200 total quantity inside the cart-row transaction lock before creating or incrementing `CartItem` rows. Cart quantity updates must take the same cart-row transaction lock, re-read the target item, and calculate the 200-total-item cap while that lock is held before changing an existing row. Cart add/update also reject in-stock quantities above the live `stockQuantity` for early buyer feedback; checkout still remains the authoritative atomic stock-reservation gate. Do not rely only on per-listing quantity caps; a bot can otherwise add 99 of many listings or inflate existing cart rows after the add path.
- **Currency fallback behavior**: runtime code must import `DEFAULT_CURRENCY` from `src/lib/money.ts` instead of scattering raw `"usd"` fallbacks across pages, API routes, or components. Schema defaults, historical migrations, and tests may still use literal `"usd"` as fixtures/source-of-truth, but application paths should centralize on the constant so future multi-currency decisions have one default.
- **Checkout stock restoration invariant**: checkout decrements in-stock inventory when the Stripe Session is created. Expired/failed session handling must add back that session's reserved quantity exactly once, independent of other buyers' completed orders. The reservation operations own restoration. The fallback for sessions with no reservation row stays claimed through `claimLegacyStockRestore()` (database key `checkout-stock-restore:<sessionId>`), advisory-locked by session id, skipped when `Order.stripeSessionId` exists, and sourced from Stripe line items / `reservedStock` metadata, never mutable cart rows.
- **Checkout/cart origin-boundary behavior**: signed-in cart add/update, cart seller checkout, buy-now checkout, checkout rollback, and shipping quote POSTs must reject explicit cross-origin browser headers through `getExplicitCrossOriginPostRejection()` before auth, rate limiting, JSON parsing, cart/listing reads, stock reservations/restoration, Stripe Checkout session work, Shippo quote work, or signed-rate generation. Requests without browser origin metadata stay allowed for non-browser/server contexts; do not move the guard after body parsing or provider calls.
- **User interaction origin-boundary behavior**: signed-in favorites, saved blog posts, follows, saved searches, notification/message read-state updates, review helpful votes, back-in-stock notifications, blocks, and user reports must reject explicit cross-origin browser headers through `getExplicitCrossOriginPostRejection()` before auth, params/body parsing, rate limiting, DB reads/writes, notifications, or counter updates. These routes still depend on their existing auth, ownership, visibility, block, and rate-limit checks; the origin guard is only the early browser-origin boundary.
- **Multi-seller receipt emails**: the current cart checkout model intentionally creates one Stripe Checkout Session, payment, `Order`, seller fulfillment timeline, and transactional buyer receipt per seller. The success page consolidates `session_ids` for the buyer-visible receipt. A single consolidated email requires a durable checkout-group model; do not fake it from page render or suppress per-order receipts in the independent webhooks.
- **Dashboard listing actions**: dashboard status/archive actions now return structured `{ ok, error }` state through `InlineActionButton`; do not revert these to bare `<form>` submissions that silently ignore auth, account-state, stale-state, or archive-policy failures.
- **Seller publish stock/status behavior**: `publishListingAction()` and new-listing non-draft creation must block vacation-mode sellers before AI review or activation; saving drafts remains allowed. `publishListingAction()` must also block in-stock listings with no stock before AI review, guard AI-result writes by the originally read listing status and `updatedAt`, require positive stock on in-stock ACTIVE/HOLD writes, and keep the ACTIVE-to-SOLD_OUT correction after successful AI approval as a defensive backstop. Admin approval must apply the same in-stock zero-quantity correction so `PENDING_REVIEW` cannot become buyer-orderable `ACTIVE` with no stock. Manual stock updates may auto-flip only current `ACTIVE -> SOLD_OUT` and current public `SOLD_OUT -> ACTIVE`; DRAFT/HIDDEN/REJECTED/PENDING_REVIEW/SOLD listings must keep their status regardless of quantity so stock edits cannot bypass publish/review flows. Saving an ACTIVE or SOLD_OUT public listing must commit changed content into `PENDING_REVIEW` first, then restore the approved public status only after AI re-review; unreviewed changed content must not remain visible during review. Any stock-driven public visibility flip must revalidate both listing-search and featured-maker caches after the DB write commits. This keeps seller resubmit, admin reject, stock edits, and vacation-mode listing creation from racing a listing into public ACTIVE with zero stock, stale review state, cache drift, or publish/orderability parity drift.
- **Listing card alt text**: `ListingCard` supports `photoAltText` and `secondPhotoAltText`; public listing card data producers should select `Photo.altText` and pass it through, falling back to the listing title only when no stored alt text exists.
- **Stripe webhook idempotency order**: reserve the signed outer `event.id` before Workbench thin-event retrieval. Retrieval failures and envelope mismatches should mark that same row failed; unhandled but valid event types should be marked processed. If a signed Stripe snapshot or v2 thin event is older than Stripe's 30-day manual recovery window or more than 10 minutes future-dated, reject it before side effects. Do not restore a 24-hour event-age cutoff; live automatic retries can exceed that. If a signed event is already processed, return 200; if it is currently `in_progress` and not stale/reclaimable, return 503 with `Retry-After` so Stripe keeps retrying instead of treating the duplicate delivery as successfully handled. `charge.refunded` and `charge.dispute.*` events with a charge id but no matching `Order.stripeChargeId` must fail and leave the webhook reservation retryable rather than marking the event processed, because out-of-order delivery can otherwise lose refund/dispute ledger evidence. Refund/dispute `SystemAuditLog` rows should be written only when the corresponding `OrderPaymentEvent` ledger row is newly inserted, so a retry after the ledger transaction commits but before `processedAt` is marked does not duplicate audit evidence.
- **Stripe Checkout charge-reference behavior**: completed checkout sessions must retrieve/expand `payment_intent.latest_charge`, not legacy `payment_intent.charges.data`, before creating orders. `checkoutSessionPaymentIntentRefs()` must handle expanded charge objects and string-only charge IDs by retrieving the charge when needed, then persist `stripePaymentIntentId`, `stripeChargeId`, `stripeApplicationFeeId`, and `stripeTransferId` into new orders so later refund/dispute webhooks and label clawback logic can match the order by charge/transfer IDs.
- **Stripe checkout lock release**: completed-session webhook handling must keep the metadata `checkoutLockKey` and release it in `finally`; normal cart/buy-now paths may also release before slower refund/email side effects, but error paths must not leave buyers locked out until Redis TTL. Sentry/log telemetry about checkout locks must hash the composite lock key with `hashIdentifierForTelemetry()`; the raw lock key belongs only in Redis/Stripe metadata paths needed for restoration.
- **Cart checkout group resume behavior**: each cart checkout batch must carry one `checkoutGroupId` across all seller Checkout Sessions, include it in the checkout payload hash, persist it on `CheckoutStockReservation`, and write it to Stripe metadata. `/api/cart/checkout/resume` may use recent completed reservation rows only from the active open checkout group, or from the most recent completed group when no open session remains; do not fall back to buyer/cart-only completed-session lookups because `Cart.userId` is persistent across checkout attempts.
- **Stripe checkout eligibility revalidation**: completed-session webhook handling must lock and re-read buyer and seller account state inside the session advisory-lock transaction immediately before `Order.create`. The sorted User-row locks also serialize reciprocal Block creation/deletion with the paid writer. Do not base the order's buyer link, review note, or blocked-checkout auto-refund decision solely on the pre-transaction cart/listing read; `checkoutInvalidReasonState()` owns the transaction-revalidated invalid-state shape. When the fixed writer detects a reciprocal Block, it creates the same PII-purged buyerless review/refund Order used for a missing, suspended, or deleted buyer; `grainline_checkout_reservation_complete()` must accept that exact sanitized Order and finish the reservation so the later automatic refund can run. Cart checkout webhooks must resolve every charged Stripe listing line before `Order.create`; if any paid line cannot be mapped to a current listing/cart snapshot, fail the webhook before creating a partial order. Paid checkout completions with missing routing metadata must fail the idempotent event path and leave an actionable webhook failure row instead of returning `{ ok: true }`.
- **Stripe dispute event matching**: process only the explicit supported `charge.dispute.*` event names. Do not use broad prefix matching for future Stripe dispute/warning event shapes.
- **Stripe dispute/refund lock behavior**: refund exclusion and replay decisions live in the fixed operations (`orderSellerRefundPreflightAuthority.ts`, `orderRefundClaimAuthority.ts`, `orderCheckoutExistingAuthority.ts`, `orderCheckoutPostpaymentAuthority.ts`, `orderCheckoutRefundReviewAuthority.ts`), which must atomically exclude blocking refund ledgers plus the latest open dispute ledger per Stripe dispute id. Elapsed time releases only a legacy `pending` lock older than 15 minutes with no Case or modern refund claim, through `orderLegacyRefundLockAuthority.ts`. A modern claim is never released by time. Do not rely on a pre-check alone for disputes because a `charge.dispute.*` webhook can race the local refund lock, and do not use an any-historical-dispute predicate that keeps blocking after a later `won`/`lost`/`warning_closed` event. Seller refund attempts must record a completed Stripe refund only while their exact claim is still held. Staff case refund resolutions must acquire the order refund sentinel, recheck active case state after the sentinel is held and before calling Stripe, and non-refund staff case resolutions must fail on an in-flight refund sentinel before updating the case. `charge.refunded` webhook handling must record the ledger but leave the order row untouched while a fresh `sellerRefundId = "pending"` lock is active; stale pending locks can still be recovered as external refund state. Closed/terminal dispute events may clear `sellerRefundLockedAt` only when no fresh `sellerRefundId = "pending"` lock is active; preserve fresh pending locks and let stale-lock cleanup reclaim old ones. Full refunds restore eligible in-stock items automatically only before buyer handoff; staff case partial refunds restore stock only through explicit bounded `restoreStock` requests from `CaseResolutionPanel`, validated against purchased `IN_STOCK` order quantities. `SHIPPED`, `DELIVERED`, and `PICKED_UP` orders must not increment inventory. Platform-only refunds set `SellerProfilePrivate.manualStripeReconciliationNeeded` for staff visibility.
- **Stripe blocked-checkout side-effect/refund retry behavior**: paid checkout webhooks that create an order but find the buyer, seller, or listing no longer eligible must stamp the blocked-checkout review marker in the same fixed creation statement that writes the invalid review hold, before the later automatic refund helper runs. Existing-order webhook retries read through `readExistingCheckoutOrder` and `readCheckoutPostpaymentProjection`, and must honor that projection before enqueueing normal order-confirmed notifications or emails. Do not rely only on the later refund-lock update to block side effects, because a retry can arrive after `Order.create` succeeds but before `refundBlockedCheckout()` records the refund marker or ledger. If an existing marked blocked checkout has no blocking refund evidence, the retry path must retrieve the Stripe session and re-enter `refundBlockedCheckout()` with the same session-scoped refund idempotency base. Fresh `sellerRefundId = "pending"` blocked-checkout refund locks should fail retryably instead of marking the webhook processed; a stale legacy `pending` lock may be released only through `releaseBlockedCheckoutLegacyRefundLock()` and retried, and a modern claim is never released by time. Blocked-checkout refund failures before Stripe returns a refund id must release the local sentinel, record bounded review evidence, and throw so Stripe retries the checkout webhook instead of leaving the paid checkout processed with only manual reconciliation. Once Stripe returns a blocked-checkout refund id, the webhook must not mark the checkout event processed unless the normal transaction or orphan fallback durably records that refund id on the order; orphan fallback zero-row updates or DB errors must throw so Stripe retries and ops-health can surface the failed event. Buyer refund-notification failures after the order/refund transaction are non-blocking warning telemetry only and must not enter the refund-orphan path. Do not close the buyer-deletion Stripe replay launch blocker from source tests or synthetic order rows alone; it needs a real Stripe test-mode checkout completion/replay plus `npm run audit:buyer-deletion-replay` retained evidence that verifies the blocked order, buyer-PII purge, processed webhook row, refund ledger, and audit rows.
- **Blocked-checkout durable refund witness (audit #664; Production live 2026-10-16):** migration `20261015030000_preserve_blocked_checkout_refund_witness` adds immutable required/recorded timestamps to `Order`. A paid checkout that becomes ineligible must set the required witness in the same fixed creation statement. Historical backfill derives the same obligation from active blocked-checkout claims, the legacy review marker, blocked-checkout reconciliation, tagged immutable refund events, and immutable `STRIPE_CHECKOUT_ORDER_CREATED` audit rows with a non-null rejection reason; later note replacement must not erase the evidence. Releasing a temporary claim, replacing `reviewNote`, or clearing review state must never make the order fulfillable while that witness remains outstanding. The recorded witness may be set only in the same transaction that writes immutable `BLOCKED_CHECKOUT_REFUND_RECORDED` payment evidence; replay, post-payment projection, fulfillment, buyer receipt, and label paths stay blocked until then. When another path already recorded a non-failed refund and no claim remains active, checkout replay completes without retrying Stripe, while the outstanding witness continues blocking fulfillment until supported staff reconciliation records completion. Read-only inventory run `38952207430` found zero historical witnesses, and protected Production run `38956619452` applied only this migration and passed its catalog, ledger, behavior, and zero-outstanding postflight. The release made no Stripe call and did not repair a missing provider refund.
- **Stripe webhook activation-safe buyer-deletion proof**: `npm run audit:buyer-deletion-replay` must not require direct `StripeWebhookEvent` SELECT or a dedicated runtime row/error projection after the service ledger activates. Bind the exact event through the Stripe test API and the checkout-created audit actor ID, call `grainline_stripe_webhook_begin(event_id,event_type)` inside an always-rollback transaction, and accept only `action=processed`. `process`, `in_progress`, a provider/session/type mismatch, or a missing actor ID fails the proof without leaving a verifier-created row or stale reclaim. The operator must use only `BUYER_DELETION_REPLAY_PROOF_DATABASE_URL`, bind an explicit local or exact Neon staging target, reject the reviewed production endpoint and owner/aliased URLs, then require PostgreSQL to attest `current_user=session_user=grainline_app_runtime`, the expected database, LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOINHERIT, NOREPLICATION and NOBYPASSRLS before reading proof data. Retained evidence includes only the sanitized configured target and engine identity, never a URL. Do not claim this fixed-lease probe independently reads `lastError`.
- **Stripe webhook RLS activation proof**: the policyless `StripeWebhookEvent` activation must pin the exact current `prosrc` body for all six reviewed functions in addition to signatures, owner, mode, search path and ACLs. Its database-first rollback must fail closed on PUBLIC table or column authority. The production postflight must connect as the actual pooled `grainline_app_runtime` role, attest repeatable-read/read-only engine state, verify exact source hashes and zero direct authority, and retain only sanitized mode-0600 evidence. Never simulate this proof through owner `SET ROLE`, and do not copy the runtime URL into the owner-only GitHub Production migration environment.
- **Stripe dispute case behavior**: new `charge.dispute.created` events may promote any in-app case (`OPEN`, `IN_DISCUSSION`, `PENDING_CLOSE`, `UNDER_REVIEW`, `RESOLVED`, or `CLOSED`) to `UNDER_REVIEW`. This intentionally lets an external payment dispute supersede an in-app close. The final `Case.updateMany` must keep the previously-read status as a compare-and-swap predicate and throw if the row count is not one, so stale case-promotion races leave the Stripe webhook retryable instead of silently recording only the dispute ledger.
- **Stripe refund total reconciliation**: `charge.refunded` handling must select order amount fields and let `chargeRefundLedgerState()` persist `orderTotalCents` plus `refundExceedsOrderTotal` in ledger metadata. When cumulative Stripe refunds exceed the order total, keep the order under staff review before fulfillment; do not silently treat the extra refund as ordinary external-refund drift.
- **Stripe checkout price drift behavior**: completed checkout webhooks use Stripe line items as the charged source of truth, but `checkoutPriceDriftState()` must log Stripe-vs-checkout unit amount mismatches and checkout-vs-current `priceVersion` drift to Sentry for staff reconciliation evidence.
- **Shipping-label clawback behavior**: label purchase may succeed even when Stripe transfer reversal for label cost fails. The final label-purchase DB lock must atomically exclude already-purchased labels, non-pending fulfillment states, seller refund locks, blocking refund ledger rows, active in-app cases, Stripe-deauthorization review holds, and the latest open Stripe dispute ledger per dispute id before the Shippo purchase. Missing transfer IDs, reversal failures, and invalid/missing/wrong-currency Shippo transaction label costs must set `Order.reviewNeeded` with a bounded `labelClawbackState.ts` note so the order appears in `/admin/flagged` ("Orders Needing Review"); Sentry-only evidence is not sufficient. Successful reversals set `Order.labelClawbackStatus = "REVERSED"` with the Stripe reversal ID. Missing transfer IDs and invalid transaction label costs set `"MANUAL_REVIEW"`. Stripe reversal failures set `"RETRY_PENDING"` with retry counters/timestamps, and `/api/cron/label-clawback-retry` retries through `processLabelClawbackRetryBatch()` using the same `labelClawbackIdempotencyKey()` as the initial attempt. Exhausted retries move to `"MANUAL_REVIEW"`; do not replace this durable retry state with Sentry-only alerts. Label purchase API success responses must return a bounded label/fulfillment snapshot, not the full `Order` row with buyer PII or Stripe references.
- **Account export audit behavior**: `/api/account/export` logs `ACCOUNT_EXPORT` with actor, route, and method after building the export. Do not store the export payload or PII in the audit metadata; `audit.ts` lazy-loads Stripe only for ban-undo rollback paths so account-export logging does not eagerly require the Stripe client. The export shape intentionally includes explicit top-level sections for seller listings/photos, order payment events with metadata, historical account email addresses, blocks, submitted/received reports, support/data requests, email suppressions, email outbox rows, transient email failure counts, stock notifications, checkout stock reservations tied to the account, maker verification, seller FAQs, newsletter subscriptions, seller broadcasts, and review votes. Seller-owned listing photo rows must include `originalUrl` alongside the display URL so crop/re-crop provenance is portable. Checkout stock reservation exports must omit counterparty identifiers: buyer ids are included only when the exporter is the buyer, seller ids only when the exporter owns that seller profile, Stripe Checkout session ids only for buyer-owned rows, and nested `reservedItems` must be normalized to listing id plus quantity so item-level seller ids do not leak around the top-level redaction. Automated maker exports should include current user-configured seller profile and listing fields such as story/social/policy/gift/default-package/onboarding/Guild/founding profile state plus listing fulfillment/package/custom-order/SEO/product-detail fields; calculated analytics tables remain a separate privacy/product scope decision unless policy changes.
- **Account/privacy route observability behavior**: account export failures, missing account-export audit rows, newsletter signup failures, unsubscribe processing failures, and Resend webhook processing/mark-failed errors must leave Sentry evidence keyed only by local user IDs, methods, webhook IDs, or hashed emails. Do not put account export payloads, support/data-request bodies, unsubscribe tokens, raw recipient emails, or Resend webhook payloads in Sentry extras/tags. Admin/system audit failure console logs should use `sanitizeEmailOutboxError(error)` instead of logging raw error objects; Sentry context should stay keyed to bounded IDs/actions. `/api/account/export` must remain POST-only, reject explicit cross-origin browser POST headers with `getExplicitCrossOriginPostRejection()`, require a fresh first-factor Clerk reverification window before building the export payload, and use the account settings client button/Clerk `useReverification()` flow instead of a direct GET download link. Account export must include local email delivery records owned by the account (`EmailOutbox` by `userId` or current/historical recipient suppression-key set and legacy `EmailFailureCount` rows until that obsolete table is retired) in addition to `EmailSuppression`. Resend `email.delivery_delayed` and `email.failed` events must not count toward durable recipient suppression. Only terminal bounce, complaint, provider-suppressed, and account-deletion evidence may create a hard delivery block; provider/configuration failures use privacy-safe observability instead of recipient counters.
- **Upload verification**: presigned uploads require `UPLOAD_VERIFICATION_SECRET`; presign fails closed with Sentry config evidence when verification tokens cannot be created. Verification checks key ownership, expected size, content type, TTL, and rejects excessive future expiries beyond the 5-minute token lifetime plus 5-minute skew. Presign and verification both scope keys through the same path-safe user-segment normalization (`A-Z`, `a-z`, `0-9`, `_`, `-`, max 128 chars, fallback `user`) so path-unsafe Clerk IDs cannot drift between the signed key and the ownership check.
- **AI review safety**: OpenAI responses use strict JSON schema plus `normalizeAIReviewResult()` semantic checks; seller data is a user message and policy is a system message; prompt data is bounded and redacted; image URLs are first-party/trusted only; up to the full 10-photo listing limit is reviewed; the moderation system prompt must describe Grainline as a United States marketplace, matching the current product/legal boundary; prompt price text must use `formatCurrencyCents(listing.priceCents, listing.currency)`, not hard-coded dollar formatting. `redactPromptInjection()` must cover English control words, common non-English equivalents, ChatML markers (`<|im_start|>` / `<|im_end|>`), `[INST]` markers, and role labels including `Human:` so model-control text embedded in seller fields is neutralized before reaching the prompt.
- **AI review logging**: AI review and alt-text generation/backfill should not emit production `console.log` counters or payload details. Keep diagnostic counts behind non-production `console.debug()` and route actionable duplicate-check, provider/retry, parsing, alt-text generation, and alt-text backfill failures through `logServerError()` with bounded IDs/source tags. Do not reintroduce raw `console.error(error)` or direct `Sentry.captureException(error)` in these paths.
- **Email outbox behavior**: queued email jobs sanitize stored errors, validate preference keys, re-check recipient account state by `userId` when present (or email when no user id exists) before every send even when `preferenceKey` is `null`, use hashed long dedup keys, pass `job.dedupKey` as the Resend idempotency key for provider sends, reserve from a hashed per-recipient UTC daily quota before the global UTC daily quota, distinguish a true quota cap from a quota-counter outage, retry quota-counter outages on the normal capped retry cadence, roll back the claim attempt on quota deferrals, fail closed when quota Redis fails, set terminal `nextAttemptAt` to `null`, and prune `SENT`/`SKIPPED`/`DEAD` rows after 30 days through the daily notification-prune cron so full email HTML is not retained indefinitely. Supported statuses are `PENDING`, `PROCESSING`, `SENT`, `FAILED`, `SKIPPED`, and `DEAD`, mirrored in `EMAIL_OUTBOX_STATUSES` and raw-constrained by `EmailOutbox_status_chk`. The terminal-row retention query relies on `EmailOutbox_status_updatedAt_idx`; do not remove that index without changing the prune query. `sanitizeEmailOutboxError()` is also the shared operational-error string scrubber for console/lastError paths that might otherwise include raw emails, URLs, Stripe IDs, cuids, or tokens. Outbox failure classification must not mistake Prisma/PostgreSQL error codes for provider rejections: database/internal failures, missing provider configuration, missing unsubscribe configuration, and provider account-level 401/403/422 responses remain retryable. Only locally proven invalid payloads or non-transient provider HTTP 4xx responses may take the immediate terminal path.
- **Email outbox source/deletion/retry contract**: durable source identities accepted by `grainline_email_outbox_enqueue_legacy` and `EMAIL_OUTBOX_SOURCE_TYPES` are exactly `seller_broadcast`, `followed_maker_new_listing`, `order_payment`, `order_fulfillment`, and `case`. Add a source type to both boundaries and the runtime-role full-chain proof in the same change. Account deletion passes the complete normalized fallback-address set; do not restore an arbitrary key-count cap. Retryable failures preserve the predecessor 1/2/4/8/16/32/64/128/256-minute schedule through attempt nine (with the 360-minute defensive cap), rather than silently shortening the provider recovery window.
- **Email service RLS preparation boundary**: migration `20261025010000_prepare_email_delivery_ledger` is additive compatibility preparation only. It does not enable RLS or revoke predecessor table grants. It adds generation/token-fenced outbox claim and terminal operations, an immutable first-provider-attempt clock, transactional/optional lane metadata, structured-payload compatibility columns, acknowledgement fields, Resend receipt fencing fields, and newsletter deactivation timestamps. Claims must preserve current behavior: an email-only recipient with no `User` row is eligible, only bounce/complaint/account-deletion evidence is a hard delivery suppression (including Gmail/Googlemail canonical matches), one-click unsubscribe is not a hard suppression, and transactional order/Case/refund mail ignores optional preference state. The worker reserves the per-recipient cap only for optional mail, preserves a configurable portion of the shared global cap for transactional mail, and rolls back unused quota reservations on pre-provider deferral or a stale/ineligible provider start. The locked provider-attempt operation must recheck recipient eligibility after quota work and immediately before stamping the provider clock; only that exact successful operation permits the outbox caller to bypass the direct-send helper's duplicate eligibility lookup. Quota deferral is allowed only before the provider-attempt clock starts; completion is allowed only after it starts. Structured rows remain rejected until their reviewed renderer conversion lands. These preparation functions and the worker conversion are not evidence that producers, webhook receipts, export/deletion, retention/health, dedicated roles, or the five-table policyless RLS activation are complete. Production release ordering is strict: `Email Delivery Ledger Preparation Production` must apply and record only `20261025010000_prepare_email_delivery_ledger` while leaving `20261025020000_fence_email_provider_and_account_deletion` pending; only a later, separately approved `Email Provider Deletion Fence Production` run may apply the fence. The first fence attempt (`40273784977`) correctly stopped read-only because Production had neither predecessor migration; never weaken that pending-set gate or treat a later repository migration as proof its predecessor is already live.
- **Staged email grant-audit contract**: the global runtime-grant audit must derive its expected email functions from the exact checksum-pinned `_prisma_migrations` state, not merely from migrations present in the source tree. In the preparation-only state it requires the 12 preparation functions, excludes the four account-deletion-fence functions and the later hard-suppression function, and treats the preparation helpers as runtime-private. After the account-deletion fence it adds exactly those four functions while still excluding `grainline_email_hard_suppression_apply`; only the applied eligibility fence adds that final function. The byte-pinned manual-resolution allowlist is the only accepted zero-step ledger exception. CI must rebuild the full chain and run the real grant audit at all three stages, including with the successor source restored but still pending at the middle stage. A Production workflow that reaches its exact postflight but fails only this audit has already applied and recorded its migration; recovery must use the workflow's applied-state restart path and must never re-execute the migration transaction manually.
- **Email provider/account-deletion fence behavior**: migration `20261025020000_fence_email_provider_and_account_deletion` makes active legacy outbox enqueue, provider start, and account deletion share one transaction-scoped advisory-lock protocol. The migration is one explicit transaction: it repairs historical seller-fanout source pairs from their deterministic dedup identities, safely retires only non-ambiguous orphans, and refuses the entire migration when an active provider attempt has no recoverable source owner. Release the migration before its compatible app commit so old code never calls missing functions. Its only authorized Production path is `Email Provider Deletion Fence Production`, bound to exact main and exact-main CI/proof workflows; both email-fence workflow files must remain in the Notification proof's PR and main path filters so a workflow-only correction produces the exact-commit proof required by the Production binder. It applies only the immutable fence migration, supports commit-before-ledger restart recovery, reads back exact function bodies/owners/ACLs plus sanitized source-resolution counts, and then runs the global grant audit. If the reviewed `20261025030000_fence_email_provider_and_eligibility_changes` successor is already present in source but still unapplied, this historical release accepts only the exact checksum-pinned two-migration repository suffix, requires both migrations pending before mutation, and leaves only `20261025030000` pending afterward; it must never apply or ledger-record the successor as part of the predecessor run. Lock stable recipient/source-owner account keys first, then exact/Gmail-canonical recipient keys in sorted order, and only then mutable outbox rows; never hold database locks across Resend I/O. Enqueue must stay one fixed database statement that rechecks recipient, preference, suppression, and source eligibility before inserting; do not replace it with a separate advisory-lock call plus Prisma insert. Provider start reads immutable identity, takes the same key set, locks and re-reads the claimed row, and only then stamps `providerAttemptGeneration`. Account deletion must call the fence inside both blocker checks, retain its transaction until redaction/anonymization commits, and refuse deletion while a provider attempt is ambiguous. Definitive provider rejection may clear the marker; retryable/unexpected results retain it even on `DEAD` rows until the reviewed 23-hour idempotency boundary. Source-maker ownership is database-derived from the closed `seller_broadcast` and `followed_maker_new_listing` source pairs. This migration covers account deletion only: ban/suspension, current-email changes, optional-preference disable, signed unsubscribe, and provider hard-suppression writers must adopt the same helper before email-table RLS activation. Structured producers remain disabled until their separately reviewed lifecycle prerequisite is live.
- **Email eligibility/account-deletion lock order**: every function that both mutates `User` eligibility and enters the email account/address advisory fence must lock the relevant `User` row or rows first, then stable account keys, then address keys, and only then mutate. This applies to Clerk identity sync, notification preference changes, signed unsubscribe and staff ban. Multi-row address matches must lock `User` rows in deterministic `id` order. New-account identity creation must lock any current exact address owners before address keys, while same-address brand-new accounts continue to serialize on the advisory key. Do not restore unlocked email reads before the fence: they both invert account deletion's row-first order and fence a stale address during concurrent email changes. The full-chain PostgreSQL 17 scenario must keep proving both account-deletion-first and eligibility-mutation-first execution for all four authorities.
- **Email provider/eligibility fence behavior**: migration `20261025030000_fence_email_provider_and_eligibility_changes` extends the same protocol to every reviewed active-to-ineligible writer: ban, current-email change, optional email-preference updates, signed unsubscribe, and signed Resend bounce/complaint/provider-suppression handling. After the C-1177/C-1181 forward correction, account-linked writers lock the relevant `User` row before the stable account key and old/new exact and Gmail-canonical address keys; signed unsubscribe locks matching `User` rows in deterministic id order before the complete sorted address-key set. Provider hard suppression remains address-scoped because it does not wait on or mutate `User`. Signed unsubscribe must acquire its database fence before newsletter or suppression writes and retain the transaction through all three mutations. Hard suppression is one fixed database statement that preserves direct Resend BOUNCE/COMPLAINT evidence over weaker provider-suppressed evidence and deactivates matching newsletter subscriptions atomically. The race contract is deterministic: a committed provider-start first permits that already-in-flight attempt and makes the eligibility writer wait; a committed eligibility change first makes provider-start wait, recheck, and return `ineligible`. Its only authorized Production path is `Email Provider Eligibility Fence Production`, bound to exact main and every exact-main push workflow; it applies only the immutable eligibility-fence migration, supports commit-before-ledger restart recovery, reads back exact dependency owners/function bodies/ACLs plus the ledger, and runs the global grant audit. Release the migration before promoting an app build that calls `grainline_email_hard_suppression_apply`. Do not add a new email eligibility writer without the same helper and both-interleaving PostgreSQL proof.
- **Email outbox template metadata**: every `enqueueEmailOutbox()` / `enqueueEmailOutboxOnce()` caller must pass a stable `templateName` from `EMAIL_OUTBOX_TEMPLATE_NAMES`. `EmailOutbox.templateName` and `templateVersion` are persisted for support/debugging so in-flight jobs remain traceable after template code changes. Bump `EMAIL_OUTBOX_TEMPLATE_VERSION` only for intentional queued-template behavior changes that support should be able to distinguish later.
- **Email outbox HTML bound**: `EmailOutbox.html` is capped at 200,000 code points in `enqueueEmailOutbox()` and bounded by `@db.VarChar(200000)` in the schema. Do not remove the write-side cap or widen the DB column without a separate retention/storage review.
- **JSON column bounds behavior**: raw-managed DB CHECK constraints cap new writes to bulky JSON columns (`notificationPreferences`, `AdminAuditLog.metadata`, `OrderItem.listingSnapshot`, `OrderItem.selectedVariants`, `OrderShippingRateQuote.rates`, `OrderPaymentEvent.metadata`, `EmailSuppression.details`, and `CronRun.result`). Keep those columns for compact, shaped snapshots only; do not persist full provider payloads or unbounded user content in them. Existing historical rows outside the validated notification-preference shape still require production data scans before validating the other size constraints globally.
- **Notification/webhook retention behavior**: daily `notification-prune` deletes read notifications older than 90 days, unread notifications older than 365 days, terminal email outbox rows after 30 days, and processed Stripe/Resend/Clerk webhook idempotency rows older than 90 days. Failed/unprocessed webhook rows are intentionally retained and surfaced by ops-health.
- **Checkout stock reservation retention behavior**: `/api/cron/checkout-stock-reservations` restores stale active reservation rows and prunes only terminal `COMPLETED`/`RESTORED` reservation rows after the 30-day Stripe replay/debug window. Do not delete active `RESERVED`/`SESSION_CREATED` rows through retention cleanup because they may still own stock that must be restored first.
- **Moderation retention disclosure behavior**: Privacy Policy retention copy must truth-match current `UserReport`/`Block`/report-resolution behavior. Do not promise a fixed moderation-record purge window unless a matching cron/migration exists; current behavior retains moderation and trust-and-safety records as needed while account deletion removes or anonymizes personal data where legally permitted.
- **Notification-prune side-job behavior**: `notification-prune` also attempts stale refund-lock release, but refund-lock release failures are isolated through `releaseStaleRefundLocksForPrune()` with Sentry source `cron_refund_lock_release`; they must not fail the notification/email/webhook retention cleanup or be reported as a generic notification-prune failure.
- **Vacation return-date behavior**: seller vacation return dates come from native `YYYY-MM-DD` date inputs, are parsed server-side as noon UTC, and render on public seller profile/shop pages through `LocalDate dateOnly` so the same date is shown consistently without a time component. Vacation messages are buyer-facing text and must pass through `sanitizeText()` plus the 200-character cap before persistence. While the enable-warning panel is open, turning the switch back off must call the same cancel path as the Cancel button.
- **Email delivery behavior**: direct Resend sends retry transient provider/network failures up to three attempts through `emailRetry.ts`; permanent 4xx errors are not retried. Resend can resolve a request with `{ error }` instead of rejecting, so every provider result must pass through `sendEmailProviderRequestWithRetry()` and contain a non-empty provider message ID before the send counts as successful. All attempts for one logical send reuse one idempotency key; queued sends also derive the one-click-unsubscribe timestamp from the immutable outbox creation time so the provider payload stays stable across retries. A welcome-email failure queues only that failed buyer or seller message, never both. Tracking deep links in email must use strict carrier normalization (`UPS`, `USPS`, `FEDEX`, `DHL`) before choosing carrier URLs; unknown carrier text must not be interpolated into external tracking URLs. `htmlToText()` should preserve table cell boundaries for readable plain-text order emails, and the outbox cron drains at concurrency 2 to avoid bursty provider-rate-limit failures.
- **Order confirmation email behavior**: buyer order-confirmed, seller order-confirmed, and first-sale congratulations emails are time-critical transactional emails that must reserve an `EmailOutbox` row with a deterministic order-scoped dedup key before the Stripe completed-checkout webhook asks `processEmailOutboxJobById()` for one prompt attempt. That attempt and the later cron drain share the same generation/token claim, locked eligibility recheck, quota policy, provider-attempt clock, completion/failure authorities, and outbox `dedupKey` as the Resend idempotency key. Only a newly-created row receives the prompt attempt; an exact webhook replay leaves an existing row to its active claim or scheduled recovery. If the outbox reservation fails, the webhook must fail instead of marking the Stripe event processed; a provider failure must leave the row retryable without failing the already-paid checkout. Seller order-confirmed email is always-on; any retained `shouldSendEmail(..., "EMAIL_NEW_ORDER")` call must resolve true through the central policy and must not suppress outbox reservation or prompt worker attempt. Do not reintroduce a route-local `EmailOutbox` claim, direct `sendRenderedEmail()` call, or direct terminal-state mutation in the Stripe webhook.
- **Stripe dispute ops alerts**: `charge.dispute.created` creates the seller notification and also emits a warning-level Sentry message with dispute/order/event/charge context. Keep this separate from buyer/seller notification preferences because disputes have operational deadlines.
- **Signed payment-event authority behavior**: the `OrderPaymentEvent` signed-event path routes platform `charge.refunded` and `charge.dispute.*` writes through the active exact `StripeWebhookEvent` generation, derives the Order from `stripeChargeId`, and locks source event -> charge -> Order -> dispute in that order. Missing signed amount/currency/status fails closed. Dispute ordering uses typed Stripe event seconds; a same-second difference in amount, currency, reason, status, or signed event type records reconciliation evidence and must not create/reopen a Case or notify a participant. Keep the seller dispute Notification in the same database transaction as the source-bound dispute operation. Do not skip signed provider retry/concurrency proof or treat a runtime lease as independent cryptographic signature proof.
- **Generation-fenced refund reconciliation behavior**: seller and blocked-checkout claims attach database-derived claim ID/generation/source/idempotency/component metadata to Stripe refunds. Replay must scan the database-derived PaymentIntent completely within the 20x100 bound, retrieve the exact match with transfer-reversal expansion, fail closed on duplicate/drift/unknown status or a plausible untagged coexistence refund, and bind the evidence digest to every scanned refund plus the retrieved object. The same idempotency scope may retry only before 23 hours; absent/terminal no-effect release requires at least 25 hours. These clocks are UTC timestamp-without-time-zone values written with `AT TIME ZONE 'UTC'`; never restore a session-zone cast. The admin action accepts only a reason and derives the outcome; `OrderRefundReconciliation` remains immutable, FORCE RLS, policyless and table-inaccessible. A failed blocked-checkout webhook has no active lease, so its admin-approved retry/confirmed-effect finalization must use the exact immutable reconciliation ID to derive the source event/generation, require the failed inactive event state, call the owner-private record core, and mark that event processed atomically; never fabricate or race a new lease. If another recovery already moved the claim generation, the stale reconciliation returns dedicated non-retryable SQLSTATE `G6881`; staff refreshes and the next submission prepares and inspects the current claim rather than retrying old evidence. Provider refund identity/status/reversal evidence still crosses the authenticated application boundary because PostgreSQL cannot authenticate Stripe responses. A seller becoming inactive after provider effect but before first local finalization remains an explicit staff-family activation gate, not permission to widen the seller finalizer.
- **Order payment-event ledger bounds**: `OrderPaymentEvent.description` is bounded by `@db.VarChar(5000)` in Prisma. Local first-party refund evidence uses `localRefundEvidenceEventId()` ids and the same bounded description/reason pattern. Keep these caps on all refund/dispute/payout ledger descriptions so provider text cannot bloat the table.
- **Case/message behavior**: buyer-opened cases write `BUYER_OPEN_CASE` audit entries in SQL through `grainline_case_open`, and delivery-date blocks must include the actual eligible date. Message threads preserve history for banned/deleted participants but must show unavailable-account state and block new replies in both UI and the server action. Case detail pages must render the stored `Case.description` as a case summary when no `CaseMessage` rows exist, so system-created Stripe dispute cases do not show an empty thread or fake a user-authored initial message. Buyer/seller case detail pages must use `unavailableCaseMessageRecipientReason()` before rendering `CaseReplyBox`; if the API would reject the party-to-party case reply because the counterparty is unavailable, hide the reply box and show the shared escalation guidance instead. A buyer/seller reply to a `PENDING_CLOSE` case must reopen it to `IN_DISCUSSION` and clear both `buyerMarkedResolved` and `sellerMarkedResolved` so stale consent cannot close a newly active dispute. Case creation, case-message, escalation, and mark-resolved POSTs must reject explicit cross-origin browser headers through `getExplicitCrossOriginPostRejection()` before auth/cron/body parsing/case-state work while still allowing absent-origin cron/server requests. Message inbox/unread queries must exclude archived and blocked counterparties before caps/counts, thread pages should load the latest 200 messages then render them oldest-first, and new durable thread content should clear both participants' archive timestamps so replies/custom-order links are visible again.
- **Fulfillment confirmation behavior**: manual seller shipping updates require a paid Order, both a supported carrier and a valid tracking number. Sellers may move pickup Orders only to `READY_FOR_PICKUP`; they must not self-mark shipped Orders delivered or pickup Orders picked up. Buyer receipt confirmation through `/api/orders/[id]/confirm-delivery` owns both `SHIPPED -> DELIVERED` and `READY_FOR_PICKUP -> PICKED_UP`, rejects unpaid/refunded/disputed Orders and active Cases, and co-commits buyer-authored `ORDER_FULFILLMENT_TRANSITION` audit evidence. This keeps both terminal timestamps and the buyer's Case-window clock buyer-controlled. Seller fulfillment, buyer receipt and seller notes must use the fixed `grainline_order_*` operations; routes must not regain direct Order mutation or audit authority. Fulfillment Notifications and deterministic email-outbox reservations co-commit with the source transition, and only the exact reserved outbox row may be processed after commit. Non-note seller fulfillment mutations must block the Stripe-deauthorization review hold from `orderReviewHolds.ts` in both the precheck and final write predicate, and the seller order page must hide label/manual fulfillment controls while that hold is active. Seller fulfillment and buyer receipt-confirmation POSTs must reject explicit cross-origin browser headers through `getExplicitCrossOriginPostRejection()` before auth/body parsing/mutation work. Case creation and buyer order UI must use `CASE_WINDOW_DAYS`, `caseWindowClosesAt()`, and `isOrderCaseWindowClosed()` from `caseCreateState.ts`; account deletion and listing soft-delete must use that same `CASE_WINDOW_DAYS` value for terminal `DELIVERED`/`PICKED_UP` blockers unless the order was refunded.
- **Public SellerProfile projection behavior**: public RSC pages must select only the seller fields they render. Do not use `include: { seller: true }`, full `SellerProfile` includes, or seller `user.email` as a display fallback on listing detail, browse, seller profile, or similar public pages. Public listing-card queries should use top-level `select` allowlists instead of broad Listing rows with `include: { photos: ... }`; owner checks on public seller/listing pages should compare local `seller.userId`/`listing.seller.userId` to the current local user id instead of selecting Clerk ids. Public seller coordinates are approximate by default: positive radii use a radius-sized grid and null/zero radii use the coarse public grid. Existing map opt-ins are not exact-location consent. An exact public point requires separate current versioned consent stored in `SellerProfilePrivate`; changing the source coordinates, privacy radius, or map opt-in revokes it. Generic public projections still exclude raw coordinate and consent columns. JSON-LD `geo`, public maps, public map cards and browse distance logic may use an exact point only when the database projection proves that current consent; otherwise they use the derived approximation. The homepage, `/map` and `/sellers/map` read map points only through `sellerPublicMapPoints()` / `grainline_seller_public_map_points(integer)`; that operation owns active/map/block/precision predicates and returns no raw source coordinate, consent, or ownership column. Seller and listing detail routes use `sellerPublicLocation()` / `grainline_seller_public_location(text,text)`, which binds the privacy-selected point to an already-visible resource, preserves owner and reserved-buyer access, excludes archived and reciprocally blocked resources, and does not expose pickup geography solely because staff can preview the resource. Browse radius filters use `sellerPublicBrowseNearbySellerIds()` / `grainline_seller_public_browse_nearby(double precision,double precision,double precision)`, which returns seller ids only and owns the public-listing, seller-state, block, precision and distance predicates. Global and blog seller-name suggestions use `sellerPublicNameSuggestions()` / `grainline_seller_public_name_suggestions(text,text,boolean,integer)`, return only seller id/name, preserve the global route's public-listing requirement and the blog route's active-author behavior, and never expose `displayNameNormalized`. Seller sitemap counts and pages use `sellerPublicSitemapCounts()` / `sellerPublicSitemapPage()` and the two matching database functions; outputs are limited to the two counts or seller id/name/updated-at, with separate ordinary-seller and customer-photo predicates. About, homepage statistics and the two Why Grainline pages use `sellerPublicMarketplaceCounts()` / `grainline_seller_public_marketplace_counts()`; it returns only the active public-seller count and the all-profile founding-maker allocation count, preserving the predecessor scopes without exposing seller rows. Metro browse and maker-directory counts use `sellerPublicMetroCount()` / `grainline_seller_public_metro_count(text,boolean,boolean)`; the function owns major-vs-city membership, optional public-listing eligibility, active-seller and reciprocal-block predicates and returns one integer only. Metro maker static paths, rendered cards and nearby areas use `sellerPublicMetroStaticSlugs()`, `sellerPublicMetroMakers()` and `sellerPublicNearbyMetros()` plus their exact database functions; their eligibility contracts intentionally differ, and only the rendered-card operation requires a public listing. Footer city links use `sellerPublicFooterMetros()` / `grainline_seller_public_footer_metros()`; the function preserves the active-seller-or-public-listing predicate, all-listing popularity rank, stable order and ten-row cap without returning the rank. Seller view telemetry uses `sellerPublicViewTarget()` / `grainline_seller_public_view_target(text)` to return only an otherwise-visible seller owner id for self-view suppression; vacation mode deliberately remains visible, and the separate fixed view-record authority still decides whether the write occurs. Similar-maker cards use `sellerPublicSimilarMakers()` / `grainline_seller_public_similar_makers(text,integer)`; the operation proves public, owner or reserved-buyer visibility for the source listing before deriving metro-before-state scope, owns active candidate seller/listing visibility, reciprocal blocks and stable Guild/follower ordering, and returns at most four rendered card rows with no user id or raw geography. Public map cards use `sellerPublicMapCard()` / `grainline_seller_public_map_card(text)`; the operation owns active/map-opt-in eligibility and highest-quality public-listing cover selection and returns only the rendered card fields with no raw coordinate, owner identifier or control field. The public follow endpoint uses `sellerPublicFollowState()`, `createSellerFollow()` and `deleteSellerFollow()` from `sellerFollowAccess.ts` plus their exact database functions. Create derives the actor from transaction-local context, shares the sorted Block-pair lock, revalidates the seller after that lock and returns only the owner id required for a successful post-commit notification. Delete intentionally permits stale cleanup after a seller becomes hidden.
- **Public seller profile page authority**: `/seller/[id]` and `/seller/[id]/shop` read their shared maker header through `sellerPublicProfile()` / `grainline_seller_public_profile(text)`. The database operation owns active-account/public-payment eligibility, active-owner preview and reciprocal-block denial; returns ordered FAQs, public metro labels and `viewerIsOwner`; and excludes the owner id, raw coordinates, exact-consent state and account/Stripe controls. Metadata uses anonymous context. Rendered authenticated pages resolve the local user first and pass only that server-derived id through transaction-local context. The main profile may call the separate narrow `sellerPublicViewTarget()` only after the profile projection succeeds to obtain the owner id needed for message, custom-order, block/report and review-photo filtering actions.
- **Seller listing-detail profile authority**: `/listing/[id]` resolves its rendered seller fields through `sellerListingDetailProfile()` / `grainline_seller_actor_listing_detail_profile(text)` for anonymous, owner and reserved-buyer views, and through `sellerStaffListingDetailProfile()` / `grainline_seller_staff_listing_detail_profile(text,text)` for staff preview. The actor operation derives authenticated context from transaction-local `app.user_id`, preserves reciprocal blocks and current listing visibility, and excludes archived listings. The staff operation requires the isolated staff database session plus an active ADMIN or EMPLOYEE actor; the page must verify the staff PIN before calling it. Do not restore the nested `Listing -> SellerProfile` read or expose the staff operation through the ordinary runtime.
- **Seller similar-listing candidate authority**: `/api/listings/[id]/similar` resolves the source context and bounded 24-row candidate set through `sellerActorSimilarListingCandidates()` / `grainline_seller_actor_similar_listing_candidates(text)`. The operation derives authenticated context from transaction-local `app.user_id`, owns source and candidate public eligibility, reciprocal blocks, cross-seller and price bounds, the first two photos and stable pre-score ordering. The route keeps the existing category, tag, price and title scoring. Do not restore the route-owned `Listing -> SellerProfile` predicate or raw SellerProfile join.
- **Seller quality-score service authority**: the daily quality-score cron obtains each at-most-200 eligible listing batch through `sellerServiceQualityScoreBatch()` / `grainline_seller_service_quality_score_batch(text,integer)` and atomically clears stale scores through `sellerServiceZeroIneligibleQualityScores()` / `grainline_seller_service_quality_score_zero_ineligible()`. The TypeScript scoring formula and bounded Order/Favorite aggregates remain unchanged. Do not restore the service-owned raw SellerProfile join or Prisma relation predicate.
- **Public SellerProfile zero-base-authority target**: application source has zero direct SellerProfile delegate operations, direct writes, relation-backed accesses, raw-SQL accesses, relation-bearing factories and target-opaque base-table callers. Public, owner, participant, staff and service access uses the reviewed fixed operations or database-maintained Listing/BlogPost public-visibility mirrors; do not restore Prisma SellerProfile calls or ordinary-runtime table grants. Policyless ENABLE went live from exact main `b56e226d327347fe155aa07ded0bde999ca929be` through protected run `39869437488`; policyless FORCE followed from exact main `b42cb4993e215bcc7ebaaa9816f4e27e1a50723c` through protected run `39898441606`. The retained FORCE artifact digest is `sha256:5fc4f65a037df843bc3bb5120a14c36cf04406c87c37b86c74b77a9a2b34e4d4`; it records both public and private SellerProfile tables with RLS plus FORCE, zero policies and zero runtime/staff/PUBLIC table or column authority. The canonical role-provisioning script may retain predecessor CRUD only while SellerProfile RLS is cleanly off; policyless ENABLE or FORCE must converge to zero runtime/staff/PUBLIC table and column authority. Preparation, compatible app deployment, ENABLE and FORCE are separate releases. Production FORCE must use `.github/workflows/seller-profile-force-production.yml`, bind exact successful main checks, the accepted ENABLE run and exact compatible live deployment, admit only migration `20261020250000_force_seller_profile_rls`, and preserve sanitized inspector evidence. When the compatible app is newer than the accepted ENABLE workflow, never equate their commits: prove the accepted ENABLE head is an ancestor of the live compatible app commit, and that the live app commit is an ancestor of the exact FORCE release. The completed FORCE run is evidence, not standing authorization for rollback or another Production operation. Exact-map consent writes must derive the active owner from transaction-local `app.user_id`; a caller-supplied matching seller/user pair is not authentication. The workshop map must keep the reviewed non-confidential provider boundary: public Nominatim receives only a broad city/state or ZIP search and never a precise pin or street address.
- **Seller public review-vote target authority**: the review-vote endpoint resolves one exact visible review through `sellerPublicReviewVoteTarget()` / `grainline_seller_public_review_vote_target(text)` with the authenticated local user in transaction-local context. The database operation preserves public, reserved-buyer and owner visibility, returns only reviewer/helpful-count/listing/seller identifiers, and returns no row for an invisible target. Do not restore the nested `Review -> Listing -> SellerProfile` projection or accept a caller-supplied actor id as authentication.
- **ReviewVote owner-boundary behavior**: vote identity is private owner data; public surfaces consume only `Review.helpfulCount`. Owner state reads may retain direct `SELECT` only under transaction-local `app.user_id`. Toggle, export and account-deletion cleanup must stay in the exact actor-bound `grainline_review_vote_owner_*` operations; do not restore direct runtime `INSERT`, `UPDATE` or `DELETE`. Activation may install delete-side count maintenance only after predecessor traffic is drained, because the predecessor route maintains the scalar itself. Hard User deletion must leave surviving Review counts exact, Review deletion must not resurrect a parent, and emergency rollback must remove activation-only count maintenance before restoring predecessor CRUD so scalar updates cannot double. ReviewVote is live as owner-policy ENABLE plus FORCE (run `41078151160`, exact main `12a4dfc49`); rollback and reactivation require executed current-schema proof.
- **Seller participant conversation-listing target authority**: `/messages/new` and the existing message thread composer resolve optional listing previews through `sellerParticipantConversationListingTarget()` / `grainline_seller_participant_conversation_listing_target(text,text)` with the authenticated local user in transaction-local context. The database operation rechecks both active participants, reciprocal blocks, seller participation, seller orderability, active listing status and private-listing reservation, and returns only the listing id/title. Conversation creation and message sending repeat their listing checks atomically. Do not restore the nested `Listing -> SellerProfile` previews or treat the caller-supplied other-user id as authentication.
- **Seller conversation-context listing authority**: an existing message thread resolves its retained historical listing card through `sellerActorConversationContextListing()` / `grainline_seller_actor_conversation_context_listing(text)` with the authenticated local user in transaction-local context. The operation admits only conversation participants or active staff with an unresolved thread report, always returns the bounded retained card when its listing still exists, and separately computes whether that actor may currently open the detail page under archived, owner, public, private-reservation, account and seller-orderability rules. Do not restore the nested `Listing -> SellerProfile` read or hide historical context solely because the current link is unavailable.
- **Seller report-resource target authority**: listing and review report validation uses `sellerActorReportResourceTarget()` / `grainline_seller_actor_report_resource_target(text,text,text)` with the authenticated local user in transaction-local context. The operation accepts only `LISTING` or `REVIEW`, requires an active actor, binds the target to the reported seller or reviewer, preserves public/reserved listing visibility, and lets the reviewer and seller retain access to historical reviews after listing withdrawal. Do not restore the report route's direct `Listing` or `Review -> Listing -> SellerProfile` reads or accept a caller-supplied actor id as authentication.
- **Seller review-creation listing-target authority**: `/api/reviews` resolves the exact listing and seller notification fields through `sellerActorReviewListingTarget()` / `grainline_seller_actor_review_listing_target(text)` before and after review creation. The database operation derives an active actor from transaction-local context and intentionally permits retained private, hidden or archived purchased listings; final permission remains in the atomic order/review eligibility authority. Keep the second lookup after creation so notification fields are fresh, preserve `ownerAccountActive=false` so inactive sellers are not notified, and do not restore nested `Listing -> SellerProfile` reads or add current public-listing predicates that would block historical reviews.
- **Seller staff listing-review transition authority**: admin listing approval and rejection use `sellerProfileStaffListingReviewTransition()` / `grainline_seller_staff_listing_review_transition(text,text,text,text)` through the isolated staff database role. Keep actor authorization, listing and seller row locks, approval account/payout/vacation gates, zero-stock `SOLD_OUT`, required rejection reason, state transition and AdminAuditLog insert in the same database transaction. The ordinary runtime must not execute this operation, and the route must not restore nested `Listing -> SellerProfile` reads or split the audit row from the transition.
- **Seller Guild application state authority**: Guild Member and Guild Master application gates read seller level plus the current verification status only through `sellerOwnerGuildApplicationState()` / `grainline_seller_owner_guild_application_state(text)`. The caller must bind the authenticated local user through transaction-local context; the database operation requires that active owner and the exact seller target. Do not restore broad `SellerProfile` plus `MakerVerification` reads in application routes or server actions.
- **MakerVerification compatible authority boundary**: application code must not use the `MakerVerification` Prisma delegate. Guild Member/Master submission, owner export, account-deletion redaction and staff reads use the purpose-bound operations in `makerVerificationAccess.ts` and `sellerGuildStaffPrivateAccess.ts`. Every application/roster cohort must use an exact count plus bounded keyset page with a unique id tie-breaker; featured makers are an independent cohort and must never be inferred from a capped active roster. Owner operations derive the seller from transaction-local `app.user_id`; the API and dashboard must preserve explicit handmade/standards attestation and reject evidence that is empty after sanitization. Staff transition, Member revocation and Guild metrics wrappers acquire SellerProfile -> MakerVerification -> SellerProfilePrivate locks before invoking their private predecessor implementations; those `_prepared_impl` functions remain unavailable to runtime, staff and PUBLIC. MakerVerification is live as policyless ENABLE plus FORCE (run `41078151160`, exact main `12a4dfc49`), with no direct runtime, staff or PUBLIC table or column authority.
- **Seller bootstrap authority**: `ensureSeller()` must load or create the authenticated owner's seller row through `sellerOwnerBootstrap()` / `grainline_seller_owner_bootstrap(text,text,text)`. The database operation derives the active owner from transaction-local context, uses one `INSERT ... ON CONFLICT DO NOTHING` boundary, lets the existing triggers initialize `SellerProfilePrivate` and the public owner snapshot, and returns only the bounded bootstrap fields. Do not restore application-side `SellerProfile.findUnique()` followed by `SellerProfile.create()`; that race is incompatible with the zero-direct target.
- **Seller staff report-target authority**: the PIN-gated admin reports page resolves seller links only through `sellerProfileStaffReportTargets()` / `grainline_seller_staff_report_targets(text,text[])` on the isolated staff connection. The database operation revalidates the active staff actor, caps the exact requested profile-id set at 50, and returns only seller id/display name. Do not restore a direct shared-runtime `SellerProfile.findMany()` or grant this operation to `grainline_app_runtime`.
- **Seller staff broadcast-target authority**: the PIN-gated admin broadcast list resolves historical seller links and email-label keys only through `sellerProfileStaffBroadcastTargets()` / `grainline_seller_staff_broadcast_targets(text,text[])` on the isolated staff connection. The database operation revalidates the active staff actor, caps the exact requested broadcast-id set at 50, and returns only broadcast id, seller id, seller user id and display name. Do not restore a nested `SellerProfile` relation in the shared-runtime broadcast query or grant this operation to `grainline_app_runtime`.
- **Seller staff verification-target authority**: Guild Member and Guild Master approval actions resolve one exact verification through `sellerProfileStaffVerificationTarget()` / `grainline_seller_staff_verification_target(text,text)` on the isolated staff connection. The database operation revalidates the active staff actor and returns only verification status, the seller label and owner-active bit, plus that seller's optional cached Guild metrics. Do not restore nested `SellerProfile` or `SellerMetrics` reads in these approval actions, widen the operation into a list query, or grant it to `grainline_app_runtime`.
- **Seller staff feature authority**: admin feature/unfeature actions use `applySellerStaffFeatureTransition()` / `grainline_seller_staff_feature_transition(text,text,text)` on the isolated staff connection. The database operation revalidates the active ADMIN, denies self-featuring, locks the target, applies the public eligibility/expiry transition and writes the matching audit row atomically. Do not restore separate `SellerProfile` reads/writes or an application-side audit transaction.
- **Case message race behavior**: case-message creation goes through `replyToCaseWithFixedAuthority()`, which keeps the case status update and the message in one fixed operation guarded by the status read before the message. If cron or another actor changes the case first, return a conflict instead of appending a message to a resolved/closed case.
- **Case text bounds**: sanitize replies through `normalizeCaseMessageBody()` before persistence, then enforce both 5,000 Unicode code points and the database authority's 20,000 UTF-8-byte ceiling. Sanitize opening descriptions through `normalizeCaseDescriptionBody()` and enforce the authority's 20-to-2,000-code-point range plus 8,000-byte ceiling. Case-message page and export readers must validate the same durable reply bounds; JavaScript UTF-16 `.length` is not an authority boundary and can reject valid emoji-heavy rows or miscount the opening-description minimum.
- **Form JSON/error observability**: listing form hidden JSON fields must parse through `formJson.ts` and branch on the returned shape before use. Do not reintroduce bare `catch {}` in client/listing paths; expected non-fatal failures should leave contextual console or Sentry evidence.
- **Request correlation behavior**: middleware owns `x-request-id`. It should preserve safe incoming IDs, generate one otherwise, forward it to downstream route headers, emit it on middleware responses, and tag Sentry with `requestId`.
- **Observability signal behavior**: cart and checkout API unexpected failures should capture tagged Sentry exceptions, and token/HMAC rejection telemetry must avoid raw tokens and PII. Clerk webhook requests must not call shared Sentry/Redis failure-spike telemetry before Svix verification; provider-authentic reservation and handler failures retain bounded telemetry. Stripe and Resend still have older pre-verification telemetry and require a separate class-wide resource-amplification audit before treating that pattern as safe. Route-local webhook console output must pass through `sanitizeEmailOutboxError()` rather than logging raw errors or raw `.message` strings. Shared rate-limit Redis outages should capture Sentry evidence with fail-open/fail-closed policy context without logging raw keys.
- **Performance/cache behavior**: listing detail and seller profile rating displays read persisted `SellerRatingSummary` through `getSellerRatingMap()`; do not reintroduce seller-wide `Review` aggregation on those renders. Review create/edit/delete paths that refresh `SellerRatingSummary` must call `revalidateFeaturedMakerCaches()` after the successful write so cached homepage featured-maker rating/order state does not linger. Homepage and browse include auth/block/saved/personalized state, so avoid blanket whole-page caching there unless the personalized pieces are isolated. Raw image tags that remain on high-traffic surfaces should carry intrinsic dimensions to avoid layout shift. When `generateMetadata()` and a page component need the same non-viewer-specific server resource, use a React `cache()` loader instead of duplicating Prisma reads; `/seller/[id]` uses `getSellerProfileForPublicPage()` for the seller row, `getSellerProfileListingPreview()` for the public listing preview/fallback OG image rows, and `/listing/[id]` uses `getListingForDetailPage()` for this. Keep viewer-specific reads such as auth, block lists, favorites, follows, and stock notifications outside those shared loaders.
- **Sentry user context behavior**: middleware sets Sentry user context to the authenticated Clerk user ID only. Do not add email, IP, names, or other PII to Sentry user context.
- **Sentry/email telemetry behavior**: public support/data-request routes, newsletter subscribe/confirm routes, email suppression failures, Resend webhook processing, and the central email send helper must not send raw email addresses or raw provider error objects to Sentry `extra`, `tags`, `contexts`, user context, console logs, or webhook diagnostic JSON. Use `hashEmailForTelemetry()` from `src/lib/privacyTelemetry.ts` when correlation is needed, prefer `subjectLength` over raw subject text in central email failure telemetry, sanitize duplicate route-level console logging and Sentry exception messages/stacks with `sanitizeEmailOutboxError()` or `logServerError()`, store only safe Resend webhook metadata (`type`, `svixId`, recipient count/hashes) in suppression `details`, sanitize Resend webhook `lastError`, and keep regression coverage in `tests/privacy-telemetry.test.mjs` plus `tests/account-privacy-observability.test.mjs`. `sendRenderedEmail(..., { throwOnFailure: true })` must throw for invalid recipients, missing provider config, hard delivery suppression, and inactive recipients so outbox/support/legal callers cannot mark skipped delivery as sent; provider-send failures rethrown from the central helper must be sanitized errors so downstream duplicate captures cannot persist raw Resend/network messages or stacks. Production Sentry init must resolve DSNs through `resolveServerSentryDsn()` / `resolveClientSentryDsn()` so missing DSNs fail loudly in production instead of silently disabling telemetry.
- **Resend webhook retry behavior**: `/api/resend/webhook` must return a retryable non-2xx response with `Retry-After` when an event reservation is still `in_progress`; returning 200 would tell Resend to drop a bounce/complaint if the active handler crashes before `processedAt`. Failed webhook processing clears `processingStartedAt` so retries can reclaim the event immediately, multi-recipient suppression/failure tasks use `Promise.allSettled()` with per-recipient Sentry evidence before the route returns 500 for provider retry, and transient delivery delays stay observable without permanently suppressing the recipient. The signed webhook receipt lease is represented by `ResendWebhookEvent.processingStartedAt` without a delivery-worker `claimToken`; those fields belong to separate protocols. Migration `20261027010000_restore_resend_webhook_receipts` replaces the incompatible equality constraint introduced by the delivery-ledger preparation with a one-way invariant: a delivery-worker `claimToken` requires `processingStartedAt`, while a signed webhook may hold a timestamp-only lease. Do not tighten that invariant unless the route, retry protocol, production data and full-chain behavior proof are migrated atomically.
- **Profanity telemetry behavior**: profanity/moderation checks are log-only unless the route explicitly blocks publish. They must use `captureProfanityFlag()` from `src/lib/profanityTelemetry.ts`, passing only bounded internal IDs and `matchCount`. Do not `console.error` raw `[PROFANITY]` lines, `matches.join(...)`, submitted message/comment/body text, or raw matched words. `containsProfanity()` must normalize NFKC, strip bidi controls including U+061C, strip zero-width chars/null bytes, and fold the same Cyrillic confusables as the write-path sanitizer before matching.
- **Public account-state route behavior**: routes kept public for anonymous UX but able to see a Clerk session, such as `/api/me`, `/api/cart`, `/api/search/suggestions`, `/api/follow/[sellerId]`, and recently-viewed/feed/count-style endpoints, must enforce banned/deleted users inside the route with `ensureUserByClerkId()` or an equivalent `accountAccessErrorResponse()` path before returning user-specific data.
- **Internal redirect behavior**: auth redirects, accept-terms redirects, and Stripe Connect return URLs must flow through `safeInternalPath()` / `safeInternalReturnUrl()`. Keep the encoded-prefix guard that rejects raw or decoded protocol-relative/backslash prefixes (`//`, `/\`, `/%2F`, `/%5C`, double-encoded variants) and control characters in the path prefix while preserving ordinary internal query/hash values.
- **Clerk webhook email behavior**: user webhooks must sync only the address whose ID matches `primary_email_address_id`. If the primary ID/address is missing or empty, log Sentry context and skip the email update instead of falling back to `email_addresses[0]`; Svix verification failures should also be Sentry-captured before returning 400. On `user.created`, the webhook clears only same-email `EmailSuppression` rows with `source: "account_deletion"` so a user can intentionally re-sign up with the same address; bounce/complaint/manual suppression rows must remain intact. Welcome emails reserve `welcomeEmailSentAt` with an atomic `updateMany(... welcomeEmailSentAt: null ...)` before direct send side effects so retries cannot send duplicates.
- **Email address normalization behavior**: durable user email writes, Clerk webhook primary email resolution, newsletter signup, unsubscribe tokens, email suppression writes/lookups, and account-deletion suppression keys all normalize addresses with trim + NFC + lowercase before persistence or signing. Do not reintroduce raw `.trim()`-only user email writes; otherwise NFD/NFC OAuth variants can split accounts or bypass suppression/unsubscribe state.
- **Email plaintext rendering behavior**: HTML email bodies escape user content through `normalizeUserText()` before rendering. Plain-text fallbacks from `htmlToText()` must also strip decoded bidi, zero-width, and null characters after HTML entity decoding, because numeric entities like `&#x202E;` can otherwise reintroduce invisible spoofing controls into plaintext email. `htmlToText()` must remove `<head>`, `<style>`, `<script>`, and any decoded tags after entity decoding so escaped user text cannot reappear as raw-looking markup in plaintext emails.
- **Message route/action account-state behavior**: message list/read/stream routes must verify current-user conversation participation before returning message rows. Message thread server actions that mutate thread state or send messages must reject banned/deleted local accounts inside the action, not only through middleware. Normal message-thread sends must re-load conversation participation, sender/counterparty account state, and reciprocal `Block` rows inside the fixed `sendActorOrdinaryMessage()` operation before writing the message; notification/email side effects must use the recipient id returned by the committed transaction. Empty message submissions with no valid first-party attachments must return an error before conversation lookup/update work so forged posts cannot bump thread `updatedAt`. Thread headers and context cards should render public seller/listing links only when the counterpart/listing is still viewable; use `otherUnavailableReason`, `stripeAccountSupported`, and `canViewListingDetail()` instead of unconditional `publicSellerPath()` / `publicListingPath()` links. Non-critical custom-order/message email failures should be Sentry-captured with conversation/user IDs, not swallowed silently. Staff reported-thread review is read-only for custom-order creation; `ThreadMessages` must receive an explicit `canCreateCustomListings` gate when the viewer is not an ordinary buyer/seller participant. Seller-facing buyer labels in sales/custom-order surfaces should use `sellerFacingUserLabel()` so internal deleted-account placeholder emails never render to sellers.
- **Case route/UI behavior**: case email/notification side effects, case-resolution audit logging, and refund-lock/orphaned-refund remediation updates are non-blocking, but they must not be silent. Capture failures to Sentry with bounded case/order/refund IDs and no buyer/seller email payloads. Buyer/seller case detail pages must derive escalation-button visibility from `caseEscalationAvailable()`, matching the API rule: `OPEN`/`IN_DISCUSSION` cases can escalate when the timer has unlocked, or immediately when the counterparty account is suspended/deleted/missing. The isolated lifecycle correction (not live) extends immediate unavailable-counterparty relief to `PENDING_CLOSE`, and the UI already offers it, but `grainline_case_escalate` still rejects that status with a 409; available participants still object by replying. A prior resolution mark must not hide that relief. `OPEN` cases must not show mark-resolved controls. Preserve the compatible-reader and production release gates in `docs/case-lifecycle-correction.md`.
- **Resend webhook config behavior**: `/api/resend/webhook` requires both `RESEND_WEBHOOK_SECRET` and `RESEND_API_KEY` through `resendWebhookConfig.ts`; do not restore the `"re_webhook_verify_only"` placeholder because it masks production config drift.
- **Recently-viewed privacy behavior**: `rv` is a client-readable cookie and must be cleared on account deletion, explicit sign-out, signed-out auth transitions, and signed-in user switches. `RecentlyViewedAuthBoundary` owns the cross-redirect/user-switch cleanup using `RECENTLY_VIEWED_USER_STORAGE_KEY`; sign-out UI should call `clearSignedOutLocalAccountState()` before `signOut()` for immediate cleanup of recently viewed, anonymous cart, and cart session state.
- **UI/runtime state behavior**: stock notification toggles should trust the server `subscribed` response via `stockNotificationState.ts`; review uploads should route through `reviewPhotoState.ts` so duplicate/capped/empty upload outcomes are visible, and locked review editors must render read-only and disable review-photo uploads because the server will reject changes after a seller reply; message stream preflight failures should be structured JSON and client fallback polling must stop on terminal 401/403/429 states instead of looping silently. `ActionForm` success/error events include `detail.formId`; message-thread refresh and composer clearing must filter to the message composer form id so unrelated forms on the page cannot clear drafts or trigger thread fetches.
- **Small UI async behavior**: review submission stays single-flight while in progress, case replies must catch network failures and clear loading state, broadcast history loads should abort on cleanup, message-thread fallback polling should abort in-flight requests on cleanup, and edit-photo reorder callbacks should not show stale success/error state after unmount or a newer reorder. Search suggestions and header badge/account loaders use abort/request-token latest-wins behavior; recently viewed and saved-address loads abort on unmount; Buy Now checkout keeps the modal mounted after first open. Invalidate stale replies and observe the checkout rollback/resume window above. Preserve a paid or pending response even after a lock clears. Never cancel a reused session on passive unmount. Cart multi-seller checkout must recover completed seller sessions from server-side checkout state, must not persist Stripe client secrets, and must rollback only unpaid/pending session ids from the explicit back-to-shipping action; after any seller payment completes, the cart should not offer the pre-payment rollback-to-shipping path.
- **Public discovery determinism behavior**: public listing/blog/seller discovery routes that page with `skip`/`take` or cap with SQL `LIMIT` must order on a unique deterministic suffix before the cap, and out-of-range public page params must be clamped before fetching rows and rendering pagination. Browse `tag=` query params must pass through `normalizeTags(..., 10)` before Prisma filters or filter UI preservation, and client filter components should import the browser-safe `tags.ts` path backed by `textNormalization.ts`, not pull `sanitize-html` into browse filter bundles. Browse location/radius raw SQL pre-passes must filter to public seller state, active public listings, and viewer block lists before returning seller IDs to Prisma. Browse no-results featured fallbacks must respect viewer block exclusions. The homepage hero is a local decorative asset and performs no listing-discovery query. Public map/metro/commission URL params should parse through bounded helpers; metro overflow CTAs must pass real coordinates instead of internal metro IDs. `/map` city-link content, `/sellers/map` approximate pins, and `/makers/[metroSlug]` seller/nearby-city rows must apply `getBlockedSellerProfileIdsFor()` before capped public results. Seller profile tag chips must be backed by `/seller/[id]/shop?tag=` filtering, and shop sort/category/status/page links must preserve or intentionally clear `tag`. Commission near-me raw SQL must mirror `openCommissionWhere()` buyer account-state filters and block filtering in both select and count paths before `LIMIT/OFFSET`, use row-local `LEFT JOIN LATERAL` interest counts instead of pre-aggregating all `CommissionInterest` rows, and capped commission lists/interests need stable id tie-breakers. Search/autocomplete components mounted in more than one responsive slot must use instance-scoped listbox/option IDs, combobox/listbox semantics, and latest-request-wins suggestion fetches.
- **Private/admin pagination behavior**: private and admin pages that expose user-entered `page` params must parse through bounded helpers, count before fetching, clamp to the available page range, and keep a unique deterministic tie-breaker such as `id desc` in the `orderBy` chain before applying `skip`. Do not let invalid or huge page params flow directly into Prisma `skip`. Admin users, audit logs, broadcasts, reviews, and support active queues should follow this count/clamp/fetch pattern; support active counts must come from an exact count query, not the current page length. Admin queues that intentionally use a fixed `take` instead of pagination must still cap rows, end ordering with a unique tie-breaker, and keep a matching schema/migration index for the filter/order shape.
- **Status label behavior**: case and fulfillment status labels should flow through `caseStatusLabel()` and `fulfillmentStatusLabel()` instead of ad hoc `status.replaceAll("_", " ")` in buyer/seller/admin order and case surfaces, so copy stays consistent when enum labels need product-specific wording.
- **Stock notification scope and authority**: back-in-stock subscriptions are intentionally for public-detail `IN_STOCK` listings only, including both `ACTIVE` zero-stock and ordinary `SOLD_OUT` zero-stock states. Listing pages use `stockNotificationAvailable()` and must not hide the control merely because status is `SOLD_OUT`. All application access belongs in `src/lib/stockNotificationAccess.ts`; do not restore direct delegates elsewhere. Subscribe is a fixed actor-bound operation that rejects self-subscription and reciprocal blocks while serializing on the same sorted user pair as Block creation. Block creation co-commits cleanup in both directions, and the final restock claim rechecks the block under the conflicting pair lock. Sellers receive only bounded counts for listings they own; restock discovery returns only opaque subscription IDs. Preserve the full-chain predecessor regression and both winner orders of the subscribe-vs-block and claim-vs-block PostgreSQL race proofs.
- **Listing review seller-card authority**: `listing/[id]/page.tsx` already loads and authorizes the listing seller. Pass its seller reply name/avatar and `viewerIsSeller` result into `ReviewsSection`; do not restore a second direct `SellerProfile` read or a second Listing-to-SellerProfile ownership query in that component.
- **Seller metrics identity authority**: seller metrics must read the target profile's `userId` and UTC-normalized creation clock through `grainline_seller_service_metrics_identity(text)`. Preserve inactive and historical targets; this service lookup is not a public-visibility gate. Validate the one-row result and do not restore direct `SellerProfile.findUnique()` access in `metrics.ts`.
- **Seller service identity authorities**: the signed Clerk welcome flow must read only the optional seller display name through `sellerWelcomeDisplayName()` / `grainline_seller_service_welcome_name(text)`. Block cleanup must derive only the two exact reversed buyer-user/seller-user/seller-profile checkout targets through `blockedPairCheckoutTargets()` / `grainline_seller_transaction_blocked_pair_targets(text,text)`. Both preserve hidden/inactive seller rows because neither predecessor lookup was a public-visibility gate. Validate every returned scalar and pair; do not restore direct `SellerProfile` lookups in the Clerk webhook or checkout-session expiry helper.
- **Header/accessibility behavior**: header logo links should keep explicit `aria-label="Grainline home"` copy, the root skip link should reveal on `focus-visible`, and `UserAvatarMenu` should rely on `/api/me` avatar/image props instead of subscribing to Clerk `useUser()` for a fallback image.
- **Popover/motion accessibility behavior**: header/account/badge popovers should expose `aria-controls`/expanded state, use dialog semantics for plain link/button popovers instead of ARIA menu semantics, and close when keyboard focus leaves them. Animated close handlers must no-op while already closed and clear pending close timers before reopening so outside-click/Escape paths cannot poison the next open state. Homepage hero media is one static decorative `next/image` photograph with empty alt text and `aria-hidden="true"`, not interactive or animated media; do not restore tiled or scrolling hero motion. Other decorative homepage motion, including scroll cues if reintroduced, must provide reduced-motion opt-outs. Scroll-reveal wrappers must keep content visible in SSR/no-JS markup and may hide/reveal content only after client-side observation is available. Admin mobile navigation stays semantic navigation with `aria-current="page"` instead of tab roles.
- **CSP report observability**: `/api/csp-report` may still return 204 for malformed browser/provider reports, but parse failures must be Sentry-captured with non-PII context after rate limiting. Do not restore a bare catch around report parsing.
- **Clerk Turnstile CSP behavior**: Clerk bot protection depends on Cloudflare Turnstile. Keep `https://challenges.cloudflare.com` allowlisted only in the required CSP directives (`script-src`, `script-src-elem`, `frame-src`, and `connect-src`); do not replace it with wildcard Cloudflare hosts or broader script/frame allowances.
- **Rate-limit UX behavior**: `rateLimitResponse()` returns structured `RATE_LIMITED` payloads with `retryAfterSeconds`, `retryAt`, `Retry-After`, and human retry copy. High-signal checkout/admin routes, blog search/suggestions, user reports, and message streams should use it instead of bare route-local 429 JSON so retry metadata stays visible. UI fetch code should surface that message through `readApiErrorMessage()` on non-OK responses. Fire-and-forget listing analytics telemetry should favor no-op success over user-visible 429 responses after rate limits trip.
- **HTTP status helper behavior**: `src/lib/httpStatus.ts` owns shared named HTTP status codes. Shared API helpers, `/api/health`, touched account-state routes, and high-signal webhook/ops-health/checkout/refund/label/case-resolution/shipping-quote telemetry paths should use `HTTP_STATUS` instead of route-local numeric literals so Sentry failure-spike statuses and response statuses stay aligned. Broad ordinary route-local numeric cleanup remains lower-risk consistency work unless the route is already being touched.
- **Cron monitor behavior**: App Router cron routes wrap successful auth requests in `withSentryCronMonitor()`. `/api/cron/ops-health` runs hourly and warns on failed `CronRun` rows from the last 24 hours, completed cron rows whose bounded result payload has non-empty `failures` or `errors` arrays, stale `RUNNING` cron rows older than 30 minutes, stale email outbox jobs, dead email outbox jobs, overdue support requests, failed or reclaimable unprocessed Stripe/Resend/Clerk webhook rows, and failed or stale `AccountDeletionSideEffect` cleanup rows. When ops-health finds actionable issues it returns 503 after recording the completed `CronRun`, so the Sentry cron monitor also shows an unhealthy check-in instead of a green 200.
- **Webhook failure aggregate behavior**: `/api/cron/ops-health` counts unprocessed Stripe/Resend/Clerk webhook idempotency rows with `lastError` set, null `processingStartedAt`, or a stale `processingStartedAt` older than the route's reclaim window. Clerk feeds `recordWebhookFailureSpike()` only after valid Svix authentication, for reservation or handler failures with bounded provider IDs/event types; missing config/headers, oversized bodies, and invalid signatures return locally without request-driven shared telemetry. Stripe, Stripe v2, and Resend retain the historical pre-verification pattern pending the separately recorded resource-amplification review; do not copy that pattern into new routes. Stripe webhook failed-row `lastError` values must go through `stripeWebhookEventLastError()` before persistence so raw emails, URLs, provider object IDs, cuids, tokens, and card-last4 fragments are not stored in idempotency rows. Any idempotency-row pile is actionable and returns an unhealthy ops-health response; do not prune these failed rows through retention cleanup.
- **Resend recipient-failure behavior**: classify signed delivery events through `resendRecipientAction()`. Only `email.bounced` events whose signed payload says `Permanent` create `BOUNCE` suppression; transient and undetermined bounces remain observability evidence. `email.complained` creates `COMPLAINT` suppression. `email.suppressed` means Resend refused delivery because the address is already on its provider suppression list; keep it as a hard delivery block with `source = 'resend_provider_suppressed'` without labeling it as a recipient complaint or overwriting stronger direct `resend` complaint/permanent-bounce provenance. Multi-recipient webhook work must settle every recipient, keep the receipt retryable if any recipient fails, and remain idempotent when already-completed recipients replay. `email.failed` reports provider, configuration, quota, invalid-message, or recipient failures without proving an address-level hard bounce; record privacy-safe observability and complete the receipt without suppressing the recipient. `email.delivery_delayed` remains an observed temporary delivery state and does not suppress. Legacy `source = 'resend_transient_failure'` rows are invalid predecessor evidence and must remain excluded from every suppression lookup until migration `20261023040000_repair_resend_failed_event_suppressions` removes them and empties the obsolete `EmailFailureCount` table. That migration must acquire `EmailFailureCount` before `EmailSuppression`, matching account deletion, and its protected release must run the restart-safe SQL transaction before recording it applied in Prisma's ledger. Keep the empty compatibility table until account export, account deletion, and rollback consumers are removed together; do not drop it in the C-715 recovery. Failed or unprocessed `ResendWebhookEvent` receipts remain retained for provider replay and ops-health; do not prune them as part of C-715 recovery.
- **Cron run claim behavior**: `beginCronRun()` may reclaim stale failed run IDs, but reclaim create retries are explicitly capped and emit a Sentry warning before returning a skipped run. Failed-run reclaim must delete with a conditional `id + status: FAILED + startedAt` predicate (currently `deleteMany`) so a concurrent retry cannot delete another worker's fresh `RUNNING` replacement row. Do not reintroduce primary-key-only reclaim deletes or unbounded recursion in cron-run locking.
- **Sitemap index behavior**: `/sitemap_index.xml` is the crawler-facing sitemap index served by `src/app/sitemap_index.xml/route.ts` and lists every chunk produced by `generateSitemaps()` in `src/app/sitemap.ts`. `/sitemap/0.xml` is only static + metro/category/index routes. Sellers, seller customer-photo pages, blog posts, commission requests, and listings each get first-class chunks through `sitemapChunkForId()` so high-volume non-listing content is not silently dropped from chunk `0`. Seller chunks cap at 25,000 seller rows because each seller emits profile + shop URLs; other one-url row sources cap at 50,000; listings remain 5,000 per chunk. `robots.txt` advertises `/sitemap_index.xml`. Do not put a custom route at `/sitemap.xml` — Next.js reserves that path for the chunked `MetadataRoute.Sitemap` convention and a route file there fails the Turbopack build with "Conflicting route and metadata at /sitemap.xml". Chunk-count math lives in `src/lib/sitemapIndex.ts` and counts every dynamic row source through `sitemapSourceCounts()`; do not duplicate `SITEMAP_CHUNK_SIZE` or dynamic-source ordering in route files.
- **Support/legal request behavior**: `/support` and `/legal/data-request` are intentionally public, geo-allowed, and suspended-account-allowed. They create durable `SupportRequest` rows before attempting notification email, return a request ID through private no-store JSON responses, and leave `emailLastError` evidence if support/legal email delivery fails. New rows start with `SUPPORT_REQUEST_EMAIL_PENDING_MARKER`, clear it only after `emailSentAt` is persisted, and the admin support queue renders that marker as "Needs review" so a send failure plus failed error-update cannot look identical to an ordinary pending send. Signed-in submissions should link `SupportRequest.userId` to the local account without requiring auth; support submissions store optional `orderId` and `listingId` separately so staff, notification email, and account export can distinguish order context from listing context. `/api/account/export` must query support/data-request rows first by stable `userId`, then use current/historical email fallback only for unlinked rows so another signed-in account's request cannot be claimed by email. Historical fallback must use `grainline_user_email_fallback_addresses()` and exclude exact addresses or Gmail-canonical equivalents currently held by another active user. Requester-facing closure evidence text/date are exported, but the internal staff FK is not. Account deletion must use the same stable-user-first and conflict-filtered email matching to unlink and scrub only the deleting account's support/data-request rows without erasing another account's record or the retained status/SLA/closure-evidence process fields. Admins process those records at `/admin/support`; closed support requests are terminal for status changes, and status-transition audit metadata must include previous/new status plus previous/new `closedAt`. Closing a `DATA_REQUEST` must require bounded sanitized `closureEvidence`, stamp `closureEvidenceAt`, and record `closureEvidenceById`; do not put the raw closure evidence text into `AdminAuditLog.metadata`.
- **SupportRequest authority boundary**: all application access belongs in `src/lib/supportRequestAccess.ts`; do not restore Prisma delegates or raw base-table SQL under `src`. Anonymous submission is the only unauthenticated operation and links a user only from transaction-local `app.user_id`. Delivery evidence requires the random one-use capability returned by the exact insert and never exposes that capability to the HTTP client. Owner export derives stable user/current-email/history matches in the database. Staff reads and transitions require both `requireAdminPageAccess()` at the action/page boundary and an active staff actor check in the database. Account deletion drains matching requester and closure-actor rows in bounded restart-safe batches, while health and retention expose only their fixed aggregate/delete contracts. Migration `20261023010000_prepare_support_request_authorities` is live from protected run `39933538640`; compatible application commit `0ec7c793b3e84497de88371c597ca3547e12d8ab` is live as deployment `dpl_G1yHZgGU3KFLNzqA2GqbVWBCSRfg`. Policyless ENABLE migration `20261023020000_enable_support_request_rls` was applied by protected run `39961147411`. C-1150 correction `20261023050000_correct_support_request_email_reuse_privacy` was applied by protected run `40057039732`: stable `SupportRequest.userId` ownership wins, and conflict-filtered historical-email fallback applies only to unlinked rows. FORCE migration `20261023060000_force_support_request_rls` was applied by protected run `40070613144`. Production has policyless ENABLE plus FORCE, zero runtime, staff, or PUBLIC table/column authority, and the reviewed owner-owned fixed-operation catalog. Replays of `scripts/provision-runtime-db-role.sql` must preserve that boundary and fail closed on partial posture.
- **SavedBlogPost owner-policy boundary**: all application access belongs in `src/lib/savedBlogPostOwnerAccess.ts`; do not restore direct `prisma.savedBlogPost` access elsewhere. Every protected operation must set transaction-local `app.user_id` from the server-resolved authenticated user on the same transaction client. The table is strictly owner-scoped: retain owner SELECT, INSERT and DELETE, no UPDATE, and never add a cross-user staff or service policy. Creating a save must remain idempotent and pass the database insert guard, which verifies that the owner is active and the referenced blog post is currently public and orderable while locking the relevant rows so deletion, visibility or block races cannot create invalid saved state. Owner reads and exports may retain the relationship id and timestamp while omitting title, slug and media for a target that is no longer public. Account deletion must delete through the contextual transaction. Migration `20261023070000_activate_saved_blog_post_rls` combined ENABLE and FORCE and is live from exact main `5b48f9dc5f67ec002e16929f40b09be7055f9be6` through protected run `40087080209`; Production has the exact three owner policies, no UPDATE authority, and a runtime-private insert guard. Its generic `owner-table-rls-activation-production.yml` path is exact-main, exact-deployment, predecessor-skew-threshold, sole-pending and catalog bound. Keep the detailed pre-RLS audit outside the public repository while the repository remains public.
- **Cart and CartItem owner-policy boundary**: ordinary cart access belongs in `src/lib/cartOwnerAccess.ts` and must run on its branded transaction client after setting transaction-local `app.user_id` from the server-resolved user. `Cart` ownership is direct through `userId`; `CartItem` ownership is derived from its parent Cart. Owner UPDATE authority is intentionally column-limited: only `Cart.updatedAt` and `CartItem.quantity`, `priceCents`, `priceVersion`, and `selectedVariantOptionIds` may change. Keep `userId`, `cartId`, `listingId`, `variantKey`, identifiers, and timestamps outside that mutation surface. Admin listing removal and seller-owned listing deletion use `grainline_cart_item_admin_listing_cleanup(text)` and `grainline_cart_item_seller_listing_cleanup(text)` through `src/lib/cartServiceAccess.ts`; do not add a cross-user Cart policy. Checkout, signed Stripe completion, shipping, analytics and account-deletion operations retain their existing reviewed authority and same-transaction user context. Durable `CheckoutStockReservation` state, not mutable CartItem rows, is the only stock-restoration source once checkout starts. Migration `20261023080000_activate_cart_cart_item_rls` validates row bounds, applies eight owner policies and combines ENABLE plus FORCE for both tables. It is live from protected run `40098629729`; exact main `49842ba29f16a55fd4712080bdb0c8d8015a8eb7`, CI `40103340938`, and restart-safe closeout run `40106017717` verified the active posture, exact column-level grants, zero pending migrations and no additional production change. Preserve the full-chain behavior, service cleanup, row-lock serialization, cascade, provisioning, production-inspector and FORCE-only rollback proofs for future changes. Keep the detailed pre-RLS audit outside the public repository while the repository remains public.
- **Follow fixed-operation boundary**: all application Follow access belongs behind the reviewed operations in `src/lib/sellerFollowAccess.ts`, the `sellerProfile*Access.ts` family and the existing fanout, broadcast, block and account-deletion authorities. Do not restore direct Prisma/raw-SQL Follow access, generic owner policies, or direct UPDATE. Preserve raw surviving-row counts separately from eligible fanout/broadcast audiences, the shared sorted Block/follow pair lock, the 1,000-target feed cap, unavailable-shop owner counts and both outgoing/incoming deletion cleanup. Follow is live as policyless ENABLE plus FORCE (run `41078151160`, exact main `12a4dfc49`), with zero runtime table authority and an exact 18-function reader inventory.
- **Unicode truncation behavior**: user-visible string caps should use `truncateText()` or `truncateTextWithEllipsis()` from `sanitize.ts`; avoid direct `.slice(0, n)` on titles, descriptions, notification bodies, metadata snippets, attachment names, or admin notes because it can split surrogate pairs. User-visible text entering durable tables should pass through `sanitizeText()` or `sanitizeRichText()` at the write boundary, not only at render time.
- **Unicode database-bound behavior**: PostgreSQL `varchar(n)` limits characters, while JavaScript `String.length` counts UTF-16 code units. Result validators for database-bounded user text must use `isTextWithinCodePointRange()` from `src/lib/textLength.ts`; direct `.length` bounds can reject valid emoji names and titles after the database has accepted them.
- **Money formatting behavior**: transactional email rendering, receipts/order pages, public listing cards, admin/account money surfaces, and AI review prompts pass order/listing currency into `formatCurrencyCents()`. JSON-LD/OpenGraph price amounts use `formatCurrencyMinorUnitAmount()` so zero-decimal currencies are not divided by 100. Commission budget display uses `formatCommissionBudgetRange()`. Do not reintroduce `"$" + cents.toFixed(2)` formatting in email, receipt, notification copy, public/admin/account display, structured data, or AI moderation context, and do not coerce non-finite cents to zero.
- **Pending-review seller messaging**: inventory surfaces show a wait-time banner when listings are held in `PENDING_REVIEW`; keep review-held states explicit so sellers do not interpret AI/admin review as broken stock saves.
- **Pending-review withdrawal behavior**: sellers can cancel a review hold only by moving the listing back to `DRAFT`; do not allow archive/edit/unhide/publish shortcuts while a listing is `PENDING_REVIEW`. Withdrawal actions must use the shared `withdrawReviewBlockReason()` guard and a final `updateMany` predicate with `sellerId`, `status: PENDING_REVIEW`, and `updatedAt`.
- **Transactional email subjects**: built-in subject lines should stay plain ASCII during sender-domain warmup; keep visual/celebratory copy in bodies, not subjects.
- **Case resolution copy**: admin case resolution notifications and emails must use `caseResolutionCopy()` so `REFUND_FULL`, `REFUND_PARTIAL`, and `DISMISSED` stay distinct for buyers.
- **Health check behavior**: anonymous `/api/health` returns only `{ ok }` and is rate-limited/cached internally for dependency probes. Detailed dependency output requires `HEALTH_CHECK_TOKEN` in `Authorization: Bearer ...` or `X-Health-Check-Token`, never in the URL, and the supplied token must be compared through a constant-time SHA-256 digest check (`timingSafeEqual`) rather than string equality. Health responses must set `Cache-Control: private, no-store, max-age=0` and vary on `Authorization, X-Health-Check-Token` so verbose dependency details are not left to framework/proxy cache defaults. The R2 dependency check is intentionally a cheap `HeadBucketCommand` reachability probe only; do not claim it proves upload writes, public custom-domain delivery, CORS, bucket-level object-size controls, or public ListBucket/bucket-listing posture. After R2 credential, CORS, public-domain, or bucket-policy changes, run `npm run audit:r2-upload` with the explicit write/delete confirmation and retain the sanitized artifact alongside Cloudflare dashboard or CLI posture evidence.
- **Admin PIN behavior**: production runtime throws when `ADMIN_PIN_COOKIE_SECRET` is missing. Next production build phase is exempt so env injection can happen at runtime; local/dev may use `ADMIN_PIN_COOKIE_SECRET_DEV` for stable sessions or an ephemeral per-process fallback when that dev secret is absent. Admin PIN cookies must be session-bound (`userId + sessionId + expiry`) so a stolen PIN cookie cannot be replayed from another Clerk session for the same user. `ADMIN_PIN_SHA256_BY_CLERK_ID`, when configured, is authoritative and must fail closed for malformed JSON, malformed digests, or staff users missing from the map; do not silently fall back to the shared `ADMIN_PIN` in that state. This reduces shared-secret blast radius but does not replace Clerk-native staff MFA/breached-password dashboard evidence.
- **Admin auth behavior**: admin pages, admin APIs, and admin server actions must re-check the required `EMPLOYEE | ADMIN` or `ADMIN` role plus suspended/deleted account state at the local access point, not rely only on middleware or the admin layout. Middleware still enforces admin role plus signed Admin PIN for admin API calls and admin server-action POSTs, but page/API/action-level checks are the defense-in-depth guardrail future refactors must preserve. New admin pages should call `requireAdminPageAccess()` from `src/lib/adminPageAccess.ts` before page-level Prisma reads; admin server actions may keep action-specific rate-limited helpers.
- **Admin moderation observability behavior**: staff listing removal must call `expireOpenCheckoutSessionsForListing({ source: "admin_listing_remove" })` after making the listing unavailable. Admin listing-review notifications, Founding Maker grants, custom-order ready emails, admin review rating/photo cleanup, admin email send/notification/audit side effects, and admin verification emails must leave Sentry evidence keyed only by bounded IDs or hashed emails. Do not put admin email bodies, report details, review comments, rejection notes, full media URLs, or raw recipient emails in Sentry extras/tags.
- **Admin listing approval behavior**: approving a `PENDING_REVIEW` listing must re-check seller orderability (`chargesEnabled`, not vacationing, user not banned/deleted) before and inside the final `updateMany` predicate. If the seller became unsellable during review, keep the listing pending and return 409; do not mark it ACTIVE or grant Founding Maker.
- **Notification and text payloads**: notification title/body/link values are bounded and strip bidi controls before persistence; email suppression normalizes addresses with NFC before lowercasing. `dedupScope` means durable source/action idempotency and intentionally omits the UTC day bucket; use it for stable relationship or single-action notifications such as follow/favorite edges, admin verification actions, case actions, comment approvals, and Stripe dispute-created seller alerts. Leave `dedupScope` unset only for intentionally daily notification buckets. Source-specific fanout rows should also pass bounded `sourceType`/`sourceId` so deletion and retention flows can target the source without searching notification bodies or email HTML. Promotional follower fanout must re-query the source row through shared public visibility predicates immediately before recipient lookup so stale activation context cannot notify followers about hidden content. JSON-LD script payloads must go through `safeJsonLd()`, which escapes `<`, `&`, line/paragraph separators, and bidi controls before insertion into `<script type="application/ld+json">`.
- **Seller/listing text and numeric bounds**: seller bio, story, policies, listing descriptions, blog post bodies, seller order notes, and admin review notes are bounded both at write paths and in the database. Keep profile text writes going through `sellerProfileText.ts`, use `BLOG_BODY_MAX_CHARS` for blog writes, and keep raw CHECK constraints for Listing price/stock, order money fields, case refunds, commission budgets/radii, processing windows, seller shipping/package values, listing analytics/scores, founding-maker number, metro radius, review ratings, and listing variant price adjustments because Prisma does not model CHECK constraints. Variant option adjustments must be normalized through `normalizeVariantPriceAdjustCents()` and validated with `validateVariantGroupsForBasePrice()` on create/edit writes so possible final unit prices stay between $0.01 and $100,000; cart read, cart add/update, and checkout paths must use `validateVariantUnitPriceCents()` so legacy/manual variant data cannot persist invalid cart snapshots or reach Stripe Checkout.
- **Guild verification text bounds**: Guild Member `craftDescription` and Guild Master `craftBusiness` narrative fields pass through `truncateText(sanitizeText(...), 500)` on dashboard and API write paths before persistence. Admin renders are React text nodes, but the write boundary still sanitizes to keep durable application text consistent with seller/listing text rules.
- **Checkout recovery** — Bind the reservation before publishing a payment secret. Keep the cart's background hold check limited to seller and session IDs. A failed lookup of a ready payment must never tell the buyer the checkout is absent. Preserve paid orders after a block. A local account clear must retire both open and detached checkout work, including Undo and guest restore. Only the active payment may advance a multi-maker checkout, once. Keep uncertain payment lookups retryable even when no cart rows remain. See the [client checks](docs/analytics-review-20261212.md#december-13-checkout-account-changes) and the [recovery checks](docs/analytics-review-20261212.md#december-13-checkout-recovery-and-deletion).
- **Reservation repair and buyer cancellation** — Match the payment session and reservation on retrieval and expiry. Restore bound stock only for confirmed expired and unpaid responses. The checkout repair job and deletion share the same handler. Only mark paid without an order after the database returns `deferred` for a paid observation. Keep the [operations counts](docs/marketplace-measurement-20261212.md#operational-checks-on-held-stock) out of conversion and revenue.
- **Search result counts** — Keep `SEARCH_COVERAGE_ENABLED` off pending [privacy and load checks](docs/deferred-launch-backlog.md#december-13-search-result-counts). Count first-page catalog result bands with or without filters. Never send queries, identifiers or filter values to these counters. Shares the isolated counter store with delivery checks, independently of the quote flag.
- **Delivery option counts** — Keep `QUOTE_RELIABILITY_ENABLED` off pending [privacy and capacity checks](docs/deferred-launch-backlog.md#december-13-buyer-quote-measurement). Only use a separately budgeted Upstash database with `QUOTE_REDIS_REST_URL` and `QUOTE_REDIS_REST_TOKEN`. Never fall back to the database for checkout locks. One outcome per eligible request includes retries. Never infer people or lost orders from these counters.
- **Per-unit shipping** — [Local rehearsal only](docs/analytics-review-20261212.md#december-13-per-unit-shipping). Keep the release stage at `legacy` until database preparation is reviewed and verified. After activation use `paused` to stop new multi-box shipping while continuing fulfillment. One physical unit gets one package. A quote can share pricing across identical boxes. Never reuse a purchase rate, deduction or tracking number for another box. Keep package readers and settlement working for existing orders when stopping new quotes.
- **Payments between makers** — [Local candidate](docs/analytics-review-20261212.md#december-15-payment-between-makers). Only the currently displayed form may advance checkout. Before showing another maker’s payment, verify the submitted session and remaining shops through cart recovery. Keep processing sessions out of payment and cancellation. A reopened Buy Now form gets a fresh callback identity even if its session ID is unchanged.
- **Checkout after sign-in or reload** — Use `authReturnPath` for account redirects and `resolveCheckoutReceipt` for receipt queries. Keep only the bounded primary and group IDs and partial flag on a receipt. The URL grants no access. Consume `buy_now` once, preserve options and require an explicit click if choices changed. A fresh payment URL without an identifiable checkout must offer order lookup and deliberate review before another purchase. [Local tests and limits](docs/analytics-review-20261212.md#december-15-checkout-after-sign-in-or-reload).
- **Cart receipt navigation** — [Local browser evidence](docs/analytics-review-20261212.md#december-15-cart-navigation-and-receipts). Keep a completed checkout out of the payment form if navigation stalls. Retry the same receipt URL with its original session group and partial flag. Keep the fallback in memory. Only the receipt route verifies the payments. Give keyboard users the current maker and omit exact progress on incomplete history.
- **Payment forms** — Cart and Buy Now share [form publication and recovery](docs/analytics-review-20261212.md#december-15-payment-form-publication). Compare the provider response to the outbound terms before binding. Never pass a payment secret after the response deadline or cancel on a lost Redis publication reply. Keep the reservation identity check independent so cleanup still requires confirmed expired and unpaid evidence.
- **Separate payment checks** — [Cart recovery](docs/analytics-review-20261212.md#december-15-separate-payment-checks) can identify a settled shop across separate purchases. Keep the orders link, name the remaining shop by seller ID where known, and avoid showing a subtotal that includes paid items. Require a new click and full verification before opening the remaining payment. Never join independent receipts. If one processing session remains identifiable after a lock disappears, [check that payment alone](docs/analytics-review-20261212.md#december-15-original-payment-after-lock-removal).
- **Mixed cart cancellations** — [Local recovery behavior](docs/analytics-review-20261212.md#december-15-mixed-cart-cancellations). If cancellation fails at one shop while another payment is processing, keep status checks separate from payment handoff. Retry cancellation only for the original unresolved sessions. A lost creation response alone does not mean the buyer cancelled.
- **Incomplete payment checks** — [Local cart behavior](docs/analytics-review-20261212.md#december-15-incomplete-cart-payment-checks). Once a checkout hold is observed, an incomplete lookup cannot offer payment or cancellation. A confirmed payment is a reminder to check orders. Keep that reminder on browser history restores. Older discovery replies with completed IDs require a new check. Only the full lookup can establish which shop to resume.
- **Cart recovery before payment** — The [local candidate](docs/analytics-review-20261212.md#december-15-cart-recovery-group-checks) checks fresh and cached sessions together. Withhold payment credentials and the address on conflicting group evidence. Keep confirmed orders reachable and allow cancellation only of open sessions. A missing expired form alone need not block another verified maker.
- **Repeat payment lookups** — Only automatic [maker handoffs](docs/analytics-review-20261212.md#december-15-repeat-payment-lookups) may reuse a recently verified paid shop on the same worker. Require the same buyer, cart, session and matching reservation lock or completed row in the active group. Recheck every unresolved shop and payable destination. Keep manual checks, restores, banners, receipts and all writes independent of this optimization.
- **Buyer quote recovery** — Renew against elapsed time. A stale selection must not restart payment, bypass a failed release of another shop's stock, or auto-select a replacement. Use the server hash for authorization. The echoed hash only helps distinguish a changed cart after verification failed. A changed Buy Now price requires a fresh listing review.
- **Seller label price confirmation** — Send the displayed `expectedAmountCents` with each selected rate. Compare against the locked claim inside a short transaction. Roll it back on price drift and return 409 for a fresh selection. Call the carrier only after commit. Never automatically repurchase an uncertain label. Show the single parcel and whether its measurements came from checkout or current settings.
- **Paid shipping compatibility** — Limit the complete `quote-only:` ID to 255 characters. Never offer a carrier product containing `pickup` as the order writer interprets that as maker pickup. Recheck old signed choices before payment. See [older paid sessions and seller label retries](docs/analytics-review-20261212.md#december-13-paid-shipping-and-label-retries).
- **Cart shipping review.** Check the displayed lines against the owner's current cart for that shop before quoting. Count stock across options. A decrease may leave the cart over stock, but an increase must fit and neither quoting nor payment may proceed over stock. Keep stale price warnings until explicit acceptance. Run `tests/cart-quote-checkout.test.mjs` with `tests/cart-price-review-state.test.mjs` and the [two-tab checks](docs/analytics-review-20261212.md#december-13-cart-shipping-and-checkout).
- **Provider rate validation**. Check Shippo response shapes before filtering or signing. Keep valid neighboring offers and seller carrier restrictions. Cart and Buy Now require the buyer to select pickup, even on pickup-only responses. After an edit, display the previous service and cost for comparison only. Require a new selection and keep the previous token out of checkout. Preserve the packed measurements on a no-op maker edit. Refresh can renew a selected pickup token but cannot switch delivery into pickup. When a response has no rates array or contains malformed text fields with no selectable rate, return permitted pickup or a retry error. Use the same ID, currency, carrier and service checks for signing and fallback eligibility. Keep both the individual fields and combined checkout label valid Unicode within 100 UTF-16 units. A valid empty array follows the existing fallback policy. Seller label quotes require an explicit currency, a usable shipment ID and rates that meet `grainline_order_seller_label_quote_replace` bounds. Exclude conflicting duplicate IDs before carrier filtering and ranking on both checkout and label quotes. For label purchase, download and recovery, a transaction must identify the expected rate before a lookup may complete its details. Never replace contradictory evidence with a fresh lookup. See [carrier quote and label checks](docs/analytics-review-20261212.md#december-13-conflicting-carrier-quotes). See the [local verification](docs/analytics-review-20261212.md#december-13-provider-quote-validation).
- **Shipping fallback behavior**: `SiteConfig` row `id=1` must exist for fallback shipping. `safeFallbackShippingCents()` applies both the $5 floor and $50 ceiling before any fallback rate reaches checkout/quote responses, so admin config mistakes cannot create extreme buyer charges. Provider/Shippo quote amounts must pass `safeProviderShippingCents()` before signing; malformed, negative, unsafe, or extreme provider amounts are dropped and may fall through to the existing empty-rate fallback path. Signed checkout shipping rates must bind `currency` in the HMAC. `/api/shipping/quote` derives that currency from the current cart/listing rows, not from `body.currency`, rejects mixed-currency seller carts, and returns the signed currency with fallback/pickup/provider rates. Checkout routes must compare `selectedRate.currency` to the server-derived listing/cart currency and call `verifyRate()` with that server value before creating Stripe Checkout Sessions. Seller label re-quotes and Shippo transaction label costs must use the same bounded provider-money normalization and must match `Order.currency` before persisting selectable rates or attempting Stripe transfer reversals.
- **Shippo provider-error behavior**: Shippo error response bodies and transaction `messages[].text` values must pass through `shippoProviderErrorMessage()` / `sanitizeShippoProviderErrorBody()` before being thrown, logged, or returned to clients. Do not interpolate raw Shippo response text into `Error.message`; provider validation errors can echo submitted names, street lines, postal codes, phones, or emails, and route-level `logServerError()` will otherwise persist that text in logs/Sentry.
- **Stripe account mirror behavior**: routes, pages, webhooks, and cron jobs that refresh a seller's Stripe `charges_enabled` state should use `mirrorStripeChargesEnabled()` rather than direct `SellerProfile.chargesEnabled` writes. The mirror applies local account-active guards, system-audit evidence, public visibility cache invalidation, security telemetry, and checkout-session expiry on disable. Snapshot `account.updated` webhooks should retrieve the live connected account before mirroring so delayed events cannot restore stale checkout availability.
- **Schema drift and retention behavior**: `tests/schema-drift-followups.test.mjs` compares schema `onDelete` declarations to final migration-history FKs, ensures raw-managed indexes such as `BlogPost_tags_gin_idx`, hot-path partial/descending indexes, and public search trigram/GIN indexes remain restored after drops, verifies Listing CHECK constraints are validated after their original `NOT VALID` creation, and keeps `Notification.dedupKey`'s schema default aligned with the database default. `tests/schema-numeric-index-guardrails.test.mjs` guards raw numeric CHECK constraints, verified schema-visible hot-path indexes, and the distinction between normal `Order.stripeSessionId` uniqueness and the intentionally raw partial unique payment-intent/charge indexes. `tests/schema-retention-guardrails.test.mjs` guards retention FKs for listing photos/reviews, blog comments, commission requests, block/report moderation rows, order payment events, seller payout events, and optional conversation links. `Order.stripePaymentIntentId` and `Order.stripeChargeId` are intentionally not Prisma `@unique` fields; their non-null uniqueness is raw-managed through partial unique indexes, so use `findFirst` for lookups on those fields.
- **Service worker/offline behavior**: stale manifest/icon caching was tightened; keep public asset cache changes compatible with `/offline`.

### Schema and migration additions
- **`20260429153000_seller_stripe_reconciliation_flag`**: adds `SellerProfile.manualStripeReconciliationNeeded` and `manualStripeReconciliationNote` for manual Stripe account reconciliation.
- **`20260429154000_clerk_webhook_events`**: adds `ClerkWebhookEvent` keyed by Svix ID for Clerk webhook replay protection and retry state.
- **`20260429165000_explicit_retention_foreign_keys`**: changes retention-sensitive relations away from destructive cascades; conversations/messages/listings are restricted, while nullable retention references use `SET NULL`.
- **`20260429173000_add_listing_price_versions`**: adds `Listing.priceVersion` and `CartItem.priceVersion` for stale price/version detection.
- **`20260430140000_nullable_email_outbox_next_attempt`**: makes `EmailOutbox.nextAttemptAt` nullable so terminal jobs do not need sentinel timestamps.
- **`20260430162000_add_listing_description_trgm_index`**: adds active-public listing description trigram search index.
- **`20260430183000_support_requests`**: adds `SupportRequest`, `SupportRequestKind`, and `SupportRequestStatus` for public support/legal intake, admin queue status, notification-email failure evidence, and 45-day SLA tracking.
- **`20260529193000_link_support_requests_to_users`**: adds nullable `SupportRequest.userId`, backfills rows whose normalized email matches a current account, and indexes account-linked support/data-request exports while retaining public unauthenticated intake.
- **`20260604162000_support_request_closure_evidence`**: adds bounded `SupportRequest.closureEvidence`, `closureEvidenceAt`, and nullable `closureEvidenceById` so `DATA_REQUEST` tickets cannot be closed in-app without durable provider/local action evidence.
- **`20260505173000_schema_text_and_listing_guards`**: aligns seller/listing/blog/order text columns with UI/server limits, adds `MakerVerification.createdAt`/`updatedAt`, and adds future-write CHECK constraints for positive listing prices and non-negative stock.
- **`20260521154500_schema_drift_and_raw_index_followups`**: re-creates `BlogPost_tags_gin_idx`, validates the Listing price/stock CHECK constraints, and aligns the `Notification.dedupKey` database default with the schema's `dbgenerated(...)` default.
- **`20260523235500_retention_fk_and_schema_drift`**: changes verified retention-sensitive FKs away from cascades for listing photos/reviews, blog comments, commission requests, block/report moderation rows, order payment events, and seller payout events; adds the `CommissionInterest.conversationId` FK with orphan cleanup and `SET NULL`; and keeps Stripe payment-intent/charge uniqueness raw-managed as partial unique indexes rather than Prisma `@unique`.
- **`20260523223000_schema_numeric_guards_and_indexes`**: adds validated raw CHECK constraints for money/range/count/rating invariants that Prisma cannot express and adds schema-visible indexes for verified metro, case seller, message sender, case/blog author, favorite listing, and cart-item listing query paths.
- **Applied migration immutability**: production applied the original bytes of `20260523223000_schema_numeric_guards_and_indexes` (SHA-256 `faf1ac4063a888e0405981aba57c177c4bbb33b184a8b315ace52152d21dc274`) before commit `374fe421f74e7726379f8dfd305587cd539fc1ad` appended 26 lines and changed the repository checksum. The CheckoutStockReservation production-scope verifier has a one-name, one-checksum, completed/non-rolled-back/one-step exception for this proved historical state; it is not a general checksum bypass. Never edit an applied migration. Put any correction or additional normalization in a new migration and preserve the original migration bytes.
- **Production peer-ledger checks**: when a guarded release inventories all prior migrations, require exactly one completed, non-rolled-back, one-step success for each repository directory. Additional rows are acceptable only when they are terminal rolled-back zero-step attempts. The numeric-guards migration above is the sole checksum exception: pin both its current repository checksum and the original Production ledger checksum. Do not broaden this into a generic checksum waiver or rewrite `_prisma_migrations`.
- **`20260524090000_listing_variant_price_adjust_guard`**: clamps historical out-of-range variant option adjustments into the +/- $100,000 range, then validates the raw `ListingVariantOption_price_adjust_range_chk` constraint. App-level create/edit validation still owns final unit-price min/max across selected option combinations.
- **`20260620170000_add_direct_upload_lifecycle`**: adds `DirectUpload` lifecycle rows for direct-to-R2 PDF/video uploads, status/size CHECK constraints, and cleanup/claim indexes so abandoned successful direct uploads can be deleted without R2 bucket listing.

### Deleted routes/files
- **Deleted**: `src/app/api/whoami/route.ts`. Do not re-add dev identity/session endpoints in production route space.

### Production environment variables
- **Secret-output prohibition**: never use `rg`, `grep`, `cat`, `sed`, shell
  expansion, raw provider JSON, or another ordinary-output path on `.env*`,
  private restart journals, credential stores, or secret-bearing API responses.
  Parse sensitive files/responses in-process and emit only allowlisted key names,
  provider/resource identity, target/scope, timestamps, bounded status categories
  and sanitized booleans. Never emit assignment lines, values, ciphertext fields,
  connection strings, hashes that are not an explicitly reviewed integrity
  contract, or raw error objects that may contain request authorization. If a
  value reaches agent/tool output, treat it as exposed and stop dependent
  read-only proofs until the corresponding credential is rotated.
- `STRIPE_CONNECT_WEBHOOK_SECRET` is a required production application secret for the classic connected-account payout route. It must remain distinct from `STRIPE_WEBHOOK_SECRET` and `STRIPE_V2_WEBHOOK_SECRET`; the route fails closed when it is absent.
- Critical production env reads should either use `requiredProductionEnv()`/domain-specific startup validation or an explicit handler guard that fails closed in production when build-time env injection requires runtime lookup. Do not replace these with non-null assertions that defer failure to an unbounded provider/client error.
- **Required application environment**: `NEXT_PUBLIC_APP_URL`, `DATABASE_URL`, `RUNTIME_DB_ROLE`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `CLERK_WEBHOOK_SECRET`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_V2_WEBHOOK_SECRET`, `CLOUDFLARE_R2_ACCOUNT_ID`, `CLOUDFLARE_R2_ACCESS_KEY_ID`, `CLOUDFLARE_R2_SECRET_ACCESS_KEY`, `CLOUDFLARE_R2_BUCKET_NAME`, `CLOUDFLARE_R2_PRIVATE_BUCKET_NAME`, `CLOUDFLARE_R2_PUBLIC_URL`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `OPENAI_API_KEY`, `SHIPPO_API_KEY`, `SHIPPING_RATE_SECRET`, `ADMIN_PIN` or preferred `ADMIN_PIN_SHA256_BY_CLERK_ID`, `ADMIN_PIN_COOKIE_SECRET`, `UPLOAD_VERIFICATION_SECRET`, `CRON_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM`, `RESEND_WEBHOOK_SECRET`, `UNSUBSCRIBE_SECRET` or legacy alias `EMAIL_UNSUBSCRIBE_SECRET`, `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`, and `SENTRY_AUTH_TOKEN`. `CLOUDFLARE_R2_PRIVATE_BUCKET_NAME` is reserved for Case evidence and must not have a public or custom domain. After the staged credential-separation release activates, Vercel must not contain `DIRECT_URL`, `MIGRATION_DB_ROLE`, grant-audit URLs, or any owner/admin database URL. `DIRECT_URL` and `MIGRATION_DB_ROLE` are required only inside the protected owner-only migration job, with the secret stored as GitHub Production environment secret `PRODUCTION_MIGRATION_DIRECT_URL`.
- **Operational but not strictly required for normal traffic**: `CRON_SECRET_PREVIOUS` and `SHIPPING_RATE_SECRET_PREVIOUS` for bounded dual-verification rotation windows, `HEALTH_CHECK_TOKEN` for verbose health output, `EMAIL_OUTBOX_DAILY_LIMIT` to override the default 3,000/day queued-email quota, `EMAIL_OUTBOX_DAILY_RECIPIENT_LIMIT` to override the default 20/day queued-email per-recipient quota, `NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION` for Search Console ownership verification, and additional R2 public-origin aliases (`R2_PUBLIC_URL`, `NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL`, `NEXT_PUBLIC_R2_PUBLIC_URL`, `CLOUDFLARE_R2_PUBLIC_URLS`, `ALLOWED_R2_PUBLIC_URLS`) when legacy media origins or custom CDN hostnames must be accepted by CSP/media validators.
- **Support/legal intake**: no new env vars; notification email uses existing `RESEND_API_KEY` and `EMAIL_FROM`.
- **Local/dev only**: `ADMIN_PIN_COOKIE_SECRET_DEV` can make local admin PIN cookies stable. Never rely on it in production.

### SavedSearch Release 0 database-state invariant

- Historical (July 2026 Release 0; `SavedSearch` is now FORCE). Before application traffic is promoted, `migrate:deploy:guarded` must run the live grant audit after `prisma migrate deploy`; the audit must retain its sanitized, parseable `SAVED_SEARCH_CATALOG_STATE={...}` line proving that `public."SavedSearch"` has `relrowsecurity=false`, `relforcerowsecurity=false`, and zero policies. Before any migration runs, the source guard requires `DATABASE_URL` and `DIRECT_URL`; exact `RUNTIME_DB_ROLE=grainline_app_runtime` and `MIGRATION_DB_ROLE=neondb_owner`; matching URL usernames; a pooled runtime endpoint and direct owner endpoint that identify the same Neon endpoint, region, port, and database; and no surrounding whitespace. Remote rollout URLs accept only lowercase `sslmode=verify-full` and optional lowercase `channel_binding=require`, each at most once; the only insecure transport exception is the non-production loopback CI audit with only `sslmode=disable`, and `--require-direct-url` never permits that exception. `GRANT_AUDIT_DATABASE_URL` is an optional manual-audit override of `DIRECT_URL`, but guarded production deploys reject it unless it exactly matches `DIRECT_URL`, then use `--require-direct-url` so migration and audit cannot target different databases. Inside the same repeatable-read, read-only transaction and before grant/catalog evidence, the audit compares live `current_database()` with the one decoded database path segment and verifies `current_user`/`session_user` are the reviewed migration owner. A source-tree migration guard is not a substitute for this database-state proof.

### Remaining architectural risks
- **SavedSearch provider transport-proof checkpoint**: On 2026-07-19, Git-integrated Preview commit `ef8622b1822bf700d3bc97757a631bdaed503018`, deployment `dpl_3xnFJFFr2qt5gZjKDGXzm6Hzk7RD`, completed two consecutive counted provider-runtime passes with `issueCount=0` on the same manifest/run id. Mode-`0600` responses plus independent deployment attestation were retained outside the repository; owner-only teardown proved the synthetic RPC absent, temporary branch variables/secrets were removed, and the exposed isolated-staging runtime password was rotated. This clears only the synthetic transport/performance prerequisite for Release 0 construction. It is not real-table SavedSearch proof and does not authorize Phase A, production RLS activation, or Bucket B.
- **SavedSearch Bucket-A performance-gate alignment**: The 2026-07-19 provider slot-1 run at commit `c188ea4306ed15b1160a8525ad8c38baf934dfa4` remains failed evidence and cannot satisfy a counted pass. For SavedSearch Bucket A/Phase A only, generic legacy wrapper-versus-autocommit latency findings were treated as diagnostic because the list/delete candidate was the separately gated one-statement RPC and the remaining wrappers were already transactions. The Bucket B branch has removed that diagnostic escape hatch: generic raw and Prisma wrapper-versus-autocommit thresholds are hard gates again. Workload errors/correctness/isolation findings, turnover, wrapper-versus-transaction thresholds, and one-statement RPC target/burst thresholds also remain promotion-blocking. Before Bucket B activation, rotate the run id and trigger, use a fresh attested commit/deployment, and retain two new passing slots starting at slot 1.
- **Bucket B isolation boundary (historical rollout contract)**: SavedSearch Phase B and runtime credential separation completed with accepted production postflights, followed by the separately proven Notification rollout. Keep recipient authority distinct from cross-user creation/cleanup. The original 54/54 creation result was only that dimension; after the compatible Case seller-decision path, the permanent creation-authority gate is 55/55. Do not treat callsite coverage alone as a substitute for parse/apply, isolation/direct-denial, race, rollback, and release review evidence.
- **Runtime owner-credential separation (complete 2026-07-21)**: Production source `b4f14beaff06831ed2e8d7a35578226b756c1a61` and exact clean postflight operator `8438ece93ff93572a015dd674f152c830cb5a52e` are accepted. Vercel Functions receive only pooled `grainline_app_runtime`; owner migrations and the rotated owner credential are confined to the protected GitHub `Production` environment and ignored mode-0600 `.env.migration-owner.local`. Automatic `main` deployment remains disabled, `vercel.json` rejects privileged database aliases, and fresh CI uses the production-equivalent passwordless `LOGIN NOINHERIT` role. `docs/runtime-db-credential-separation.md` is canonical for exact evidence, failed attempts, recovery, and rollback. Do not reintroduce an owner credential into application environments.
<!-- Superseded pre-activation detail retained temporarily as rollout history;
the complete statement above and runtime-db-credential-separation.md are authoritative.
- **Runtime owner-credential separation (under final review, not yet production-active)**: SavedSearch Phase B is live at exact commit `17bf93dc8837fd6c5e6988569f993781800b6318` with accepted postflight SHA-256 `768096b53662ec9e8deaf8a3a63e6021ad755464f48b4b01c02fb339f1c78ea4`. Its historical boundary runs owner migrations during the Vercel Build Step while the same project environment is also available to Function execution. `docs/runtime-db-credential-separation.md` is the exact successor: move owner migrations and the final grant audit outside Vercel. `vercel.json` removes migrations, runs `guard:runtime-db-env`, disables automatic `main` deployment, rejects every known owner/admin key plus any PostgreSQL URL outside `DATABASE_URL`, and pins the exact pooled production runtime identity. `.github/workflows/production-migrations.yml` is manual, serialized, `contents: read`, scoped to the reviewer-protected selected-main GitHub `Production` environment, and uses only `PRODUCTION_MIGRATION_DIRECT_URL` plus its exact non-secret `PRODUCTION_MIGRATION_DIRECT_URL_SHA256` value-pair check. The owner URL is step-scoped only to database preflight, deploy, status, and final audit; checkout, setup, install, and Prisma generation do not receive it. Its preflight requires exact clean dispatched source, direct owner identity, exact PostgreSQL 16 owner/runtime role membership posture, SavedSearch FORCE with three policies, and no incomplete migrations. `npm run ops:separate-db-credential` has separate read-only preflight, pinned current-owner local repair, Vercel-removal, one-reset, and reveal-only recovery modes. Legacy `.env.local` was observed reverting twice to an already rejected credential without a proved writer, so it is only a bootstrap source when the dedicated file is absent. `repair-local` may create or replace only the ignored mode-0600 `.env.migration-owner.local` after proving exact pre-removal provider state, old `28P01`, pinned Neon role timestamp, and revealed-current catalog/canary acceptance; every later mode reads and updates that dedicated file. Fresh-database CI must create its passwordless policy target as `LOGIN NOINHERIT` before replaying the sealed Phase-B migration; do not weaken the applied migration for a stale `NOLOGIN` fixture. The earlier pre-encrypted SQL `ALTER ROLE` method is forbidden after production returned PostgreSQL `XX000`. The one reset pins the exact Neon project/branch/endpoint/owner, writes a mode-0600 prior-owner recovery file before the non-idempotent POST, stores a valid reset response locally and in protected GitHub before waiting, and proves new acceptance, prior `28P01` rejection after the documented password-overlap window, zero owner sessions, unchanged RLS/role posture, and Vercel runtime-only state. If reset completion is ambiguous, use `recover`; it must never issue another reset. Recovery reveals the stored current password: it converges a completed reset, or restores the accepted prior local URL and removes partial protected-GitHub placement if Neon retained the old password. The operator reserves and fsyncs private evidence space before mutation, stages final sanitized evidence before deleting prior recovery state, and publishes it atomically. Remove `DIRECT_URL` and `MIGRATION_DB_ROLE` from the production Function environment before expanding RLS to Bucket B, then perform the reset so the credential embedded in Phase B and superseded deployments becomes invalid. Store the replacement only in the protected environment and `.env.migration-owner.local`. Do not activate Notification or claim arbitrary-runtime-code isolation until the separate production postflight passes.
-->
- The codebase has strong payment/account-state defenses, but the domain model is still spread through a flat `src/lib` namespace. Future refactors should move toward domain folders before adding many more helpers.
- Payment/refund/webhook behavior has many pure helper tests but still needs route-level integration coverage.
- Multi-seller checkout remains the most complex product surface. Keep new checkout work conservative and heavily tested.

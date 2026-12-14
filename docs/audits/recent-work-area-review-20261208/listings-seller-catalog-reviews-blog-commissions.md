# Area 6 — Listings, seller, catalog, reviews, blog, commissions

## Scope reviewed

- Listing create, edit, custom-listing, visibility, purchase-panel, gallery, similar-item, stock-notification, and listing-card paths.
- Browse query composition, search suggestions, filters, saved searches, location sorting, geolocation, public map cards, full maps, and MapLibre failure behavior.
- Public seller profile/shop/customer-photo pages; owner shop settings, onboarding, Stripe connect/login controls, vacation mode, inventory, analytics, Guild verification, and Workshop summaries.
- Review eligibility, paging, sorting, rating distribution, replies, photos, helpful votes, favorites, follows, and cross-copy state synchronization.
- Blog create/edit/archive/publish, featured listings, media normalization/playback, save/unsave, search suggestions, author/detail/index pages, comment pagination/deep links, and admin comment moderation.
- Commission request creation, public list/detail, owner history, status changes, interest creation, reference media, location privacy, minimum-detail checks, and unsaved-form protection.

## Security and RLS result

- Listing owner writes remain actor-bound and server-authoritative. Private/reserved listings, non-public statuses, stock transitions, and seller ownership checks did not regress.
- Review display and mutation paths retain participant/order eligibility checks. Public pages do not expose hidden review or blocked-user content through the new pagination and deep-link paths.
- Favorite, follow, saved-blog, and commission interactions continue through their scoped database authorities; no new direct table dependency on a FORCE-RLS table was introduced in this area.
- Blog featured listings are revalidated against the current author/staff authority rather than trusting submitted ids. Blog save removal is deliberately allowed for a now-hidden post but deletes only the actor's own bookmark.
- Commission creation still verifies first-party media ownership, rounds local coordinates through the privacy radius, and creates interest plus the opening message through the atomic authority.
- Public seller and catalog paths retain public visibility predicates and viewer block filters.

## Confirmed findings

### RW-01 — Guild revocation continues after threshold resynchronization fails

The scheduled Guild check logs a failed threshold resynchronization and continues into revocation. A stale historical threshold timestamp can therefore revoke a maker without a fresh 30-day grace period.

### RW-12 — embedded desktop maps capture ordinary page scrolling

The final wheel behavior enables MapLibre scroll zoom immediately for fine pointers. This undoes the deliberate activation guard introduced earlier in the same range and makes embedded maps hijack a normal mouse-wheel or trackpad page scroll.

### RW-13 — failed `MaplibreMap` instances survive behind fallback UI

The initial-style watcher swaps in the fallback but its cleanup is ignored and the MapLibre instance is not removed in the failure callback. `MapCard` already demonstrates the correct idempotent-dispose shape.

### RW-14 — shop readiness can say checkout works without package data

The new readiness helper treats a complete ship-from address as sufficient. Package fields are optional at both shop and listing level, and the dashboard/onboarding caller never inspects active listings. With no effective package data, the quote route returns no rates before calling Shippo, while Workshop says `Shop open` and onboarding says the shop is ready.

## Bounded observations, not release blockers

- Inventory now reads up to 1,000 listings and batches stock-watcher counts. That is a material improvement over the previous narrow history, but very large shops would still see a bounded subset; the UI does not currently claim an exact all-time inventory export.
- Analytics adds a 90-day range and aligns Guild metric display with the threshold flooring used for decisions. Actor ownership and seller/listing scopes remain intact.
- Blog author suggestions perform at most three extra author-story checks. This is bounded and prevents dead links; it is not a material scalability concern at the current cap.
- Commission history intentionally caps at 100 and clearly states when older requests are hidden. The public commission list/detail and owner history use stable, bounded authorities.
- Review paging is database-bounded and deep links preserve the intended target. Hidden/blocked ancestor comments are not reintroduced through a linked reply.
- Cross-copy favorite synchronization is materially safer and tested for simultaneous same-operation requests. A very narrow opposite-operation ordering could temporarily render one copy stale, but the server state remains authoritative; no data or permission failure was established.

## Focused verification

- The changed domain tests were included in the 133-file immutable-tree run recorded in the coverage ledger and passed there.
- Focused source/execution review covered listing visibility and purchase gates, map wheel/failure lifecycle, seller delivery calculation versus the real quote route, review paging/eligibility, blog media/featured-listing authority, and commission creation/interest boundaries.
- A direct worktree rerun of dependency-using blog tests was not evidence because this review worktree intentionally has no installed dependency tree. Dependency-free blog action and video-input tests passed; the authoritative immutable-tree run remains the executable evidence for the full group.

## Conclusion

The recent work did not weaken the listing, seller, review, blog, or commission RLS/security boundaries. Area 6 has one medium Guild correctness issue, two map regressions, and one medium shop-readiness false claim. The first and fourth can change user-visible account/shop state and should be fixed before calling the recent seller work complete. The map fixes are proportional UI lifecycle corrections, not new architecture.

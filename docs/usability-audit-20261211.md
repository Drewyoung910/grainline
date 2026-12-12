# Usability audit, 2026-12-10/11

Claude walked the lab build of `main` (2c46ef2dc) as a visitor, buyer, maker and
admin at desktop and phone width. This file records each finding, Drew's
answer, and Claude's follow-up or disagreement, so the decisions survive
context resets. Status values: `todo`, `doing`, `done (PR #)`, `skip`,
`research`.

Ground rules from Drew for implementation: no effect on security, RLS or money
paths; audit each touched area deeper while fixing; keep the current look and
adjust it, never redesign; keep useful accent colors (the site should not feel
bland).

## Buying

### 1. Shop rating vs item rating — keep both, label them
- **Finding:** cards show the shop's rating (4.0); the listing page shows the
  item's own rating (3.0) with no label, so the number changes on click.
- **Drew:** both ratings help sales and Etsy shows both; be more careful or
  specific; research it.
- **Research:** Etsy's search cards show a shop-level rating (a recency-weighted
  average of the shop's reviews), and the listing page separates "reviews for
  this item" from "reviews for this shop". Etsy reportedly only breaks out item
  reviews once an item has a few. Google requires Product structured data to
  use the item's own rating (already true in our JSON-LD).
- **Plan (agreed with Drew's direction):**
  - Cards: keep the shop rating, give it an accessible label "Shop rating 4.0
    from 12 reviews".
  - Listing page: show both, each labeled where it sits: near the maker name
    "★ 4.0 · 12 shop reviews"; near the price "★ 3.0 · 1 review of this piece",
    linking to the reviews.
  - Small samples: below 3 item reviews, show the count ("1 review") rather
    than an item star average, so one review can't paint a piece as 3 stars.
- **Status:** done (branch claude/usability-20261211)

### 2. Sticky buy bar on phones
- **Drew:** yes if it doesn't take away from the visuals; must be a net
  positive; Etsy does this; price maybe not needed.
- **Claude:** agree on no price. The bar appears only after the buy buttons
  scroll out of view, holds the two buttons, and hides again when they return.
  Frosted cream, same as the header.
- **Status:** done

### 3. Checkout step names and button label
- **Drew:** yes; the step area isn't visually appealing and should be
  clickable.
- **Claude:** steps already completed become links back; future steps stay
  inert. Button text matches the next step ("Continue to address").
- **Status:** done

### 4. Shipping options
- **Drew:** fix; local pickup should say where. What if they agreed on a spot
  other than the seller's main address? The yellow selection is fine: some
  areas can use colors beyond the core palette.
- **Claude:** checkout shows the maker's pickup area ("Pickup in Austin, TX ·
  exact spot arranged by message"), never a street address. Any other agreed
  spot lives in the order's message thread; the order page says "Pickup details
  are arranged with the maker" with a Message link. Keep the yellow. Remove the
  repeated delivery time.
- **Status:** done

### 5. Address step width and phone format — Drew: yes. **Status:** done

### 6. Homepage duplicate rows, plus search/ranking review
- **Drew:** only because inventory is thin, but worth guarding; also review
  ranking and search, deep dive, suggestions.
- **Status:** no change needed: New Arrivals already skips Top Picks once enough new pieces exist; repeats only fill a short row. Search review: see Research
  section below).

## Order status wording

### 7. One name per state
- **Drew:** sounds good.
- **Claude (adjusted):** buyer label is "Preparing" rather than "Being made",
  because in-stock pieces are already made. Seller: "To ship" ("To get ready"
  for pickup). Staff: "Not shipped". One helper, `fulfillmentStatusLabel`.
- **Status:** done
### 8. One date format ("Dec 10, 2026") — Drew: yep. **Status:** done

### 9. Off-palette status colors
- **Drew:** maybe fine; the different colors stand out and draw attention;
  could add new colors to the palette instead.
- **Claude:** agree. Keep color-coded states; make them one deliberate set
  (muted green, blue, plum, amber at matching saturation) rather than stock
  Tailwind brights, and use the same set everywhere a state appears.
- **Status:** later (cosmetic; keep distinct colours, harmonise in a dedicated pass)

## Sellers

### 10. Orders page tabs and ship-by date — Drew: yes. **Status:** live 2026-12-12: To ship / Sent / Done / All tabs with counts, a ship-by date and a Late warning on unshipped orders. Only a single refund that covers the whole order moves it to Done, so partly refunded orders stay under To ship

### 11. Workshop overview
- **Drew:** yes. Should the overview show more, such as new orders or messages
  to answer? Analytics needs work: views vs clicks are nearly the same thing;
  views seem to update only at end of day; keep the site cheap to run.
- **Claude:** add a short "Needs you" list: unanswered messages, cases awaiting
  your reply (with deadline), orders past ship-by, low stock. All are counts
  the page already loads or cheap indexed counts.
- **Views vs clicks:** clicks are taps on a card in browse/search; views are
  listing-page opens (including direct links and shares). They answer
  different questions. Show "Views" and "Click-through" with a one-line
  explanation each, and drop the separate raw "Clicks" card.
- **"End of day":** views are counted live, but stored as one row per listing
  per day; the Today chart spreads the day's total evenly across hours, so it
  looks flat. Fix: label the Today/Yesterday chart by day, not hour. Hourly
  storage would add writes on every view for little value.
- **Status:** partly: orders row names the pieces, not buyers. Hourly Views already hidden on Today. Views vs clicks: labels explain the difference

### 12. Listings page
- **Drew:** filter bar too wide on this page too; the stat icons are readable
  so labels aren't needed; no "⋯" menu, visible Delete is faster for bulk
  edits; fix the rest. What does Withdraw mean?
- **Claude:** "Withdraw" takes a listing out of the review queue and back to
  Draft. Rename it "Back to draft". Keep Delete visible but quieter (text
  button, red only on hover), behind the existing confirm. Keep icons, add
  tooltips/screen-reader labels only.
- **Status:** done (toggle width, stat labels, Back to draft, no Mark sold on sold-out)

### 13. New-listing field order — Drew: sure; no collapsed section needed. Move SEO fields below photos and price, add "$". **Status:** done
### 14. "Guild Badge Pending" sidebar label — Drew: sure. **Status:** done

## Admin and other

### 15. Admin cases: shop name, waiting-since column — Drew: yep. **Status:** live 2026-12-12: the Shop column shows the shop name (falls back to the account name). Open cases show days waiting, in red after 3 days
### 16. Saved search "$1–$20" — Drew: yep. **Status:** done
### 17. "Austin, TX" everywhere — Drew: yep. **Status:** done
### 18. Category names (TOOLS→"Home & Office", STORAGE→"Gifts")
- **Drew:** yep.
- **Claude (pushback):** don't rename them now. Sellers picked these categories
  by the labels they saw, and smart search already maps "desk organizer" to
  TOOLS and "gift" to STORAGE. Renaming would mislabel existing listings. A real
  fix is a category migration (for example a true "Storage" category, with
  "Gifts" becoming a cross-category collection), done with sellers re-confirming
  their category. Recorded for later.
- **Status:** later

## Seller profile and shop

### 19. Empty banner placeholder — Drew: yep. **Status:** done
### 20. Initials on empty avatars everywhere — Drew: yep. **Status:** done

### 21. Profile cards
- **Drew:** repeats are fine; cards must consistently show heart + rating;
  Featured larger than All Listings is good (featured matters more).
- **Claude:** agreed; only fix "See all 7" showing when all 7 are visible.
- **Status:** done (See all only when pieces are hidden)

## Blog

### 22. Blog — Drew: fix; probably much more to improve. **Status:** done (no empty cover box, serif featured title, one date format)

## Commission Room

### 23. Request page CTA for buyers vs makers — Drew: great idea. **Status:** done
### 24. Buyer location on requests — Drew: yep. **Status:** done

### 25. Form conventions and labels
- **Drew:** "Kitchen" is fine; fix the rest. Custom work often takes 4+
  months, but browse's ships-within filter only goes to 30 days; it needs
  more.
- **Claude:** add "Within 2 months" and "Any time" choices; the server already
  caps at 365 days.
- **Status:** done (Kitchen, budgets without cents). Long-turnaround filter needs the search release

## Map
### 26. Map search, maker list, nav entry — Drew: yep. **Status:** done (Use my location, maker list, Makers in nav from xl width and in the phone menu)

## Messages and notifications

### 27. Unread messages on mobile; "Awaiting" tab
- **Drew:** yes. Does "Awaiting" need a list of names?
- **Claude:** no names. Rename the two tabs by who owes the reply: "Needs
  reply" (they wrote last) and "Waiting on them" (you wrote last).
- **Status:** done (phone unread dot and count; tab renamed Waiting)

### 28. Notifications list — Drew: yep, lots of issues. Also: emails aren't in the site's style; can they be customized?
- **Claude:** yes. All mail comes from one template in `src/lib/email.ts`.
  It can move to the cream/espresso look (cream page, espresso header bar,
  serif heading using Georgia, since web fonts are unreliable in mail
  clients). One template change restyles every email.
- **Status:** mostly done. Amounts like "69.28 USD" now display as "$69.28" (display-time, no database change). Filters (All / Unread / Orders / Messages / Activity) are live (2026-12-12). Item names in money notifications are still left: they need the refund and dispute functions rewritten, which isn't worth the risk for wording alone

### 29. Notification settings as one table — Drew: hard to visualize, may complicate things. **Status:** skip

## Navigation
### 30. Orders in the mobile menu; Sign out not red — Drew: yes. **Status:** done

## New seller onboarding

### 31. "Shop name" field — Drew: yep. **Status:** done

### 32. Delivery step in onboarding — Drew: yep; also make the wizard styling match the site. Also: shipping profiles?
- **Claude:** today each listing stores its own package size, with seller-wide
  defaults filled in from Shop settings; calculated shipping uses the
  listing's package. Etsy-style shipping profiles (named, reusable: "Small
  box", "Furniture freight") would help makers with many listings. Recommend
  as a later feature: a profile is a saved set of package + method that a
  listing points to. Not part of this pass.
- **Status:** partly: wizard styling done. Delivery step needs a narrower writer than Shop settings' all-fields save (risk of resetting map consent). Profiles later

### 33. Progress and payout step — Drew: bad, fix. **Status:** done
### 34. New-seller dashboard clutter — Drew: yep. **Status:** done

## Seller settings, profile, analytics

### 35. Shop settings — Drew: yep; the vacation Save button is good as a guard against accidental clicks; dislikes the "Operations" tab name. **Status:** done (tab is Payouts & vacation; drafts link to Listings)
### 36. Shop profile save model — Drew: yep, weird. **Status:** done
### 37. Analytics fixes — Drew: yep, good findings. **Status:** done

## Admin
### 38. Review queue cards — Drew: yep. **Status:** done (bigger photo, time in review, Reject vs Remove explained; description needs data the queue doesn't load)
### 39. Compact admin frame — Drew: sure. **Status:** done (no public footer on staff pages)
### 40. Guild verification page (emoji, label) — Drew: yep, fix. **Status:** done
### 41. Admin users table — Drew: sure, lower priority. **Status:** partly: Ban is quiet until opened; filters need staff query changes
### 42. Orders needing review table — (presented after Drew's answers). **Status:** awaiting Drew (not in his answers)
### 43. Admin support cards — (presented after Drew's answers). **Status:** awaiting Drew (not in his answers)

## Additional requests (2026-12-11)

- **Gray box behind the sliding toggle (Safari):** the selected pill's 12px
  shadow darkened the track edge. Fixed in PR #830.
- **Feels-like-AI audit:** done for Why Grainline and Why sell on Grainline
  (slogan pairs and punchy one-liners rewritten plainly; an unsupported claim
  removed). About, help and handbook read as human. Candidates left for Drew:
  the cheerful seller order banners ("time to get crafting!", "another happy
  collector!") from the original tone guide.
- **Drew, 2026-12-11 (later message):** ⋯ menu press matches header icons;
  arrow keys on the listing page work without clicking (already on main, not
  yet live); no grey frame on the photo after a click; a star always shows
  by the price; pointer cursor on every clickable control. **Status:** done

## Needs a database release (reviewed migration)

Notification wording and filters (28), seller order tabs and ship-by date
(10), shop name in the admin cases queue (15), made-to-order turnaround in
the browse filter (25), and the search changes below. Each changes a
FORCE-RLS SQL function, so it goes through a protected release.

**First release built (2026-12-12):** `20261212010000_prepare_usability_read_projections`
covers 10, 15 and the filter half of 28. It replaces only the staff Case
queue body (same signature and row shape) and adds four functions: a
seller order tab helper (owner-only), seller tab counts, a seller tab page,
and a filtered notification page (SECURITY INVOKER under the existing owner
policy). No table, grant or RLS change. The app falls back to the old
behavior while the functions are missing, so deploy order cannot break a
page. Proof: the full PostgreSQL 17 chain applies it, and a scenario run as
the real runtime role checks tabs, refunds, cursors, rejected input, the
owner-only helper, the shop label and its fallback, and notification
filters including cross-user isolation. Release path: workflow
`usability-read-projections-production.yml` with a read-only inspector
(`scripts/usability-read-projections-production-inspect.mjs`).
**Released 2026-12-12:** protected run `49001371426` at exact main
`1e2e55a02` (CI `48996506016`, all six auxiliary proofs green). Preflight
accepted it as pending; it applied only this migration; the Production grant
audit passed; postflight accepted it as applied with the same four unrelated
migrations still pending. App deployment `dpl_FW9XJRsvGYwSBF48nFsuaGcD2YK2`
promoted to thegrainline.com; rollback target is
`grainline-psr42g7hc-drew-youngs-projects.vercel.app`. The pages fall back to
their old reads if the functions are ever absent, so an app rollback alone is
safe.

Remaining for a second release: the turnaround filter (25) and search.

## Research

### Search and ranking (item 6) — in progress

How it works today (`grainline_listing_public_catalog_*`, migration
`20261102050000`): a search matches any word of the query by substring in the
title, description, tags or maker name (with a simple plural-to-singular step).
For the "Relevant" sort, the database keeps the **200 highest-quality**
matching listings, then scores those 200 as 60% text match + 40% quality.

Problems, most important first:

1. **Relevant results are capped at the 200 highest-quality matches.** Once
   the catalog grows, a listing that matches the words well but has a modest
   quality score never appears, and the result count tops out at 200.
2. **Any-word matching.** "walnut table" returns every table and every walnut
   item. All-words matches are scored higher, but the long tail is noisy.
3. **No word stemming beyond plurals, no synonyms, no typo tolerance in
   browse.** "carved" doesn't find "carving"; "chopping board" doesn't find
   "cutting board"; "walnutt" finds nothing (only the suggestion box uses
   fuzzy matching).
4. **No seller diversity.** One maker with many similar pieces can fill page 1.
5. **No search learning.** Nothing records which searches return nothing or
   which results get clicked, so there is no data to tune with.

Suggestions, in order of value for effort:

1. **PostgreSQL full-text search** (a stored, weighted `tsvector`: title
   weight A, tags B, maker name C, description D; English stemming; GIN index).
   Rank with `ts_rank_cd` inside SQL over *all* matches, blended with quality,
   then page. Removes the 200 cap and fixes stemming. Same database, no new
   service, no extra cost. This needs a reviewed migration through the
   protected release path, like other database changes.
2. **All-words first, any-word fallback:** use AND matching; only if it returns
   few results, widen to OR and say "Showing results for some of your words".
3. **Typo fallback:** when a search returns nothing, run the existing trigram
   similarity on titles/tags and show "Did you mean …".
4. **Small synonym table** maintained by hand for woodworking terms (cutting /
   chopping board, live edge / slab, end grain, charcuterie / serving board,
   wood species aliases). Applied by expanding the query.
5. **Diversity:** on page 1, at most 2–3 pieces per maker before others
   appear.
6. **Search log:** one row per search per day (query text normalized, result
   count, clicks), kept 90 days, no user ids. Shows zero-result searches to fix
   with synonyms and tells makers what buyers look for. Cheap: aggregated
   upsert.
7. **Later:** local boost (nearby makers first when location is known), and
   "Ships within" facet counts.

Recommendation: do 1–3 together as one search release (one migration, one
protected rollout), then 4–6. Not started; needs Drew's go-ahead because it
touches a FORCE-RLS database function.

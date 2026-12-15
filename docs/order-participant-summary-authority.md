# Order participant summary authority

Status: isolated compatible preparation with a separately byte-pinned cursor
successor; neither is merged, deployed or applied to production as of
2026-09-01.

## Product finding

The first participant list authority returned only scalar Order fields. That
shape was sufficient for counts and totals but not for the historical item
cards rendered by the account overview, buyer history and seller sales pages.
Converting those pages to the scalar function would either remove titles,
photos, quantities and prices or add one detail query per Order. Both outcomes
were rejected before RLS work continued.

The corrected contract is a bounded summary, not a general Order/OrderItem
reader:

- each page is actor-bound to the buyer or durable checkout-time seller;
- results use the existing `(createdAt, id)` keyset order and a maximum page
  size of 100;
- each Order returns its complete item count and at most the first five
  checkout-time item summaries;
- item identity, quantity, price, historical title, seller name and the first
  historical image are returned; descriptions, tag arrays and unused snapshot fields are
  deliberately omitted, and live Listing content is never consulted;
- another participant receives no row;
- the shared item helper is private to the function owner and has no runtime or
  PUBLIC execute grant.

Five summaries preserve the normal list experience while bounding response
size for pathological carts. A list shows `+N more items` when an Order has
more than five items; the full detail page remains the place to inspect every
item.

## Buyer handoff checks in the December 14 candidate

The original summary amount cannot tell an open refund claim from a sale
without a refund. The buyer list now selects three payment fields from the
existing buyer detail function for pending orders and orders ready for
pickup. The subquery uses the same actor and order ID, in the same SQL
statement as the summary. The application still gets at most five items per
order. A missing detail or an order above the detail limit of 100 lines
cannot trigger a pickup invitation. Shipped and completed rows skip the
detail call. No changes to the migration, roles or grants are required.

Grouped Sales pages, older seller summary pages and the Workshop queue
use the same wrapper. Each starts with its own participant-bound list.
Buyer summaries use `grainline_order_buyer_detail_v4`. Seller summaries
use `grainline_order_seller_detail_v5`. Both select the refund state,
refund amount and review flag for the same actor and order.

Both queries derive a hold reason using the disconnection signal available
to that participant, purged delivery information and the corresponding
`grainline_case_order_active_for_buyer` or `grainline_case_order_active_for_seller`.
The buyer signal excludes a pending order with a purchased label. Those
buyers keep the existing label and Case rules. The seller signal continues
to reflect durable disconnection.
An explicit pickup does not require a shipping address. Missing detail,
an unknown Case result or an order ID outside the Case function's range
keeps the order out of the preparation queue. All seller list queries
omit buyer email from the result sent to the app. The underlying database
functions and their permissions are unchanged.

For a paid pending shipment, seller pages now check the existing
`grainline_order_seller_label_preflight` after higher-priority holds.
The query receives a seller detail row and projects only a postage
hold reason. No label, address or price payload is added to the
summary. A pending purchase or a purchased label blocking the next
step keeps it out of the Workshop queue. A paid first box with a valid
next step stays in the queue. A buyer summary never runs this check or
accepts the postage hold code.

These checks inform the display. Both Case functions are volatile. A single
statement does not guarantee that a concurrent Case change will agree
with an earlier read, and no display state authorizes a write. Group
membership and counts still describe recorded history. Workshop counts
only eligible orders among the latest 50 and retains its limit indicator.

There is database work per active order. See the [buyer timings](analytics-review-20261212.md#december-14-buyer-order-history)
and [seller timings](analytics-review-20261212.md#december-15-maker-preparation-queue).
The longer-term query should return the needed scalars
directly and compute seller holds for the page as a set. Verify identical
visibility, Case handling and cursor ordering before replacing the calls.

## Release candidate

Migration
`20260901080000_prepare_order_participant_summary_authority` adds:

- private `grainline_order_summary_items(text)`;
- runtime `grainline_order_buyer_summary_page(text, integer, bigint, text)`;
- runtime `grainline_order_seller_summary_page(text, integer, bigint, text)`.

The migration is additive compatible preparation. It does not enable RLS,
change table grants, mutate rows, deploy application code or touch production.
Runtime keeps no execute access to the helper and receives execute only on the
two fixed participant functions.

## Converted surfaces and remaining work

This checkpoint converts:

- `src/app/account/page.tsx` (five most recent buyer Orders); and
- `src/app/dashboard/orders/page.tsx` (first buyer dashboard page).

It reduces the exact direct Order source inventory from 28 to 26. The
following list surfaces were intentionally left for the separate
bidirectional-cursor successor:

- `src/app/account/orders/page.tsx`; and
- `src/app/dashboard/sales/page.tsx`.

Migration `20260901090000_prepare_order_participant_cursor_authority` now
converts both routes with bounded older/newer keyset navigation and strict
opaque URL tokens. See `docs/order-participant-cursor-authority.md`.

## Verification

The release verifier byte-pins the migration and its full predecessor tree,
requires three pinned-search-path SECURITY DEFINER functions, proves only two
runtime grants, and rejects RLS, policy, table-grant and data mutations. The
disposable PostgreSQL proof establishes buyer/seller isolation, the five-of-six
summary bound, historical snapshot output and the private-helper grant
boundary. Application tests prohibit either converted surface from returning
to direct Prisma Order reads.

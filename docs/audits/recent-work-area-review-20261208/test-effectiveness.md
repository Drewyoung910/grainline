# Test effectiveness review

## Boundary and result

- Review range: `18d25e9d7..58640ff4c`.
- Changed test/support files: 135 (50 added, 85 modified), with 9,745
  additions and 275 removals.
- All changed test files passed in the Git-backed, archive-backed or database-
  backed environment appropriate to the file. Passing is treated as execution
  evidence, not as proof that every claimed behavior was exercised.
- No changed test imports Playwright or launches Chromium/WebKit. Rendered-
  browser acceptance therefore came from the separate read-only live pass in
  `ui-motion-accessibility-responsive.md`.

## What the changed suite actually does

The new test volume is materially better than a simple count of file-reading
tests suggests. The following categories are exclusive, based on the strongest
kind of execution in each changed file:

| Kind | Files | Added lines | What it proves |
| --- | ---: | ---: | --- |
| Database/release harness | 11 | 1,160 | SQL, migration/ledger shape, inspectors, grant inventories or database-backed state transitions. |
| Executed component/hook harness | 30 | 5,962 | Real changed component or hook functions with controlled React, DOM, fetch, timer and navigation ports. |
| Compiled route/action harness | 6 | 352 | Actual TypeScript route/action code transpiled and executed with dependency ports. |
| Direct model/helper behavior | 21 | 1,221 | Pure state, parsing, navigation and presentation helpers. |
| Source/contract guardrail | 65 | 985 | Import/wiring/order/copy/allowlist contracts; useful, but not runtime behavior. |
| Shared test support | 2 | 65 | Fixtures only. |

Pure structural assertions account for almost half the changed files, but only
about ten percent of the added lines. The largest additions are executable
component harnesses. It would therefore be inaccurate to dismiss this pass as
"tests that only grep code." It would be equally inaccurate to treat the 65
structural files as rendered or end-to-end proof.

## Strong evidence

- `admin-label-void-action-runtime.test.mjs` executes the real server action,
  proves evidence is written before the transition and proves a refused label
  transition rolls the evidence back in the same transaction.
- `checkout-client-races.test.mjs` and `cart-checkout-hold.test.mjs` execute the
  changed checkout functions with controlled promises, Stripe ports and route
  state. They cover many late-response, cleanup, batching and recovery cases.
- The browse, search, Messages, toast, analytics, segmented-control, gallery,
  map and form-feedback harnesses execute the real changed handlers rather than
  merely matching their text. Request ownership, IME handling, focus return,
  timer cleanup and horizontal-versus-vertical gestures have meaningful tests.
- The blog and listing editor tests run stateful upload, selection, stale-write
  and fan-out paths. Admin tests execute the changed pending/refusal and
  transactional action boundaries.
- The lifecycle/grant/release tests give useful schema and release-contract
  coverage. The remaining real-role limitation is explicit as RW-03 rather than
  being hidden behind a green PGlite result.

## Where green tests overstate safety

### Tests that lock in the wrong behavior

1. `ui-regressions-20261208.test.mjs` explicitly requires desktop embedded maps
   to enable wheel zoom without activation. That test protects RW-12 instead of
   protecting ordinary page scrolling.
2. `seller-delivery-readiness.test.mjs` declares a complete address sufficient
   because package data *can* come from a listing, but supplies no listings and
   never proves every purchasable listing has the missing package data. It locks
   in RW-14.
3. `pr-e-onboarding-summary-followups.test.mjs` asserts the heading considers
   delivery, while also asserting `canComplete` only contains Stripe and listing
   requirements. It never clicks the completion button or executes the server
   action, so RW-16 stays green.
4. `post-launch-ui-followups.test.mjs` requires the blog component to keep the
   fallback-topic expression which produces RW-18's first-focus topic swap.

### Tests whose fixture omits the failing actor or lifecycle

- The checkout race harnesses manually increment `checkoutAttemptRef`; they do
  not fire browser Back while seller-session creation is pending. RW-05 is the
  gap between that model and the browser lifecycle.
- Checkout-success parsing tests accept the 50-session cap, while the page can
  concurrently ask Stripe for 49 URL-supplied secondary sessions after only
  one paid session proves the visitor is a buyer. No test bounds provider calls
  per request or per buyer, leaving RW-06.
- Cart tests exercise per-line variant quantities. No changed behavior test adds
  two option keys whose combined quantity exceeds listing-wide stock, leaving
  RW-07.
- Refund tests prove individual status helpers but never compose the seller
  header, receipt and panel from the provider-pending state. RW-08 is a page-
  composition defect.
- Review tests cover one helpful/read path and the visual disclosure. They do
  not load a maximum-size order whose listings are all unavailable and assert a
  single non-locking batch read, leaving RW-09.
- Message tests execute send/clear/focus behavior but do not enter 1,001 emoji.
  The client counts UTF-16 units while the server counts code points, leaving
  RW-10.
- Review photo state tests prove final URL capping. They do not select more files
  than the remaining slots and count upload requests, leaving RW-11.
- The map lifecycle harness covers `AllSellersMap`, `SellersMap` and `MapCard`.
  It does not instantiate `MaplibreMap`, whose failure callback ignores the
  watcher's disposer, leaving RW-13.
- Inventory tests cover recovered mutation attempts; no test creates more than
  1,000 mixed-status listings and traverses the editable inventory, leaving
  RW-17.
- Blog search tests thoroughly cover typed-query ownership, cancellation and
  retry. They never assert the option set across the first empty-query popular-
  tags response, leaving RW-18.
- Commission tests assert that the standalone form imports the unsaved-change
  hook. They do not run dirty -> successful post -> browser Back, leaving RW-19.
- The deployment proof checks that the layout contains the release-marker code
  and tests a mocked surface. It does not verify that the real Production build
  received the SHA; the live surface currently has no marker (RW-20).

### Environment limits

- `npm test` runs test files with `--test-concurrency=1`. This is appropriate for
  the many global-port fixtures, but cross-file green status is not concurrency
  proof. Important races must be created inside a test, as the better database
  and promise-control tests already do.
- PGlite cannot prove the lifecycle `SESSION_USER` role boundary; the activation
  still needs a PostgreSQL run as the real runtime and staff roles (RW-03).
- No changed test exercises a real Stripe, Clerk, Vercel deployment, Safari,
  installed PWA or signed-in browser session.

## Proportional next test work

The suite does not need another broad testing framework or per-table release
test package. The useful additions are a small number of behavior tests placed
at the boundaries that the current harnesses abstract away:

1. One reusable PostgreSQL real-role lifecycle proof for runtime/staff denial
   and staff-only authorization.
2. Browser-history tests for cart Back during creation, Buy Now close/reopen and
   successful standalone commission posting.
3. A checkout-success route test that bounds provider reads before concurrent
   retrieval, plus a two-variant shared-stock cart test.
4. Page-composition tests for provider-pending refunds and a batched review-
   eligibility read on a maximum order.
5. Unicode message input and remaining-review-photo-slot upload tests.
6. `MaplibreMap` failure disposal and an embedded-map vertical-wheel test whose
   expected result is page scrolling until deliberate activation.
7. Effective delivery-readiness and onboarding-completion tests with an active
   listing lacking package data, plus paged inventory beyond 1,000 records.
8. First-focus blog topics and real public release-marker postflight checks.

These tests directly cover confirmed defects. Replacing all source guardrails
or adding another copied release framework would cost more than it returns.

## Verdict

The recent test work is a substantial improvement and catches many realistic
state, race, focus and recovery failures. It does not justify a blanket "all
green means safe" conclusion: four tests preserve incorrect product behavior,
and eleven confirmed findings sit just outside their fixtures. The right fix is
targeted behavior coverage at those seams, while retaining structural tests for
the wiring and release contracts they are actually good at proving.

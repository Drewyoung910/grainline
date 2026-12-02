# Site bug audit — 2026-12-01, round 3

## Scope and boundary

This pass validated and fixed the focused follow-up queue recorded by round 2:
live message reads, notification-row behavior, workshop gallery accessibility,
buyer receipt confirmation, browse availability filters, local commission
eligibility, and seller featured-listing slots. Work was performed only in the
isolated `codex/site-bug-audit-20261201-round3` checkout stacked from round 2,
then restacked onto the exact merge of round 2.
The dirty main checkout was not modified.

The completed RLS release was not reopened. The featured-listing correction is
an unapplied source migration only. Round 2 PR #782 was merged after all of its
exact-head gates passed. This round was not merged, deployed, or executed in
Production; no provider, credential, or database mutation was performed.

## Verified findings fixed

- An unread inbound message delivered into an already-open visible thread was
  rendered to the recipient without advancing its read state or linked
  notification. Participant live updates now coalesce through the existing
  read authority, defer while the document is hidden, remain retryable after a
  failed request, and exclude the sender and staff-review mode.
- Full-page notification links rendered invalid `ul > link > li` structure and
  did not mark ordinary rows read. Every row is now a direct list item. Unread
  link activation starts the existing owner-scoped read request with keepalive,
  broadcasts successful synchronization, and never delays or prevents the
  primary navigation.
- The workshop gallery alt-text editor claimed modal semantics without moving,
  trapping, or restoring focus; the textarea had no programmatic label; and
  repeated gallery controls had ambiguous accessible names. It now reuses the
  existing dialog focus and scroll hooks, supports Escape/backdrop close,
  resets draft state consistently, labels the editor, and names controls by
  image position.
- Buyer receipt confirmation used a native POST even though refusal paths
  return JSON. Authentication, rate-limit, dispute, refund, stale-state, and
  network failures could therefore replace the order page with an API document.
  A narrow client form now keeps the user on the order, shows an inline alert,
  preserves the confirmation prompt, prevents duplicate submission, and
  refreshes after success.
- `MADE_TO_ORDER` and `ships within` could coexist in desktop, mobile, direct
  URL, and saved-search state even though the catalog authority can never match
  both. A shared invariant now makes an explicit made-to-order choice clear the
  shipping window, makes a shipping-window choice select in-stock, normalizes
  malformed direct requests, and prevents new or legacy saved searches from
  reproducing the contradiction.
- The commission form always offered a local request even though the API
  requires coordinates from the requester's seller profile. Server-derived,
  serializable capability now controls that choice on both commission entry
  points. National posting remains available, the local choice explains the
  required shop location, and the API remains fail-closed. The cached homepage
  links to the capability-aware page instead of becoming personalized.
- Stale, hidden, sold, private, archived, deleted, or non-orderable listing IDs
  could consume all six featured slots, while the toggle authority accepted any
  owned listing. The replacement function prunes and deduplicates stored IDs in
  original order, keeps stale removal possible, requires the same current
  public/orderable predicate for additions, and caps the pruned array. The
  owner UI counts and renders only listings confirmed by the existing public
  listing-card authority.

## Integration correction

The first notification-row implementation waited for the read request before
navigating. Integration review rejected that shape because a hung network
request could trap the user. The final implementation fires a keepalive read
attempt while link navigation proceeds immediately; successful responses still
synchronize other notification surfaces.

## Validation evidence

- Consolidated changed-surface matrix: 128 tests passed, 0 failed.
- Focused exact-main catalog correction matrix: 60 tests passed, 0 failed.
  Its first pass correctly exposed one stale expected tail count; the expected
  count was advanced from five to six and the complete matrix then passed.
- The featured-listing migration was executed in disposable PGlite and proved
  stale/hard-deleted removal, order-preserving deduplication, valid addition,
  and rejection of hidden, sold, private, and non-orderable additions.
- TypeScript: `npx tsc --noEmit` passed.
- ESLint over every changed TypeScript/TSX/test file passed.
- `git diff --check` passed after all new files were staged for inspection.
- With worktree-local dependencies, `npm run build` compiled the Next.js
  application and completed its TypeScript phase. Page-data collection then
  failed closed because the isolated checkout intentionally has no required
  Production `UPSTASH_REDIS_REST_URL`; no credentials were copied in and CI is
  required to verify the remaining environment-backed build stage.
- No deployment, provider, credential, external database, or Production
  command was run.

## Independent pre-merge corrections

Three read-only domain reviews found narrow issues after the first green local
pass. Buyer receipt confirmation released its client lock immediately after
`router.refresh()`, even though refresh completes asynchronously; the success
path now stays locked until the refreshed server tree replaces the form, while
API and network failures still unlock for retry. The workshop image re-crop
button's static accessible name hid its changing loading and upload progress;
busy names now retain the image-specific context and expose that progress.
Finally, a stale notifications page could broadcast the same read ID twice and
make another tab's bell decrement twice. Read broadcasts now refresh the
owner's authoritative notification summary instead of changing the count by
local arithmetic.

Behavioral coverage proves the post-success submission latch, failure retry,
busy accessible names, and duplicate notification delivery. The combined
focused UI matrix passed 94 tests, with targeted ESLint, full TypeScript, and
diff checks also passing. The superseded long CI run was canceled once these
findings made that head ineligible for merge.

## Exact-main CI correction

After round 2 merged, this branch was restacked without changing its reviewed
tree and retargeted to `main`. The first exact-main CI run failed only because
the Listing activation inspector still accepted the original featured-toggle
body while this source migration intentionally installs a reviewed successor
generation. Both PostgreSQL 16 and 17 stopped on the same body-drift assertion;
all six auxiliary workflows passed.

The correction reuses the inspector's existing reviewed-generation mechanism:
the preparation catalog pins the exact SHA-256 of both bodies, the activation
boundary accepts only those two generations, and all historical release-tail
catalogs now include the new source migration. No gate was bypassed and the
failed run was not rerun unchanged.

That correction cleared the body-drift gate. The next exact-main run then
stopped on a historical behavior fixture that filled all six slots with
nonexistent IDs and expected those stale IDs to block a valid listing. The
fixture now separately proves that stale IDs are pruned and that six real,
eligible listings still enforce the cap. This is a proof correction only; it
does not broaden the migration.

The first corrected fixture run then stopped because the proof attempted to
read `SellerProfile` directly while holding the least-privilege application
role. The runtime role correctly denied that table read. The proof now verifies
the persisted pruned array only after resetting to the migration owner, and
uses the runtime role exclusively through the reviewed owner RPC.
Independent review also added an exact no-mutation postcondition at the real
six-listing cap and exact restoration of the shared fixture timestamp.

Exact-head run `46769606313` then passed the complete PostgreSQL 16 migration
chain, the PostgreSQL 17 parity job, and all auxiliary workflows, but stopped
in the accumulated-User historical source replay. The replay had removed both
the original SellerProfile featured-toggle generation and Listing preparation,
while leaving the new reviewed correction live. Its nested grant inventory
therefore saw an impossible orphan successor function.

The focused correction stages that successor with the existing later Listing
historical-isolation bundle and restores its exact bytes with the bundle. It
does not change the migration, grant expectations, or runtime behavior. A
workflow-equivalent disposable clone reproduced the failure and then passed all
23 accumulated-User tests after the correction; the nested grant inventory
passed 44 tests with 7 environment-dependent skips. The combined direct matrix
then passed 73 tests with 1 PostgreSQL-service skip, targeted ESLint passed, and
the diff remained clean. No full CI chain was rerun unchanged.

The next exact-head run, `46772472652`, cleared that accumulated-User replay
and reached the later historical Order release verifiers. The checkout-receipt
verifier then correctly rejected the same featured-listing successor because
the earlier temporary Listing isolation still left it visible as the newest
migration. The correction now stages the successor in both existing historical
Listing windows. During the broad test window, one explicit held-source path
keeps the successor's behavior test active; restoration clears that path and
returns the exact source bytes. A disposable clone replayed all 79 preceding
workflow mutations: the checkout-receipt verifier passed in its exact historical
state, and the held-source behavior suite passed 5 tests. The focused local
matrix passed 79 tests with one PostgreSQL-service skip, targeted ESLint passed,
and the diff remained clean. The failed long chain was not rerun unchanged.

Exact-head run `46775138116` cleared PostgreSQL 17 parity, the full PostgreSQL
16 migration/release segment, and the corrected checkout-receipt guard before
the broad suite found one stale static product-audit assertion. Buyer receipt
confirmation had been extracted into `BuyerReceiptConfirmationForm`, but the
audit still searched the parent order page for the component's `Confirm pickup`
label. The proof now binds both halves of the boundary: the page must mount the
receipt form, and the form must retain the pickup action. Runtime behavior is
unchanged, and the failed long chain was not rerun unchanged.

## Durable direct-message email follow-up

The confirmed direct-message delivery gap is now fixed in the source follow-up
stacked after PR #783. Ordinary message creation and its optional email intent
commit in the same transaction. One narrow security-definer authority binds the
exact sender, recipient, conversation, and ordinary Message; reuses the existing
legacy-rendered `EmailOutbox`; applies the five-minute conversation throttle;
and advances the throttle only when a durable job exists. A prompt attempt runs
after commit, while the existing scheduled worker owns crash and provider-failure
recovery. The email continues to omit the private message body.

The additive migration classifies `new_message` in the existing optional lane,
retains the predecessor claim function for migration-first rolling compatibility,
grants only the new narrow authority to the runtime role, and introduces no new
queue, source lifecycle, release runner, or table. Historical replay windows now
hold and restore the source with their existing Listing-tail bundle, and the
final disposable rebuild applies it after every chronological predecessor.

## Remaining release gates

1. Push the direct-message outbox follow-up and require every workflow to pass
   on the exact final head.
2. Merge its PR only after that exact-head evidence is green.
3. Keep deployment, migration execution, and all Production actions separate
   from this source merge.

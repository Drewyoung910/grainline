# Area 4 — Orders, refunds, shipping, and Cases

## Scope

Reviewed every merged change in `18d25e9d7..58640ff4` under the buyer order lists/detail, maker sales lists/detail, staff order and Case pages, shared order/refund/estimate presentation, label-void action, and the changed order/Case tests. Traced the new UI state back through the participant/staff authorities and the live SQL functions where the UI depends on database-derived payment or review state.

## Results that held

- Buyer, maker, and staff order reads remain actor/staff-role bound. The recent page work does not reintroduce direct table access or weaken the staff PIN gate.
- Payment presentation now correctly lets a provider `pending` or `requires_action` status override a locally recorded refund when computing the page header, receipt, fulfillment suppression, and list labels.
- A full refund still suppresses active fulfillment without rewriting terminal delivery/pickup history.
- Label-void evidence is validated, appended before the transition, and committed in the same staff-client transaction; a refused transition rolls back the note and its audit record.
- The staff Case deadline is shown as overdue only while the Case is actually waiting for the seller (`OPEN`).
- Delivery estimates are treated as calendar-day forecasts and retained as historical estimates after they pass. Buyer and maker pages share the same captured decision, including when rendering crosses UTC midnight.
- Combined-order processing begins at the slowest item's minimum rather than the fastest item's minimum.
- Hidden/private/archived listing reviews remain buyer-bound and are rechecked in the review POST transaction before creation.
- Case body/message changes align typed text, stored code-point limits, and rendered-page validation. The tests execute the relevant sanitizer/validator rather than relying only on source text.
- List-return state accepts only the expected internal list paths and does not create an open redirect.

## RW-08 — Seller refund panel can contradict provider-pending state

- Severity: **LOW-MEDIUM** usability and recovery clarity
- Files: `src/app/dashboard/sales/[orderId]/page.tsx`, `src/components/SellerRefundPanel.tsx`, `src/lib/orderPaymentPresentation.ts`
- The page correctly derives `paymentState === "REFUND_PROCESSING"` when the latest refund event is `pending` or `requires_action`, even if the Order already stores a real refund id.
- The receipt and page header therefore say “Refund processing,” but the panel is passed the raw `sellerRefundState`. The participant projection maps any non-sentinel stored refund id to `RECORDED`, so the same page renders a green “Refund issued” panel.
- The SQL deliberately records the real refund id and an `OrderPaymentEvent` even for `pending`/`requires_action`; this is a reachable provider state, not malformed data.
- Current tests exercise the shared presentation helper and source-match the header/receipt, but do not render the panel with the combined local-recorded/provider-pending state.
- Proportional fix: derive the panel display state from the already-computed `paymentState` (preserving `AMBIGUOUS` when applicable) and add a rendered seller-detail fixture for `sellerRefundState=RECORDED` plus provider `pending` and `requires_action`. Copy should remain non-final; whether retry is offered should continue to follow the backend claim/reconciliation rules.

## RW-09 — Hidden-listing review display performs many locking reads on one order

- Severity: **LOW-MEDIUM** availability/scalability
- File: `src/app/dashboard/orders/[id]/page.tsx`
- For each unique unavailable listing in a delivered/picked-up order, the page runs an individual review query and, if no review exists, `grainline_order_review_eligibility_lock` inside an unbounded `Promise.all`.
- A valid checkout can contain up to 50 distinct items. If those listings later become unavailable, one page load can issue about 100 database calls. The eligibility function uses `FOR UPDATE OF source_order`, so calls for items from the same order serialize on the same row while still occupying concurrent application/database work.
- The lock is necessary in the review write transaction, but the page is only deciding whether to show a composer. It should not acquire the write lock.
- Proportional fix: batch the buyer's existing-review read and add a bounded, non-locking display eligibility query for all relevant listing ids. Keep `grainline_order_review_eligibility_lock` only in the POST transaction. Add a max-size order-page fixture that asserts bounded database calls.

## Test-quality notes

- `order-estimate-date-display.test.mjs` is strong: it executes both actual participant pages with controlled authorities and renders the actual timeline/detail composition.
- `admin-label-void-action-runtime.test.mjs` proves transaction ordering, commit, and rollback behavior through the real server action body.
- `buyer-order-display-consistency.test.mjs` renders meaningful page slices for refund and case behavior, but does not yet cover the seller panel contradiction.
- Several integration assertions in `order-refund-presentation-app.test.mjs` and `order-payment-presentation.test.mjs` are source-text assertions. They are useful guards but did not catch RW-08 because they do not render the full seller page composition.

## Conclusion

No new authorization bypass, money-loss path, stock corruption path, or Case/refund state-machine break was found in the merged changes. The area is acceptable after correcting RW-08 and RW-09; neither requires new release machinery or a database-policy redesign.

# Area 5 — Messaging, notifications, email, and uploads

## Verdict

The changed messaging and notification paths preserve their actor boundaries, block checks, private-response posture, and safe navigation. The direct-message email preparation is narrowly sealed and fail-closed; it does not authorize a Production release. The unsubscribe race repair is transactionally sound. Upload persistence continues to verify first-party ownership at the server boundary.

Two bounded usability/resource findings remain. Neither exposes another user's data or creates a message, notification, or email for the wrong account.

## Confirmed findings

### RW-10 — the message composer rejects valid emoji-heavy messages early

- Severity: LOW-MEDIUM usability/internationalization
- Files: `src/components/MessageComposer.tsx`, `src/app/messages/[id]/page.tsx`
- The server deliberately counts Unicode code points with `Array.from(rawBody).length` and accepts up to 2,000 characters. The new composer instead uses JavaScript `value.length` and an HTML `maxLength={2000}`, both of which count UTF-16 code units.
- A message containing astral emoji can therefore be stopped at about 1,000 visible characters even though the server contract permits 2,000. The counter also reports the wrong user-facing character count.
- Proportional fix: use the shared `codePointLength` helper for the counter and send eligibility, and avoid an HTML `maxLength` that enforces a different unit. Keep the server check authoritative.

### RW-11 — review photo selection is not capped to the remaining slots

- Severity: LOW resource/UX residual
- Files: `src/components/ReviewComposer.tsx`, `src/components/R2UploadButton.tsx`
- The changed composer now preserves every file from a multi-file selection and waits for uploads, which is an improvement. It does not pass `maxFiles={MAX_REVIEW_PHOTOS - photoUrls.length}` to the uploader.
- When five photos are already attached, a six-file selection uploads all six, retains one, then reports the limit for the rest. The extra uploads are not submitted with the review and wait for later cleanup.
- This partially predates the range because the earlier composer uploaded a multi-file selection and retained only the first file. The new multi-file work fixes the common case but leaves the remaining-slot case.
- Proportional fix: pass the remaining slot count to `R2UploadButton` and disable it at zero.

## Security and correctness properties that held

- Inbox, thread, pagination, archive/unarchive, and return-path state remain actor-scoped. `messageInboxReturnPath` accepts only a normalized same-site `/messages` path and bounded parameters.
- The compact rail and full inbox use the same 50-row page boundary. Filtering occurs after the look-ahead row is removed, preventing duplicate rows across pages.
- Live message streams authenticate before opening, require participant status, validate the full cursor pair, use private/no-store headers, and stop/reconnect without weakening authorization.
- Live inbound read receipts apply only to unread messages addressed to the current participant. Hidden tabs defer the write; account/conversation switches abort stale work.
- Thread attachments remain disabled for new private messages. Legacy display accepts only owned R2 public URLs; arbitrary shared-host URLs do not become Grainline attachment chips.
- Custom-order message requests recheck block, seller availability, Stripe readiness, and public listing context at the server route.
- Notification read writes are account-bound at the database authority. Cross-tab messages carry an account id, ignore self-delivery, and refresh the authoritative count for duplicate single-read events.
- Notification links remain same-origin relative paths. Blog comment fragments are converted to a bounded lookup parameter without accepting an external target.
- A direct message and its optional email-outbox intent commit in the same database transaction. The SQL authority binds the source Message, sender, recipient, conversation, optional-email policy, dedupe key, and five-minute throttle.
- The direct-message release workflow is manual, Production-environment gated, exact-main and exact-CI bound, single-attempt, byte-pinned, owner-inspected, and limited to one target while four unrelated migrations are held. Held sources restore with `always()`, and postflight requires the exact ledger/catalog/ACL state.
- One-click unsubscribe GET remains non-mutating. POST rejects explicit cross-origin browser requests, rate-limits invalid attempts, rechecks a newer opt-in inside the mutation transaction after the shared locks, and rolls every mutation back when the token is stale.
- Upload routes still verify endpoint/type/count/size and server-side ownership before persistence. The new form busy protocol tracks each uploader independently and sends a completion event to the form even if the uploader unmounts after filling its final slot.

## Inherited behavior reviewed but not attributed to this range

- `createNotification` still runs after the Message/outbox transaction. If that call throws after commit, the sender can receive a failed action response even though the message exists. This ordering already existed at the comparison base; the recent work did not create it.
- Search in the desktop conversation rail is intentionally debounced and reads only the current bounded page. It does not promise a global filtered count.

## Test evidence

- The first focused rerun in the clean worktree failed before executing dependency-backed tests because that isolated worktree intentionally had no `node_modules`; this was an environment failure, not a product failure.
- The same immutable `58640ff4` archive was then run with the root dependency tree. All 83 assertions passed across direct-message release inspection/workflow, inbox rail, live read receipts, notification page receipts, thread day/DST behavior, unsubscribe runtime/race/token handling, and upload selection/UX/ownership tests.
- Manual source tracing additionally covered the stream lifecycle, archive undo, notification account switching, unsubscribe lock order, direct-message SQL authority, release restart behavior, and first-party upload validation.

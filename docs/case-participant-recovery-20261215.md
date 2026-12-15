# Case recovery and participant actions, December 15

**Status** Local candidate for review on GitHub main `545ce55c9b8765155efe29bfd6c448ba5264324a`. No migration, grant, package feature switch, refund execution or provider change. This isolates the case changes in the delivery rehearsal. Do not bring the entire rehearsal branch in to ship them.

## Observed behavior and correction

- Running the new form exercises against this main snapshot reproduced repeated submissions, a delivery update changing the draft reason, missing or mismatched receipts clearing drafts and a silent evidence limit. The forms now check the returned case or message before clearing. An uncertain response preserves the draft in the mounted component. Inspect the thread before retrying. Closing or reloading the page can still discard local work. Attachment receipts establish distinct IDs and count, not byte or upload-key equality.
- The two independent case buttons had no shared submission guard. Both trusted any successful JSON response. Buyer and maker action panels now share a submission lock, request confirmation, validate the case and resulting action, and refresh without repeating a possibly committed change. A definite rejection permits another attempt. This is a UI guard. Other tabs and concurrent staff actions still depend on database checks.
- When the other participant cannot receive a reply, the pending-close panel now offers staff escalation even if the viewer already marked the case resolved. The maker no longer sees a conflicting countdown. Older message pages remain read-only. The inactivity warning matches the seven-day cron cutoff. Marking resolved does not issue a refund.
- The main route returned “Case resolved by mutual agreement” on a historical replay with one recorded mark. The route exercise reproduced that response. A historical replay now reports an already resolved case without sending another notice. Pending notices explain escalation when replies are unavailable.

## Evidence and outstanding work

The isolated main-based candidate passed 145 tests in 16 files, scoped ESLint, TypeScript on the extracted source and whitespace checks. The initial extraction lacked .env.example and the two Sentry config files. Restoring those tracked inputs resolved the fixture failures. The component, page and route exercises use simulated ports. New component imports absent from the baseline are not counted as demonstrated baseline defects.

Before release run normal CI and build on the proposed head. Exercise buyer, maker and staff draft recovery in a browser with disposable accounts, including a delayed reply, an attachment and a concurrent status change. Check persisted state and notification delivery. No real database, delivery, refund or deployment was used in this pass.

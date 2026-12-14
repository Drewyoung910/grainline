import "server-only";
import { minuteWindow, scheduledCounts } from "@/lib/adminScheduledRuns";

const fields = ["picked", "sent", "failed", "capped", "deferred", "skipped", "rejected"] as const;

// Match the scheduled worker's UTC keys. Allow the entire five-minute
// window for a late start and another minute for the batch to finish.
export async function readEmailBatches() {
  const window = minuteWindow("email-outbox", 12);
  const { start, end } = window;
  try {
    const result = await scheduledCounts(window, fields, 50,
      c => c.rejected === 0 && c.picked === c.sent + c.failed + c.capped + c.deferred + c.skipped);
    if (!result) return null;
    const totals = { picked: 0, sent: 0, failed: 0, capped: 0, deferred: 0, skipped: 0 };
    let runsWithDeferrals = 0;
    for (const { counts } of result.valid) {
      // Deferrals move the retry date forward, so overdue checks can stay
      // clear. Count distinct affected runs without tracking individual jobs.
      if (counts.deferred > 0) runsWithDeferrals++;
      for (const key of fields) {
        if (key !== "rejected") totals[key] += counts[key];
      }
    }
    return { start, end, ...result.coverage, runsWithDeferrals,
      totals: result.coverage.completed ? totals : null };
  } catch {
    return null;
  }
}

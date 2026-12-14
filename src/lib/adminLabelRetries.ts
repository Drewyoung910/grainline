import "server-only";
import { minuteWindow, scheduledCounts } from "@/lib/adminScheduledRuns";

const fields = ["scanned", "attempted", "reversed", "failed", "manualReview", "skipped"] as const;

export async function readLabelRetries() {
  const window = minuteWindow("label-clawback-retry", 48);
  try {
    // Only the scheduled retry worker uses this bucket. Manual review is
    // a subset of recorded failures. A skipped claim may have moved money.
    const result = await scheduledCounts(window, fields, 10,
      c => c.scanned === c.attempted && c.attempted === c.reversed + c.failed + c.skipped &&
        c.manualReview <= c.failed);
    if (!result) return null;
    const totals = { attempted: 0, reversed: 0, failed: 0, manualReview: 0, skipped: 0 };
    for (const { counts } of result.valid) {
      totals.attempted += counts.attempted;
      totals.reversed += counts.reversed;
      totals.failed += counts.failed;
      totals.manualReview += counts.manualReview;
      totals.skipped += counts.skipped;
    }
    return { start: window.start, end: window.end, ...result.coverage,
      totals: result.coverage.completed ? totals : null };
  } catch {
    return null;
  }
}

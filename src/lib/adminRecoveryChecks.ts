import "server-only";
import { minuteWindow, scheduledCounts } from "@/lib/adminScheduledRuns";

const common = ["scanned", "failed", "manualReview", "skipped"] as const;
const postage = [...common, "attempted", "reversed"] as const;
const disputes = [...common, "finalized"] as const;

export async function readRecoveryChecks(job: "label-clawback-retry" | "order-dispute-recovery") {
  const window = minuteWindow(job, 48);
  try {
    // Both workers claim at most ten items. Review is a subset of failures.
    // A skipped claim may have moved money even without local confirmation.
    const result = job === "label-clawback-retry"
      ? await scheduledCounts(window, postage, 10, c =>
          c.scanned === c.attempted && c.scanned === c.reversed + c.failed + c.skipped && c.manualReview <= c.failed)
      : await scheduledCounts(window, disputes, 10, c =>
          c.scanned === c.finalized + c.failed + c.skipped && c.manualReview <= c.failed);
    if (!result) return null;
    const totals = { attempted: 0, finalized: 0, failed: 0, manualReview: 0, skipped: 0 };
    for (const { counts } of result.valid) {
      totals.attempted += counts.scanned;
      totals.finalized += counts.scanned - counts.failed - counts.skipped;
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

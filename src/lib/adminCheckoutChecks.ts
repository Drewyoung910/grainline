import "server-only";
import { minuteWindow, scheduledCounts } from "@/lib/adminScheduledRuns";

const fields = ["scanned", "paidWithoutOrder", "manualReview", "completedUnpaid", "failed"] as const;

export async function readCheckoutChecks() {
  const window = minuteWindow("checkout-stock-reservations", 96);
  const { start, end, slot } = window;
  try {
    const result = await scheduledCounts(window, fields, 50,
      c => c.paidWithoutOrder === c.manualReview && c.paidWithoutOrder + c.completedUnpaid <= c.scanned && c.failed <= c.scanned);
    if (!result) return null;
    let busy = 0, paid = 0, unpaid = 0, errors = 0, limited = 0;
    let latestPaid: number | null = null;
    for (const { counts, slot: index } of result.valid) {
      if (counts.scanned) busy++;
      if (counts.scanned === 50) limited++;
      if (counts.paidWithoutOrder) {
        paid++;
        latestPaid = Math.max(latestPaid ?? start, start + index * slot);
      }
      if (counts.completedUnpaid) unpaid++;
      if (counts.failed) errors++;
    }
    return { start, end, ...result.coverage,
      busy, paid, unpaid, errors, limited, latestPaid };
  } catch {
    return null;
  }
}

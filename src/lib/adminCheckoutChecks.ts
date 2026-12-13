import "server-only";
import { readScheduledRuns } from "@/lib/adminScheduledRuns";

const slot = 15 * 60_000;
const fields = ["scanned", "paidWithoutOrder", "manualReview", "completedUnpaid", "failed"] as const;

export async function readCheckoutChecks() {
  const now = Date.now();
  // Leave a full minute for a repair started at the very end of its slot.
  const end = Math.floor((now - 60_000) / slot) * slot;
  const start = end - 96 * slot;
  const ids = Array.from({ length: 96 }, (_, i) =>
    "checkout-stock-reservations:" + new Date(start + i * slot).toISOString().slice(0, 16));
  try {
    const runs = await readScheduledRuns("checkout-stock-reservations", ids, fields, now);
    if (runs.length > ids.length) return null;
    let completed = 0, failed = 0, unfinished = 0, unusable = 0;
    let busy = 0, paid = 0, unpaid = 0, errors = 0, limited = 0;
    let latestPaid: number | null = null;
    for (const { state, counts, slot: index } of runs) {
      if (state === "FAILED") { failed++; continue; }
      if (state === "RUNNING") { unfinished++; continue; }
      // Legacy summaries lack the payment fields. Keep any useful warnings
      // from other checks. Manual review is an alias of the paid warning.
      if (state !== "COMPLETED" || !counts ||
          !Number.isInteger(index) || index < 0 || index >= ids.length ||
          fields.some(key => !Number.isSafeInteger(counts[key]) || counts[key] < 0 || counts[key] > 50) ||
          counts.paidWithoutOrder !== counts.manualReview ||
          counts.paidWithoutOrder + counts.completedUnpaid > counts.scanned ||
          counts.failed > counts.scanned) {
        unusable++;
        continue;
      }
      completed++;
      if (counts.scanned) busy++;
      if (counts.scanned === 50) limited++;
      if (counts.paidWithoutOrder) {
        paid++;
        latestPaid = Math.max(latestPaid ?? start, start + index * slot);
      }
      if (counts.completedUnpaid) unpaid++;
      if (counts.failed) errors++;
    }
    return { start, end, completed, failed, unfinished, unusable, missing: ids.length - runs.length,
      busy, paid, unpaid, errors, limited, latestPaid };
  } catch {
    return null;
  }
}

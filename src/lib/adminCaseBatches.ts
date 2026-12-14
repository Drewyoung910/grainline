import "server-only";
import { scheduledCounts } from "@/lib/adminScheduledRuns";

const day = 86_400_000;
// Older summaries included both escalation paths in "closed". Use only the
// three disjoint transition counts from the actual database batches.
const fields = ["stalePendingClosed", "abandonedEscalated", "staleDiscussionEscalated"] as const;

export async function readCaseBatches() {
  const now = Date.now();
  // The 08:10 UTC schedule uses the entire 08 hour as its claim key.
  // Allow a late claim plus the worker's one-minute execution budget.
  const latest = Math.floor((now - (9 * 60 + 1) * 60_000) / day) * day;
  const start = latest - 6 * day;
  const ids = Array.from({ length: 7 }, (_, i) =>
    "case-auto-close:" + new Date(start + i * day).toISOString().slice(0, 10) + "T08");
  try {
    const result = await scheduledCounts({ job: "case-auto-close", ids, now }, fields, 500,
      () => true);
    if (!result) return null;
    let limited = 0;
    const totals = { resolved: 0, responseDue: 0, inactive: 0 };
    for (const { counts } of result.valid) {
      if (fields.some(key => counts[key] === 500)) limited++;
      totals.resolved += counts.stalePendingClosed;
      totals.responseDue += counts.abandonedEscalated;
      totals.inactive += counts.staleDiscussionEscalated;
    }
    return { start, latest, ...result.coverage, limited,
      totals: result.coverage.completed ? totals : null };
  } catch {
    return null;
  }
}

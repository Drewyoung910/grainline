import "server-only";
import { readScheduledRuns } from "@/lib/adminScheduledRuns";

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
    const runs = await readScheduledRuns("case-auto-close", ids, fields, now);
    if (runs.length > ids.length) return null;
    let completed = 0, failed = 0, unfinished = 0, unusable = 0, limited = 0;
    const totals = { resolved: 0, responseDue: 0, inactive: 0 };
    for (const { state, counts } of runs) {
      if (state === "FAILED") { failed++; continue; }
      if (state === "RUNNING") { unfinished++; continue; }
      // Each path processes at most five batches of 100. Reaching the cap
      // warrants checking the queue but does not prove a backlog remains.
      if (state !== "COMPLETED" || !counts ||
          fields.some(key => !Number.isSafeInteger(counts[key]) || counts[key] < 0 || counts[key] > 500)) {
        unusable++;
        continue;
      }
      if (fields.some(key => counts[key] === 500)) limited++;
      completed++;
      totals.resolved += counts.stalePendingClosed;
      totals.responseDue += counts.abandonedEscalated;
      totals.inactive += counts.staleDiscussionEscalated;
    }
    return { start, latest, completed, failed, unfinished, unusable, limited, missing: ids.length - runs.length,
      totals: completed ? totals : null };
  } catch {
    return null;
  }
}

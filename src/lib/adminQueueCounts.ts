import "server-only";
import { cache } from "react";
import { getStaffActiveCaseCount } from "@/lib/caseReadAuthority";
import { readStaffOrderPage } from "@/lib/orderStaffReadAuthority";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { overdueSupportRequestCount, readSupportRequestStaffState } from "@/lib/supportRequestAccess";

// Share only counts between the layout and page in one server render. Every
// caller must still verify the current actor and PIN before requesting them.
export const getStaffActiveCaseCountForRequest = cache(async (actorId: string) =>
  getStaffActiveCaseCount(actorId));

export const reviewNeededForRequest = cache(async (actorId: string) => {
  const page = await readStaffOrderPage(actorId, "REVIEW_NEEDED", 1, 1, getOrderStaffReadClient());
  return page === null ? null : { totalCount: page.totalCount };
});

export const openSupportForRequest = cache(async (actorId: string) =>
  (await readSupportRequestStaffState(actorId, 1, 0, 0)).activeCount);

// Await the actor-checked read first. Only the restricted metrics page needs
// the second count. The queue can change between reads, so don't infer a rate.
export async function supportDeadlinesForRequest(actorId: string) {
  const active = await openSupportForRequest(actorId);
  if (active === 0) return { active, overdue: 0 };
  const overdue = await overdueSupportRequestCount().catch(() => null);
  return { active, overdue: overdue !== null && overdue <= active ? overdue : null };
}

import { caseStatusFilter, caseStatusLabel } from "./caseLabels.ts";
import { parseBoundedPositiveIntParam } from "./queryParams.ts";

type QueueKey = "flaggedPage" | "reviewPage" | "orderPage" | "casePage";
export type StaffReviewParams = Partial<Record<QueueKey | "status", string | string[]>>;

// Rebuild the destination from a known queue and its displayed page.
// A thread cursor belongs only to the Case history link.
export function staffReviewNavigation(params: StaffReviewParams, fallback: "cases" | "orders") {
  for (const key of ["flaggedPage", "reviewPage", "orderPage", "casePage"] as const) {
    const raw = params[key];
    if (typeof raw !== "string") continue;
    const page = parseBoundedPositiveIntParam(raw, 0, 1000);
    if (!page) continue;
    const origin = `?${key}=${page}`;
    if (key === "flaggedPage") {
      return { origin, queueHref: `/admin/flagged?page=${page}`, queueLabel: "Orders needing review" } as const;
    }
    if (key === "reviewPage") {
      return { origin, queueHref: `/admin/orders?filter=review&page=${page}`, queueLabel: "Orders needing review" } as const;
    }
    if (key === "orderPage") {
      return { origin, queueHref: `/admin/orders?page=${page}`, queueLabel: "All orders" } as const;
    }
    const status = caseStatusFilter(params.status);
    const filter = status ? `&status=${status}` : "";
    return {
      origin: origin + filter,
      queueHref: `/admin/cases?page=${page}${filter}`,
      queueLabel: status ? `Cases · ${caseStatusLabel(status)}` : "All cases",
    } as const;
  }
  return fallback === "cases"
    ? { origin: "", queueHref: "/admin/cases", queueLabel: "All cases" } as const
    : { origin: "", queueHref: "/admin/orders", queueLabel: "All orders" } as const;
}

export type StaffReviewHref = ReturnType<typeof staffReviewNavigation>["queueHref"];

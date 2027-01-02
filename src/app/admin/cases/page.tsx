// src/app/admin/cases/page.tsx
import { orderNumber } from "@/lib/orderNumber";
import LocalDate from "@/components/LocalDate";
import Link from "next/link";
import type { CaseStatus } from "@prisma/client";
import { auth } from "@clerk/nextjs/server";
import { adminActionRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { CASE_STATUS_LABELS, caseStatusFilter, caseStatusLabel } from "@/lib/caseLabels";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { redirect } from "next/navigation";
import { getVisibleCaseById } from "@/lib/caseReadAuthority";
import { getStaffCaseQueue } from "@/lib/caseStaffQueueAuthority";
import { ChevronRight } from "@/components/icons";

const PAGE_SIZE = 25;

const VALID_STATUSES = Object.keys(CASE_STATUS_LABELS) as CaseStatus[];

const REASON_LABELS: Record<string, string> = {
  NOT_RECEIVED: "Item not received",
  NOT_AS_DESCRIBED: "Not as described",
  DAMAGED: "Item arrived damaged",
  WRONG_ITEM: "Wrong item received",
  OTHER: "Other",
};

// A case can enter staff review long after its original opening.
function caseAge(createdAt: Date, nowMs: number) {
  const hours = Math.floor((nowMs - createdAt.getTime()) / 3_600_000);
  if (hours < 0) return "Unknown";
  if (hours === 0) return "Under 1 hour";
  if (hours < 24) return hours === 1 ? "1 hour" : `${hours} hours`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day" : `${days} days`;
}

function CaseStatusBadge({ status }: { status: CaseStatus }) {
  const color =
    status === "OPEN"
      ? "bg-amber-100 text-amber-800"
      : status === "IN_DISCUSSION"
      ? "bg-blue-100 text-blue-800"
      : status === "PENDING_CLOSE"
      ? "bg-teal-100 text-teal-800"
      : status === "UNDER_REVIEW"
      ? "bg-purple-100 text-purple-800"
      : status === "RESOLVED"
      ? "bg-green-100 text-green-800"
      : "bg-neutral-100 text-neutral-600"; // CLOSED
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${color}`}>
      {caseStatusLabel(status)}
    </span>
  );
}

export default async function AdminCasesPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; status?: string | string[]; lookup?: string | string[] }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const { page: pageParam, status: statusParam, lookup } = await searchParams;
  const requestedPage = parseBoundedPositiveIntParam(pageParam, 1, 1000);

  const statusFilter = caseStatusFilter(statusParam);

  const queue = await getStaffCaseQueue({
    actorUserId: staff.id,
    statusFilter: statusFilter ?? null,
    requestedPage,
    pageSize: PAGE_SIZE,
  });
  if (!queue) redirect("/");
  const total = queue.totalCount;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = queue.safePage;
  // The fixed authority orders unresolved rows newest first. A mixed or
  // terminal queue also sorts by resolution date, so its last page differs.
  const activeFilter = statusFilter && statusFilter !== "CLOSED" && statusFilter !== "RESOLVED";
  const lastPage = Math.min(totalPages, 1000);
  const origin = new URLSearchParams({ casePage: String(safePage) });
  if (statusFilter) origin.set("status", statusFilter);
  const cases = queue.cases;
  const nowMs = Date.now();

  function pagerHref(p: number) {
    const params = new URLSearchParams();
    params.set("page", String(p));
    if (statusFilter) params.set("status", statusFilter);
    return `?${params.toString()}`;
  }

  const queueHref = "/admin/cases" + pagerHref(safePage);
  const detailOrigin = origin.toString();
  const staffId = staff.id;

  // POST keeps pasted text out of the URL until the staff reader confirms an exact match.
  async function findCase(data: FormData) {
    "use server";
    const { userId } = await auth();
    if (!userId) redirect("/");
    const { success } = await safeRateLimit(adminActionRatelimit, userId);
    if (!success) redirect(queueHref + "&lookup=limited");

    const viewer = await requireAdminPageAccess();
    if (!viewer || viewer.id !== staffId) redirect(queueHref);

    const values = data.getAll("caseId");
    const raw = values.length === 1 ? values[0] : null;
    const id = typeof raw === "string" ? raw.trim().replace(/^#/, "") : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{8,190}$/.test(id)) redirect(queueHref + "&lookup=invalid");

    const record = await getVisibleCaseById({ actorUserId: viewer.id, caseId: id });
    if (!record?.actsAsStaff || record.id !== id || (statusFilter && record.status !== statusFilter)) {
      redirect(queueHref + "&lookup=missing");
    }
    redirect("/admin/cases/" + encodeURIComponent(record.id) + "?" + detailOrigin);
  }

  function filterHref(s?: string) {
    const params = new URLSearchParams();
    if (s) params.set("status", s);
    return `?${params.toString()}`;
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <h1 className="font-display text-2xl font-semibold">Cases</h1>
      </div>
      <p className="text-sm text-neutral-500 mb-4">{total} case{total !== 1 ? "s" : ""}</p>

      {/* Status filter tabs */}
      <div className="flex gap-1.5 mb-6 flex-wrap">
        <Link
          href={filterHref()}
          className={`rounded-full border px-3 py-1 text-xs font-medium ${
            !statusFilter
              ? "bg-[#2C1F1A] text-white border-[#2C1F1A]"
              : "bg-white text-neutral-600 hover:bg-neutral-50"
          }`}
        >
          All
        </Link>
        {VALID_STATUSES.map((s) => (
          <Link
            key={s}
            href={filterHref(s)}
            className={`rounded-full border px-3 py-1 text-xs font-medium ${
              statusFilter === s
                ? "bg-[#2C1F1A] text-white border-[#2C1F1A]"
                : "bg-white text-neutral-600 hover:bg-neutral-50"
            }`}
          >
            {caseStatusLabel(s)}
          </Link>
        ))}
      </div>

      <form action={findCase} role="search" className="mb-5">
        <label htmlFor="case-lookup" className="block text-sm font-medium">Full Case ID</label>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <input
            id="case-lookup"
            name="caseId"
            type="search"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby="case-lookup-hint"
            className="min-w-0 flex-1 basis-52 rounded-lg border border-neutral-300 px-3 py-2 text-base sm:text-sm"
            required
          />
          <button className="btn btn-primary" type="submit">Find Case</button>
        </div>
        <p id="case-lookup-hint" className="mt-1 text-xs text-neutral-600">
          Search all pages{statusFilter ? " in the selected status" : ""}. Expand a Case number in the table to see its full ID.
        </p>
        {lookup === "invalid" && <p role="alert" className="mt-1 text-sm text-red-700">Enter the full Case ID.</p>}
        {lookup === "limited" && (
          <p role="alert" className="mt-1 text-sm text-red-700">Case lookup is temporarily unavailable. Please try again shortly.</p>
        )}
        {lookup === "missing" && (
          <p role="status" className="mt-1 text-sm">
            No matching Case. Check the ID{statusFilter ? " or switch to All" : ""}.
          </p>
        )}
      </form>

      {totalPages > lastPage && (
        <p className="mb-3 text-sm text-amber-900">
          This view is limited to the first 25,000 cases. {statusFilter ? "Later pages are unavailable." : "Choose a status to narrow the results."}
        </p>
      )}
      {activeFilter && total > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-neutral-600">Age starts when the case opened, even if its status changed later.</span>
          {safePage < lastPage && totalPages === lastPage && (
            <Link href={pagerHref(lastPage)} prefetch={false} className="font-medium underline underline-offset-4">
              Oldest cases
            </Link>
          )}
        </div>
      )}
      {total === 0 ? (
        <div className="card-section px-6 py-16 text-center text-neutral-500">
          No cases{statusFilter ? ` with status ${caseStatusLabel(statusFilter)}` : ""}.
        </div>
      ) : (
        <>
          <div className="relative rounded-xl border border-neutral-200 bg-white overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Cases by status</caption>
              <thead className="border-b border-neutral-100 bg-neutral-50 text-left">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Case</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Order</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Buyer</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Shop</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Reason</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Status</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500 text-right">Msgs</th>
                  <th scope="col" className="px-4 py-3 font-medium text-neutral-500">Since opening</th>
                  <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {cases.map((c) => (
                  <tr key={c.id} className="hover:bg-neutral-50">
                    <td className="px-4 py-3 font-mono text-xs text-neutral-500">
                      <details className="w-32 max-w-full">
                        <summary className="cursor-pointer py-1 underline underline-offset-2">
                          #{c.id.slice(-8)}<span className="sr-only"> · Full Case ID</span>
                        </summary>
                        <span className="block select-all break-all text-neutral-800">{c.id}</span>
                      </details>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-neutral-500">
                      #{orderNumber(c.orderId)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-neutral-800">
                        {c.buyerLabel}
                      </div>
                      {c.buyerSecondaryEmail && (
                        <div className="text-xs text-neutral-500">
                          {c.buyerSecondaryEmail}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-neutral-700">
                      {c.sellerLabel}
                    </td>
                    <td className="px-4 py-3 text-neutral-600 text-xs">
                      {REASON_LABELS[c.reason] ?? c.reason}
                    </td>
                    <td className="px-4 py-3">
                      <CaseStatusBadge status={c.status} />
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-neutral-500 text-xs">
                      {c.messageCount}
                    </td>
                    <td className="px-4 py-3 text-xs text-neutral-500 whitespace-nowrap">
                      {c.status === "RESOLVED" || c.status === "CLOSED" ? (
                        <>Opened <LocalDate date={c.createdAt} dateOnly /></>
                      ) : (
                        <span className={nowMs - c.createdAt.getTime() > 3 * 86_400_000 ? "font-medium text-red-700" : ""}>
                          {caseAge(c.createdAt, nowMs)}
                        </span>
                      )}
                    </td>
                    <td className="sticky right-0 bg-white px-4 py-3 shadow-[-1px_0_0_#e5e5e5]">
                      <Link
                        href={`/admin/cases/${encodeURIComponent(c.id)}?${origin.toString()}`}
                        className="group inline-flex items-center gap-1 py-1.5 font-medium text-[#2C1F1A] hover:underline text-xs whitespace-nowrap"
                      >
                        View
                        <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="mt-4 flex flex-col items-center gap-3 text-sm text-neutral-500 sm:flex-row sm:justify-between">
            <span className="text-center sm:text-left">
              {total} case{total !== 1 ? "s" : ""} · Page {safePage} of {lastPage}
            </span>
            <div className="flex gap-2">
              {safePage > 1 ? (
                <Link
                  href={pagerHref(safePage - 1)}
                  className="btn btn-secondary btn-sm"
                >
                  Previous
                </Link>
              ) : (
                <span className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-sm font-medium text-neutral-300 cursor-not-allowed">
                  Previous
                </span>
              )}
              {safePage < lastPage ? (
                <Link
                  href={pagerHref(safePage + 1)}
                  className="btn btn-secondary btn-sm"
                >
                  Next
                </Link>
              ) : (
                <span className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-sm font-medium text-neutral-300 cursor-not-allowed">
                  Next
                </span>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

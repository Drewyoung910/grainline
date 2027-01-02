import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import LocalDate from "@/components/LocalDate";
import AdminPinGate from "@/components/AdminPinGate";
import { UndoActionButton } from "@/components/UndoActionButton";
import { isUndoableAdminAction } from "@/lib/audit";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { truncateText } from "@/lib/sanitize";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { userStaffAdminLabels } from "@/lib/userStaffAccess";
import {
  adminAuditLogStaffCount,
  adminAuditLogStaffPage,
  adminAuditLogStaffUndoSource,
} from "@/lib/adminAuditLogAccess";
import type { Metadata } from "next";
import { ChevronRight } from "@/components/icons";

export const metadata: Metadata = { title: "Audit Log — Admin" };

const ACTION_COLORS: Record<string, string> = {
  BAN_USER: "bg-red-100 text-red-800",
  UNBAN_USER: "bg-green-100 text-green-800",
  APPROVE_LISTING: "bg-green-100 text-green-800",
  REJECT_LISTING: "bg-red-100 text-red-800",
  REMOVE_LISTING: "bg-red-100 text-red-800",
  HOLD_LISTING: "bg-amber-100 text-amber-800",
  AI_HOLD_LISTING: "bg-amber-100 text-amber-800",
  MARK_ORDER_REVIEWED: "bg-blue-100 text-blue-800",
  APPEND_ORDER_NOTE: "bg-blue-100 text-blue-800",
  DELETE_BROADCAST: "bg-red-100 text-red-800",
  APPROVE_BLOG_COMMENT: "bg-green-100 text-green-800",
  DELETE_BLOG_COMMENT: "bg-red-100 text-red-800",
};

const AUDIT_FILTER_ACTIONS = [...new Set([
  ...Object.keys(ACTION_COLORS),
  "SEND_EMAIL",
  "DELETE_REVIEW",
  "UPDATE_SUPPORT_REQUEST",
  "RESOLVE_CASE",
  "RESOLVE_REPORT",
  "REMOVE_LISTING",
  "BAN_USER",
  "UNBAN_USER",
  "BAN_USER_CLERK_SYNC_FAILED",
  "UNDO_BAN_USER_CLERK_SYNC_FAILED",
  "ADMIN_PIN_VERIFY_FAIL",
  "ADMIN_PIN_RATE_LIMIT",
  "APPROVE_GUILD_MEMBER_BLOCKED",
  "APPROVE_GUILD_MASTER_BLOCKED",
])].sort();

export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; action?: string }>;
}) {
  const staff = await requireAdminPageAccess("ADMIN");
  if (!staff) return <AdminPinGate />;

  const { page: pageStr, action: actionParam } = await searchParams;
  const requestedPage = parseBoundedPositiveIntParam(pageStr, 1, 1000);
  const perPage = 30;
  const actionFilter = actionParam ? truncateText(actionParam.trim(), 80) : "";

  const pageHref = (nextPage: number) => {
    const params = new URLSearchParams();
    if (actionFilter) params.set("action", actionFilter);
    params.set("page", String(nextPage));
    return `/admin/audit?${params.toString()}`;
  };

  const staffClient = getOrderStaffReadClient();
  const total = await adminAuditLogStaffCount(staffClient, {
    actorId: staff.id,
    action: actionFilter || null,
  });
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(requestedPage, totalPages);

  const logs = await adminAuditLogStaffPage(staffClient, {
    actorId: staff.id,
    action: actionFilter || null,
    offset: (page - 1) * perPage,
    limit: perPage,
  });
  const adminLabels = await userStaffAdminLabels(staffClient, {
    actorId: staff.id,
    userIds: logs.map((log) => log.adminId),
  });
  const adminLabelById = new Map(adminLabels.map((label) => [label.id, label]));

  const now = Date.now();
  // A ban undo can finish in the database but fail to reach the sign-in
  // provider. Offer Retry only where the latest sync attempt actually failed;
  // the list row doesn't carry that, so read it for the few candidates here.
  const retryCandidates = logs.filter((log) =>
    log.action === "BAN_USER" &&
    log.undone &&
    log.adminId !== staff.id &&
    (now - new Date(log.createdAt).getTime()) / 3600000 <= 24,
  );
  const failedSyncIds = new Set(
    (
      await Promise.all(
        retryCandidates.map((log) =>
          adminAuditLogStaffUndoSource(staffClient, { actorId: staff.id, logId: log.id }).catch(() => null),
        ),
      )
    )
      .filter((source) => source?.latestUndoSyncAction === "UNDO_BAN_USER_CLERK_SYNC_FAILED")
      .map((source) => source!.id),
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">Audit Log</h1>
        <span className="text-sm text-neutral-500">{total} entries</span>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3 rounded-md border border-neutral-200 bg-white px-4 py-3">
        <div>
          <label htmlFor="action" className="block text-xs font-medium text-neutral-500 mb-1">
            Action
          </label>
          {/* Any action name can be typed; the list suggests the common ones,
              including those with no color of their own. */}
          <input
            id="action"
            name="action"
            list="audit-action-options"
            defaultValue={actionFilter}
            placeholder="All actions"
            autoComplete="off"
            className="w-64 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm"
          />
          <datalist id="audit-action-options">
            {AUDIT_FILTER_ACTIONS.map((action) => (
              <option key={action} value={action}>
                {action.replace(/_/g, " ")}
              </option>
            ))}
          </datalist>
        </div>
        <button
          type="submit"
          className="btn btn-primary btn-sm"
        >
          Filter
        </button>
        {actionFilter && (
          <a href="/admin/audit" className="px-2 py-2 text-sm text-neutral-500 hover:text-neutral-800 hover:underline">
            Clear
          </a>
        )}
      </form>

      <div className="card-section overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Admin audit log entries</caption>
          <thead className="border-b border-neutral-200 bg-neutral-50">
            <tr>
              <th scope="col" className="text-left px-4 py-3 font-medium text-neutral-500">Action</th>
              <th scope="col" className="text-left px-4 py-3 font-medium text-neutral-500">Actor</th>
              <th scope="col" className="text-left px-4 py-3 font-medium text-neutral-500">Target</th>
              <th scope="col" className="text-left px-4 py-3 font-medium text-neutral-500">Reason</th>
              <th scope="col" className="text-left px-4 py-3 font-medium text-neutral-500">Time</th>
              <th scope="col" className="text-left px-4 py-3 font-medium text-neutral-500">Undo</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {logs.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-sm text-neutral-500">
                  No audit entries match this filter.
                </td>
              </tr>
            )}
            {logs.map((log) => {
              const adminLabel = adminLabelById.get(log.adminId);
              const hoursAgo = (now - new Date(log.createdAt).getTime()) / 3600000;
              const undoable = isUndoableAdminAction(log.action);
              const ownAction = log.adminId === staff.id;
              const canUndo =
                undoable &&
                !log.undone &&
                !ownAction &&
                hoursAgo <= 24;
              const retrySync = failedSyncIds.has(log.id);

              return (
                <tr key={log.id} className={log.undone ? "opacity-50" : "hover:bg-neutral-50"}>
                  <td className="px-4 py-3">
                    <span
                      className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                        ACTION_COLORS[log.action] ?? "bg-neutral-100 text-neutral-700"
                      }`}
                    >
                      {log.action.replace(/_/g, " ")}
                    </span>
                    {log.undone && (
                      <div className="text-xs text-neutral-500 mt-0.5">Undone</div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium">
                      {log.actorKind === "automated"
                        ? "Automated review"
                        : adminLabel?.name ?? "—"}
                    </div>
                    <div className="text-xs text-neutral-500">
                      {log.actorKind === "automated"
                        ? "System action"
                        : log.actorKind === "user"
                          ? "User action"
                          : adminLabel?.email ?? "Unknown"}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-xs text-neutral-500">{log.targetType}</div>
                    <div className="text-xs font-mono text-neutral-500 truncate max-w-[120px]">
                      {log.targetId}
                    </div>
                  </td>
                  <td className="min-w-44 max-w-xs px-4 py-3 text-neutral-600 [overflow-wrap:anywhere]">
                    {log.reason && log.reason.length > 160 ? (
                      <details>
                        <summary className="cursor-pointer font-medium underline underline-offset-4">Full reason</summary>
                        <p className="mt-1 whitespace-pre-wrap">{log.reason}</p>
                      </details>
                    ) : (
                      <span className="whitespace-pre-wrap">{log.reason ?? "—"}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-neutral-500 text-xs whitespace-nowrap">
                    <LocalDate date={log.createdAt} precise />
                  </td>
                  <td className="px-4 py-3">
                    {undoable ? (
                      <UndoActionButton
                        logId={log.id}
                        canUndo={canUndo}
                        retrySync={retrySync}
                        blockedReason={ownAction && !log.undone ? "Another admin must undo" : undefined}
                      />
                    ) : (
                      <span className="text-xs text-neutral-500">Not undoable</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="flex gap-2 items-center justify-center">
          {page > 1 && (
            <a
              href={pageHref(page - 1)}
              className="btn btn-secondary btn-sm"
            >
              ← Prev
            </a>
          )}
          <span className="text-sm text-neutral-500">
            Page {page} of {totalPages}
          </span>
          {page < totalPages && (
            <a
              href={pageHref(page + 1)}
              className="group btn btn-secondary btn-sm inline-flex items-center gap-1"
            >
              Next
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </a>
          )}
        </div>
      )}
    </div>
  );
}

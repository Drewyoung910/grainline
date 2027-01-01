import LocalDate from "@/components/LocalDate";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { BanUserButton } from "@/components/BanUserButton";
import { AdminEmailForm } from "@/components/admin/AdminEmailForm";
import Link from "next/link";
import type { Metadata } from "next";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { truncateText } from "@/lib/sanitize";
import {
  userStaffDirectoryCount,
  userStaffDirectoryPage,
  userStaffExactEmailTarget,
} from "@/lib/userStaffAccess";
import {
  isDeletedStaffDirectoryAccount,
  userStaffDirectoryAccountState,
} from "@/lib/userStaffDirectoryState";
import { ChevronRight } from "@/components/icons";

export const metadata: Metadata = { title: "Users — Admin" };

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string; email?: string }>;
}) {
  const staff = await requireAdminPageAccess("ADMIN");
  if (!staff) return <AdminPinGate />;

  const { q: qParam, page: pageStr, email: emailParam } = await searchParams;
  const requestedPage = parseBoundedPositiveIntParam(pageStr, 1, 1000);
  const q = truncateText((qParam ?? "").trim(), 200);
  const email = truncateText((emailParam ?? "").trim(), 254);
  const perPage = 30;
  const staffClient = getOrderStaffReadClient();

  const total = await userStaffDirectoryCount(staffClient, { actorId: staff.id, query: q });
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(requestedPage, totalPages);

  const users = await userStaffDirectoryPage(staffClient, { actorId: staff.id, query: q, page });

  const showBanHelp = users.some((user) => !user.banned && user.role !== "ADMIN");

  function pageHref(nextPage: number) {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (nextPage > 1) params.set("page", String(nextPage));
    const qs = params.toString();
    return `/admin/users${qs ? `?${qs}` : ""}`;
  }

  // If ?email= is present, look up user for standalone email form
  let emailTarget: { id: string; name: string | null; email: string } | null = null;
  if (/^[^\s@]+@[^\s@]+$/.test(email)) {
    emailTarget = await userStaffExactEmailTarget(staffClient, {
      actorId: staff.id,
      email: email.toLowerCase(),
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">Users</h1>
        <span className="text-sm text-neutral-500">{total} total</span>
      </div>

      {/* Standalone email form when ?email= param is present */}
      {email && (
        <div className="card-section p-4">
          {emailTarget ? (
            <AdminEmailForm
              // A new recipient starts a fresh draft; without the key Next
              // keeps the old subject and body across ?email= changes.
              key={emailTarget.id}
              userId={emailTarget.id}
              userName={emailTarget.name ?? emailTarget.email}
              defaultOpen
            />
          ) : (
            <p className="text-sm text-neutral-700">
              No Grainline user exists for <span className="font-medium">{email}</span>. Use the
              support mailbox for external replies.
            </p>
          )}
        </div>
      )}

      {/* Search */}
      <form method="get" className="flex min-w-0 flex-col gap-2 sm:flex-row">
        <label htmlFor="admin-user-search" className="sr-only">Search users</label>
        <input
          id="admin-user-search"
          name="q"
          defaultValue={q}
          maxLength={200}
          placeholder="Search by email or name..."
          className="min-w-0 w-full flex-1 border border-neutral-200 px-3 py-2 text-sm focus:outline-none"
        />
        <button
          type="submit"
          className="btn btn-primary btn-sm"
        >
          Search
        </button>
        {q && (
          <Link
            href="/admin/users"
            className="btn btn-secondary btn-sm"
          >
            Clear
          </Link>
        )}
      </form>

      {/* Users table */}
      {showBanHelp && (
        <p id="ban-status-help" className="text-sm text-neutral-600">
          “No ban” doesn’t confirm sign-in access. If an unban showed an error or the person still
          can’t sign in, ask support to check the account. Don’t ban the person again to retry.
        </p>
      )}
      <div className="relative overflow-x-auto rounded-xl border border-neutral-200 bg-white">
        <table className="w-full text-sm" aria-describedby={showBanHelp ? "ban-status-help" : undefined}>
          <caption className="sr-only">Admin user management list</caption>
          <thead className="border-b border-neutral-200 bg-neutral-50">
            <tr>
              <th scope="col" className="text-left px-4 py-3 font-medium text-neutral-500">User</th>
              <th scope="col" className="text-left px-4 py-3 font-medium text-neutral-500">Role</th>
              <th scope="col" className="text-left px-4 py-3 font-medium text-neutral-500">Joined</th>
              <th scope="col" className="text-left px-4 py-3 font-medium text-neutral-500">Status</th>
              <th scope="col" className="sticky right-0 bg-neutral-50 px-4 py-3 text-left font-medium text-neutral-500 shadow-[-1px_0_0_#e5e5e5]">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {users.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-sm text-neutral-500">
                  {q ? `No users match “${q}”.` : "No users found."}
                </td>
              </tr>
            ) : users.map((u) => {
              const accountState = userStaffDirectoryAccountState(u);
              const deleted = isDeletedStaffDirectoryAccount(accountState);
              return (
                <tr
                  key={u.id}
                  className={`group ${deleted ? "bg-neutral-50" : u.banned ? "bg-red-50" : "hover:bg-neutral-50"}`}
                >
                  <td className="px-4 py-3">
                    <div className="font-medium">{u.name ?? "—"}</div>
                    <div className="text-neutral-500 text-xs">{u.email}</div>
                    {u.sellerDisplayName && (
                      <div className="text-xs text-neutral-500">
                        Shop:{" "}
                        <Link
                          href={`/admin/users/${encodeURIComponent(u.id)}`}
                          className="font-medium underline-offset-4 hover:underline"
                        >
                          {u.sellerDisplayName}
                        </Link>
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                      u.role === "ADMIN"
                        ? "bg-purple-100 text-purple-800"
                        : u.role === "EMPLOYEE"
                        ? "bg-blue-100 text-blue-800"
                        : "bg-neutral-100 text-neutral-700"
                    }`}>
                      {u.role}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-neutral-500 text-xs">
                    <LocalDate date={u.createdAt} dateOnly />
                  </td>
                  <td className="px-4 py-3">
                    {deleted ? (
                      <div>
                        <span className="text-xs text-neutral-700 font-medium">Deleted</span>
                        {u.bannedAt && (
                          <div className="text-xs text-neutral-500">
                            <LocalDate date={u.bannedAt} dateOnly />
                          </div>
                        )}
                        {accountState === "deletion_pending" && (
                          <div className="text-xs text-neutral-500 max-w-xs">
                            Clerk account deleted; local cleanup is waiting on open orders or cases.
                          </div>
                        )}
                      </div>
                    ) : u.banned ? (
                      <div>
                        <span className="text-xs text-red-700 font-medium">Banned</span>
                        {u.bannedAt && (
                          <div className="text-xs text-neutral-500">
                            <LocalDate date={u.bannedAt} dateOnly />
                          </div>
                        )}
                        {u.banReason && (
                          <div className="text-xs text-neutral-500 max-w-xs truncate">{u.banReason}</div>
                        )}
                      </div>
                    ) : (
                      <span className="text-xs text-neutral-700 font-medium">No ban</span>
                    )}
                  </td>
                  <td className={`sticky right-0 space-y-1 px-4 py-3 shadow-[-1px_0_0_#e5e5e5] ${
                    deleted ? "bg-neutral-50" : u.banned ? "bg-red-50" : "bg-white group-hover:bg-neutral-50"
                  }`}>
                    {/* Unban fails or re-opens a shop nobody can sign in to, and the email
                        route refuses deleted and banned recipients, so deleted rows get no actions. */}
                    {deleted ? (
                      <span className="text-xs text-neutral-500">No actions</span>
                    ) : (
                      <>
                        {u.role !== "ADMIN" && (
                          <BanUserButton
                            bannedAtMs={u.bannedAt?.getTime() ?? null}
                            userId={u.id}
                            isBanned={u.banned}
                            userName={u.name ?? u.email}
                          />
                        )}
                        {u.banned ? (
                          // The email route refuses banned recipients, so don't
                          // offer a composer that can't send.
                          <span className="block text-xs text-neutral-500">No email while banned</span>
                        ) : (
                          <Link
                            href={`/admin/users?email=${encodeURIComponent(u.email)}`}
                            className="text-xs font-medium text-[#2C1F1A] hover:underline"
                          >
                            Email
                          </Link>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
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

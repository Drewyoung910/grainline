// src/app/admin/broadcasts/page.tsx
import { prisma } from "@/lib/db";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import DeleteBroadcastButton from "./DeleteBroadcastButton";
import { logAdminActionOrThrow } from "@/lib/audit";
import { publicSellerPath } from "@/lib/publicPaths";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import { adminActionRatelimit, broadcastRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { resetRateLimitTokens } from "@/lib/ratelimitPolicy";
import { logServerError } from "@/lib/serverErrorLogger";
import { truncateText } from "@/lib/sanitize";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import AdminPinGate from "@/components/AdminPinGate";
import { withDbUserContext } from "@/lib/dbUserContext";
import { deleteSellerBroadcastNotificationServiceRows } from "@/lib/notificationServiceAccess";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { userStaffAdminLabels } from "@/lib/userStaffAccess";
import {
  sellerProfileStaffBroadcastTargets,
} from "@/lib/sellerProfileStaffAccess";
import { cancelSellerBroadcastEmails } from "@/lib/emailServiceAccess";
import { ChevronRight } from "@/components/icons";

async function deleteBroadcast(_previous: string | null, formData: FormData): Promise<string | null> {
  "use server";
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { success } = await safeRateLimit(adminActionRatelimit, userId);
  if (!success) return "Too many requests. Please try again in a moment.";
  const user = await requireAdminPageAccess();
  if (!user) redirect("/admin/broadcasts");

  const id = String(formData.get("id") ?? "");
  if (id) {
    const result = await withDbUserContext(user.id, async (tx) => {
      // The mail operation locks the maker and update before any removal.
      // Its two refusal outcomes perform no writes.
      const cancellation = await cancelSellerBroadcastEmails(tx, id);
      if (cancellation === "delivery_pending") return { pending: true } as const;
      if (cancellation === "missing") return null;
      const broadcast = await tx.sellerBroadcast.findUnique({
        where: { id },
        select: {
          id: true,
          sellerProfileId: true,
          recipientCount: true,
        },
      });
      if (!broadcast) throw new Error("Shop update changed before removal");
      await logAdminActionOrThrow({
        client: tx,
        adminId: user.id,
        action: "DELETE_BROADCAST",
        targetType: "SELLER_BROADCAST",
        targetId: broadcast.id,
        metadata: {
          sellerProfileId: broadcast.sellerProfileId,
          recipientCount: broadcast.recipientCount,
        },
      });
      const deleted = await tx.sellerBroadcast.deleteMany({ where: { id } });
      if (deleted.count !== 1) throw new Error("Shop update changed during removal");
      await deleteSellerBroadcastNotificationServiceRows(tx, broadcast.id);
      return { pending: false, sellerId: broadcast.sellerProfileId } as const;
    });
    if (result?.pending) {
      return "Email delivery is still unresolved. The update is unchanged. Try again later.";
    }
    const deletedSellerProfileId = result?.sellerId;
    // A removed broadcast should not cost the maker their weekly send. The
    // database 7-day check on their latest remaining broadcast still applies.
    if (deletedSellerProfileId) {
      await resetRateLimitTokens(broadcastRatelimit, deletedSellerProfileId).catch((error) =>
        logServerError(error, {
          source: "admin_broadcast_delete_token_refund",
          extra: { sellerProfileId: deletedSellerProfileId },
        }));
    }
  }
  revalidatePath("/admin/broadcasts");
  return null;
}

export default async function AdminBroadcastsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; q?: string }>;
}) {
  const staff = await requireAdminPageAccess();
  if (!staff) return <AdminPinGate />;
  const sp = await searchParams;
  const requestedPage = parseBoundedPositiveIntParam(sp.page, 1, 1000);
  const q = truncateText((sp.q ?? "").trim(), 200);
  const pageSize = 25;

  const where = q
    ? { message: { contains: q, mode: "insensitive" as const } }
    : {};

  const total = await prisma.sellerBroadcast.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);

  const broadcasts = await prisma.sellerBroadcast.findMany({
    where,
    orderBy: [{ sentAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * pageSize,
    take: pageSize,
    select: {
      id: true,
      message: true,
      imageUrl: true,
      sentAt: true,
      recipientCount: true,
    },
  });
  const sellerTargets = await sellerProfileStaffBroadcastTargets(getOrderStaffReadClient(), {
    actorId: staff.id,
    broadcastIds: broadcasts.map((broadcast) => broadcast.id),
  });
  const sellerTargetByBroadcastId = new Map(
    sellerTargets.map((target) => [target.broadcastId, target]),
  );
  const sellerLabels = await userStaffAdminLabels(getOrderStaffReadClient(), {
    actorId: staff.id,
    userIds: sellerTargets.map((target) => target.sellerUserId),
  });
  const sellerLabelById = new Map(sellerLabels.map((label) => [label.id, label]));

  function buildHref(overrides: Record<string, string>) {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (page > 1) p.set("page", String(page));
    for (const [k, v] of Object.entries(overrides)) {
      if (v) p.set(k, v); else p.delete(k);
    }
    const qs = p.toString();
    return `/admin/broadcasts${qs ? `?${qs}` : ""}`;
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="font-display text-2xl font-semibold">Shop Broadcasts</h1>
        <span className="text-sm text-neutral-500">{total} total</span>
      </div>

      {/* Search */}
      <form method="get" className="mb-6 flex flex-col gap-2 sm:flex-row">
        <label htmlFor="broadcast-search" className="sr-only">Search broadcasts</label>
        <input
          id="broadcast-search"
          name="q"
          defaultValue={q}
          maxLength={200}
          placeholder="Search message text…"
          className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm"
        />
        <button type="submit" className="btn btn-primary btn-sm">
          Search
        </button>
        {q && (
          <Link href="/admin/broadcasts" className="btn btn-secondary btn-sm">
            Clear
          </Link>
        )}
      </form>

      {broadcasts.length === 0 ? (
        <div className="card-section p-10 text-center text-neutral-500">
          No broadcasts found.
        </div>
      ) : (
        <div className="space-y-3">
          {broadcasts.map((b, index) => {
            const sellerTarget = sellerTargetByBroadcastId.get(b.id);
            // A missing maker or a deleted maker account has no public shop page,
            // so the name renders as text instead of a "#" or 404 link.
            const sellerShopLinkable = Boolean(
              sellerTarget && !sellerLabelById.get(sellerTarget.sellerUserId)?.deletedAt,
            );
            return (
              <div key={b.id} className="card-section p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mb-1">
                      {sellerTarget && sellerShopLinkable ? (
                        <Link
                          href={publicSellerPath(sellerTarget.sellerProfileId, sellerTarget.sellerDisplayName)}
                          className="text-sm font-medium text-neutral-800 hover:underline"
                        >
                          {sellerTarget.sellerDisplayName}
                        </Link>
                      ) : (
                        <span className="text-sm font-medium text-neutral-800">
                          {sellerTarget?.sellerDisplayName ?? "Unknown maker"}
                        </span>
                      )}
                      <span className="text-xs text-neutral-500">
                        {sellerTarget
                          ? sellerLabelById.get(sellerTarget.sellerUserId)?.email ?? "Unknown"
                          : "Unknown"}
                      </span>
                      <span className="text-xs text-neutral-300">·</span>
                      <span className="text-xs text-neutral-500">
                        {new Date(b.sentAt).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                      <span className="text-xs text-neutral-300">·</span>
                      <span className="text-xs text-neutral-500">
                        {b.recipientCount} recipient{b.recipientCount !== 1 ? "s" : ""}
                      </span>
                    </div>
                    <p className="text-sm text-neutral-700 whitespace-pre-line break-words">{b.message}</p>
                    {b.imageUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={b.imageUrl}
                        alt="Broadcast attachment"
                        className="mt-2 rounded-lg max-h-40 object-cover"
                      />
                    )}
                  </div>
                  <DeleteBroadcastButton
                    id={b.id}
                    deleteLabel={`Delete broadcast from ${sellerTarget?.sellerDisplayName.trim() || "Unknown maker"}, result ${(page - 1) * pageSize + index + 1}`}
                    action={deleteBroadcast}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex justify-center gap-2 mt-8">
          {page > 1 && (
            <Link href={buildHref({ page: String(page - 1) })} className="btn btn-secondary btn-sm">
              ← Previous
            </Link>
          )}
          <span className="rounded-lg border px-4 py-2 text-sm bg-neutral-50 text-neutral-500">
            Page {page} of {totalPages}
          </span>
          {page < totalPages && (
            <Link href={buildHref({ page: String(page + 1) })} className="group btn btn-secondary btn-sm inline-flex items-center gap-1">
              Next
              <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

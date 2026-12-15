// src/app/dashboard/notifications/page.tsx
import { auth } from "@clerk/nextjs/server";
import MarkAllReadButton from "./MarkAllReadButton";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { userClerkGate, userIdByClerkId } from "@/lib/userIdentityAccess";
import {
  markOwnerNotificationsRead,
  ownerNotificationFilteredPageData,
  ownerNotificationPageData,
  type NotificationPageFilter,
} from "@/lib/notificationOwnerAccess";
import { isMissingDatabaseFunction } from "@/lib/databaseErrors";
import { presentNotificationText } from "@/lib/notificationText";
import SegmentedControl from "@/components/SegmentedControl";
import { markReadRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { safeNotificationPath } from "@/lib/notificationLinks";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };

import {
  Bell,
  Package,
  MessageCircle,
  Heart,
  BookOpen,
  Commission,
  CustomWork,
  AlertTriangle,
  CheckCircle,
  XCircle,
  Star,
  User,
} from "@/components/icons";
import type { NotificationType } from "@prisma/client";
import LocalDate from "@/components/LocalDate";
import NotificationPageLink from "@/components/NotificationPageLink";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

const PAGE_SIZE = 20;

const FILTER_PARAMS: Record<string, NotificationPageFilter> = {
  unread: "UNREAD",
  orders: "ORDERS",
  messages: "MESSAGES",
  activity: "ACTIVITY",
};
const FILTER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "all", label: "All" },
  { value: "unread", label: "Unread" },
  { value: "orders", label: "Orders" },
  { value: "messages", label: "Messages" },
  { value: "activity", label: "Activity" },
];
const FILTER_EMPTY: Record<string, string> = {
  unread: "Nothing unread. You're all caught up.",
  orders: "No order notifications yet.",
  messages: "No message notifications yet.",
  activity: "No follows, favorites or reviews yet.",
};

function notificationsHref(filter: string, page = 1) {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("filter", filter);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/dashboard/notifications?${query}` : "/dashboard/notifications";
}

function typeIcon(type: NotificationType) {
  switch (type) {
    case "NEW_ORDER":
    case "ORDER_SHIPPED":
    case "ORDER_DELIVERED":
      return { Icon: Package, color: "text-green-600" };
    case "NEW_MESSAGE":
    case "CASE_MESSAGE":
      return { Icon: MessageCircle, color: "text-blue-600" };
    case "NEW_FAVORITE":
      return { Icon: Heart, color: "text-red-500" };
    case "CUSTOM_ORDER_REQUEST":
    case "CUSTOM_ORDER_LINK":
      return { Icon: CustomWork, color: "text-amber-700" };
    case "COMMISSION_INTEREST":
      return { Icon: Commission, color: "text-teal-600" };
    // Good news shouldn't wear a warning sign.
    case "CASE_RESOLVED":
    case "REFUND_ISSUED":
      return { Icon: CheckCircle, color: "text-green-700" };
    case "CASE_OPENED":
    case "ACCOUNT_WARNING":
    case "LISTING_FLAGGED_BY_USER":
    case "PAYMENT_DISPUTE":
      return { Icon: AlertTriangle, color: "text-amber-500" };
    case "VERIFICATION_APPROVED":
      return { Icon: CheckCircle, color: "text-green-600" };
    case "VERIFICATION_REJECTED":
    case "PAYOUT_FAILED":
      return { Icon: XCircle, color: "text-red-500" };
    case "BACK_IN_STOCK":
    case "LOW_STOCK":
      return { Icon: Bell, color: "text-neutral-500" };
    case "NEW_REVIEW":
      return { Icon: Star, color: "text-amber-500" };
    case "NEW_BLOG_COMMENT":
    case "BLOG_COMMENT_REPLY":
      return { Icon: BookOpen, color: "text-neutral-500" };
    case "NEW_FOLLOWER":
      return { Icon: User, color: "text-neutral-500" };
    default:
      return { Icon: Bell, color: "text-neutral-500" };
  }
}

// Says whether the write ran (it can touch zero rows when another tab already
// read them; that still counts), so the button broadcasts only real changes.
async function markAllRead(): Promise<{ ok: boolean; error?: string }> {
  "use server";
  const { userId } = await auth();
  if (!userId) return { ok: false, error: "Sign in again to mark notifications read." };
  const { success } = await safeRateLimit(markReadRatelimit, userId);
  if (!success) return { ok: false, error: "Too many requests. Try again in a moment." };
  const me = await userClerkGate(prisma, userId);
  if (!me) return { ok: false, error: "This account can't update notifications." };
  if (me.banned || me.deletedAt) return { ok: false, error: "This account can't update notifications." };
  await markOwnerNotificationsRead(me.id);
  revalidatePath("/dashboard/notifications");
  return { ok: true };
}

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; filter?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/notifications");

  const me = await userIdByClerkId(prisma, userId);
  if (!me) redirect("/sign-in");

  const { page: pageStr, filter: rawFilter } = await searchParams;
  const requestedPage = parseBoundedPositiveIntParam(pageStr, 1, 1000);
  const requestedFilter =
    typeof rawFilter === "string" && Object.hasOwn(FILTER_PARAMS, rawFilter) ? rawFilter : "all";

  // Filters need the filtered database function; before that release is
  // applied, fall back to the unfiltered list and hide the filter control.
  let filtersAvailable = true;
  let data: Awaited<ReturnType<typeof ownerNotificationPageData>>;
  if (requestedFilter === "all") {
    data = await ownerNotificationPageData(me.id, { requestedPage, pageSize: PAGE_SIZE });
  } else {
    try {
      data = await ownerNotificationFilteredPageData(me.id, {
        filter: FILTER_PARAMS[requestedFilter],
        requestedPage,
        pageSize: PAGE_SIZE,
      });
    } catch (error) {
      if (!isMissingDatabaseFunction(error)) throw error;
      filtersAvailable = false;
      data = await ownerNotificationPageData(me.id, { requestedPage, pageSize: PAGE_SIZE });
    }
  }
  const filter = filtersAvailable ? requestedFilter : "all";
  const { notifications, page, totalPages, unreadCount } = data;

  return (
    <main className="max-w-2xl mx-auto p-8">
      <WorkspacePageHeader
        title="Notifications"
        description={unreadCount > 0 ? `${unreadCount} unread` : "You're all caught up."}
        actions={unreadCount > 0 ? <MarkAllReadButton action={markAllRead} /> : undefined}
      />

      {filtersAvailable && (
        <div className="-mx-1 mb-4 overflow-x-auto px-1 pb-1">
        <SegmentedControl
          label="Filter notifications"
          value={filter}
          size="sm"
          linkScroll={false}
          options={FILTER_OPTIONS.map((option) => ({
            ...option,
            href: notificationsHref(option.value),
          }))}
        />
        </div>
      )}

      {notifications.length === 0 ? (
        <div className="card-section p-10 text-center text-neutral-500 text-sm">
          {FILTER_EMPTY[filter] ?? "No notifications yet. Check back after your first sale or message."}
        </div>
      ) : (
        <ul className="divide-y divide-neutral-100 card-section overflow-hidden">
          {notifications.map((n) => {
            const { Icon, color } = typeIcon(n.type);
            const path = safeNotificationPath(n.link);
            const rowContent = (
              <>
                {/* Unread: espresso dot and bold title. Read rows step back
                    (muted text) rather than the unread ones getting a tint
                    that made read rows look brighter. */}
                {!n.read ? (
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#2C1F1A]">
                    <span className="sr-only">Unread</span>
                  </span>
                ) : (
                  <span className="mt-1.5 h-2 w-2 shrink-0" />
                )}
                <Icon size={18} className={`mt-0.5 shrink-0 ${n.read ? "opacity-60 " : ""}${color}`} />
                <div className="min-w-0 flex-1">
                  <p className={`text-sm leading-tight ${n.read ? "font-normal text-neutral-600" : "font-semibold text-neutral-900"}`}>{presentNotificationText(n.title, n.type)}</p>
                  <p className={`text-sm mt-0.5 ${n.read ? "text-neutral-500" : "text-neutral-700"}`}>{presentNotificationText(n.body, n.type)}</p>
                  <p className="text-xs text-neutral-500 mt-1">
                    <LocalDate date={n.createdAt} />
                  </p>
                </div>
              </>
            );

            return (
              <li
                key={n.id}
                className="bg-white"
              >
                {path ? (
                  <NotificationPageLink
                    id={n.id}
                    href={path}
                    read={n.read}
                    className="flex items-start gap-4 px-5 py-4 hover:bg-neutral-50"
                  >
                    {rowContent}
                  </NotificationPageLink>
                ) : (
                  <div className="flex items-start gap-4 px-5 py-4">{rowContent}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {totalPages > 1 && (
        <div className="flex justify-center gap-2 mt-8">
          {page > 1 && (
            <Link
              href={notificationsHref(filter, page - 1)}
              className="btn btn-secondary btn-sm"
            >
              Previous
            </Link>
          )}
          <span className="text-sm text-neutral-500 py-1">
            Page {page} of {totalPages}
          </span>
          {page < totalPages && (
            <Link
              href={notificationsHref(filter, page + 1)}
              className="btn btn-secondary btn-sm"
            >
              Next
            </Link>
          )}
        </div>
      )}
    </main>
  );
}

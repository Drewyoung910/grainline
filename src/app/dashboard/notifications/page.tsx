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
  ownerNotificationPageData,
} from "@/lib/notificationOwnerAccess";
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
  CustomWork,
  AlertTriangle,
  CheckCircle,
  XCircle,
  Star,
  Edit,
  User,
} from "@/components/icons";
import type { NotificationType } from "@prisma/client";
import LocalDate from "@/components/LocalDate";
import NotificationPageLink from "@/components/NotificationPageLink";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";

const PAGE_SIZE = 20;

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
      return { Icon: Edit, color: "text-neutral-500" };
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
  searchParams: Promise<{ page?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/notifications");

  const me = await userIdByClerkId(prisma, userId);
  if (!me) redirect("/sign-in");

  const { page: pageStr } = await searchParams;
  const requestedPage = parseBoundedPositiveIntParam(pageStr, 1, 1000);

  const { notifications, page, totalPages, unreadCount } = await ownerNotificationPageData(me.id, {
    requestedPage,
    pageSize: PAGE_SIZE,
  });

  return (
    <main className="max-w-2xl mx-auto p-8">
      <WorkspacePageHeader
        title="Notifications"
        description={unreadCount > 0 ? `${unreadCount} unread` : "You're all caught up."}
        actions={unreadCount > 0 ? <MarkAllReadButton action={markAllRead} /> : undefined}
      />

      {notifications.length === 0 ? (
        <div className="card-section p-10 text-center text-neutral-500 text-sm">
          No notifications yet. Check back after your first sale or message.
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
                  <p className={`text-sm leading-tight ${n.read ? "font-normal text-neutral-600" : "font-semibold text-neutral-900"}`}>{n.title}</p>
                  <p className={`text-sm mt-0.5 ${n.read ? "text-neutral-500" : "text-neutral-700"}`}>{n.body}</p>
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
              href={`/dashboard/notifications?page=${page - 1}`}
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
              href={`/dashboard/notifications?page=${page + 1}`}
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

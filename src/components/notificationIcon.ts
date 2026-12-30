import type { NotificationType } from "@prisma/client";
import {
  AlertTriangle,
  Bell,
  BookOpen,
  CheckCircle,
  Commission,
  CustomWork,
  Heart,
  Info,
  MessageCircle,
  Package,
  Star,
  User,
  XCircle,
} from "@/components/icons";

type NotificationIcon = {
  Icon: typeof Bell;
  color: string;
};

const defaultNotificationIcon: NotificationIcon = {
  Icon: Bell,
  color: "text-neutral-500",
};

// A new bell event can arrive before the local Prisma client knows its type.
export type NotificationDisplayType = NotificationType | "REVIEW_REPLY";

const notificationIcons: Record<NotificationDisplayType, NotificationIcon> = {
  NEW_MESSAGE: { Icon: MessageCircle, color: "text-blue-600" },
  NEW_ORDER: { Icon: Package, color: "text-green-600" },
  ORDER_SHIPPED: { Icon: Package, color: "text-green-600" },
  ORDER_DELIVERED: { Icon: Package, color: "text-green-600" },
  CASE_OPENED: { Icon: AlertTriangle, color: "text-amber-500" },
  CASE_MESSAGE: { Icon: MessageCircle, color: "text-blue-600" },
  // A closed Case can be upheld, dismissed, or otherwise resolved.
  CASE_RESOLVED: { Icon: Info, color: "text-neutral-600" },
  // A refund event can precede provider settlement.
  REFUND_ISSUED: { Icon: Info, color: "text-neutral-600" },
  CUSTOM_ORDER_REQUEST: { Icon: CustomWork, color: "text-amber-700" },
  CUSTOM_ORDER_LINK: { Icon: CustomWork, color: "text-amber-700" },
  VERIFICATION_APPROVED: { Icon: CheckCircle, color: "text-green-600" },
  VERIFICATION_REJECTED: { Icon: XCircle, color: "text-red-500" },
  BACK_IN_STOCK: { Icon: Bell, color: "text-neutral-500" },
  NEW_REVIEW: { Icon: Star, color: "text-amber-500" },
  REVIEW_REPLY: { Icon: Star, color: "text-amber-500" },
  LOW_STOCK: { Icon: Bell, color: "text-neutral-500" },
  NEW_FAVORITE: { Icon: Heart, color: "text-red-500" },
  NEW_BLOG_COMMENT: { Icon: BookOpen, color: "text-neutral-500" },
  BLOG_COMMENT_REPLY: { Icon: BookOpen, color: "text-neutral-500" },
  NEW_FOLLOWER: { Icon: User, color: "text-neutral-500" },
  FOLLOWED_MAKER_NEW_LISTING: { Icon: Bell, color: "text-teal-600" },
  FOLLOWED_MAKER_NEW_BLOG: { Icon: BookOpen, color: "text-neutral-500" },
  SELLER_BROADCAST: { Icon: Bell, color: "text-teal-600" },
  COMMISSION_INTEREST: { Icon: Commission, color: "text-teal-600" },
  LISTING_APPROVED: { Icon: CheckCircle, color: "text-green-600" },
  LISTING_REJECTED: { Icon: XCircle, color: "text-red-500" },
  ACCOUNT_WARNING: { Icon: AlertTriangle, color: "text-amber-500" },
  LISTING_FLAGGED_BY_USER: { Icon: AlertTriangle, color: "text-amber-500" },
  PAYMENT_DISPUTE: { Icon: AlertTriangle, color: "text-amber-500" },
  PAYOUT_FAILED: { Icon: XCircle, color: "text-red-500" },
};

export function notificationIcon(type: NotificationDisplayType): NotificationIcon {
  // Keep the display resilient if a newer API enum reaches an older client.
  return notificationIcons[type] ?? defaultNotificationIcon;
}

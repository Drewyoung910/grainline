// src/components/AdminMobileNav.tsx
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Package, AlertTriangle, Shield, Edit, Rss, Eye, User, Star, MessageCircle } from "@/components/icons";
import { isAdminNavItemActive } from "@/lib/adminNavState";
import ScrollFadeRow from "@/components/ScrollFadeRow";

type NavItem = {
  href: string;
  label: string;
  Icon: React.ComponentType<{ size?: number }>;
  badgeKey?: Exclude<keyof Counts, "staffRole">;
  adminOnly?: boolean;
};

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/admin/orders",       label: "Orders",     Icon: Package },
  { href: "/admin/cases",        label: "Cases",      Icon: AlertTriangle, badgeKey: "openCaseCount" as const },
  { href: "/admin/flagged",      label: "Needs Review", Icon: AlertTriangle, badgeKey: "reviewNeededOrderCount" as const },
  { href: "/admin/verification", label: "Verify",     Icon: Shield, badgeKey: "pendingVerificationCount" as const },
  { href: "/admin/blog",         label: "Blog",       Icon: Edit, badgeKey: "pendingCommentCount" as const },
  { href: "/admin/broadcasts",   label: "Broadcasts", Icon: Rss },
  { href: "/admin/review",       label: "Review",     Icon: Eye, badgeKey: "pendingReviewCount" as const },
  { href: "/admin/reviews",       label: "Reviews",    Icon: Star },
  { href: "/admin/reports",      label: "Reports",    Icon: AlertTriangle, badgeKey: "openReportCount" as const },
  { href: "/admin/support",      label: "Support",    Icon: MessageCircle, badgeKey: "openSupportRequestCount" as const },
  { href: "/admin/users",        label: "Users",      Icon: User, adminOnly: true },
  { href: "/admin/audit",        label: "Audit",      Icon: Shield, adminOnly: true },
];

type Counts = {
  staffRole: "EMPLOYEE" | "ADMIN";
  openCaseCount: number;
  reviewNeededOrderCount: number;
  pendingVerificationCount: number;
  pendingCommentCount: number;
  pendingReviewCount: number;
  openSupportRequestCount: number;
  openReportCount: number;
};

export default function AdminMobileNav(counts: Counts) {
  const pathname = usePathname();
  const { staffRole } = counts;

  return (
    <nav aria-label="Admin sections" className="shrink-0 border-b bg-white md:hidden">
      <ScrollFadeRow directChildren className="flex gap-0.5 overflow-x-auto px-1 py-1">
        {NAV_ITEMS.filter(({ adminOnly }) => !adminOnly || staffRole === "ADMIN").map(({ href, label, Icon, badgeKey }) => {
        const active = isAdminNavItemActive(pathname, href);
        const badge = badgeKey ? counts[badgeKey] : 0;
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`relative flex flex-col items-center gap-0.5 px-3 py-2 rounded-lg min-w-[56px] min-h-[44px] justify-center
              ${active
                ? "bg-[#2C1F1A] text-white"
                : "text-neutral-700 hover:bg-neutral-100"
              }`}
          >
            <Icon size={18} />
            {/* Show label on sm+ screens; icon-only on very small */}
            <span className="text-[10px] leading-none hidden xs:block sm:block">{label}</span>
            <span className="text-[10px] leading-none sm:hidden">{label}</span>
            {badge > 0 && (
              <span className="absolute right-1 top-1 min-w-[14px] rounded-full bg-amber-500 px-1 text-[9px] font-bold leading-4 text-white text-center">
                {badge > 99 ? "99+" : badge}
              </span>
            )}
          </Link>
        );
        })}
      </ScrollFadeRow>
    </nav>
  );
}

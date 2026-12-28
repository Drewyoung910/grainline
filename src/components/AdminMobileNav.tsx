// src/components/AdminMobileNav.tsx
"use client";

import React, { useLayoutEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Package, AlertTriangle, Shield, BookOpen, Rss, Eye, BarChart, User, Star, MessageCircle, Tag } from "@/components/icons";
import { isAdminNavItemActive } from "@/lib/adminNavState";
import PhoneHeaderBar from "@/components/PhoneHeaderBar";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import AdminQueueBadge from "@/components/AdminQueueBadge";

type NavItem = {
  href: string;
  label: string;
  Icon: React.ComponentType<{ size?: number }>;
  badgeKey?: Exclude<keyof Counts, "staffRole">;
  adminOnly?: boolean;
};

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/admin/flagged",      label: "Needs Review", Icon: AlertTriangle, badgeKey: "reviewNeededOrderCount" as const },
  { href: "/admin/orders",       label: "Orders",     Icon: Package },
  { href: "/admin/cases",        label: "Cases",      Icon: AlertTriangle, badgeKey: "openCaseCount" as const },
  { href: "/admin/verification", label: "Verify",     Icon: Shield, badgeKey: "pendingVerificationCount" as const },
  { href: "/admin/blog",         label: "Blog",       Icon: BookOpen, badgeKey: "pendingCommentCount" as const },
  { href: "/admin/broadcasts",   label: "Broadcasts", Icon: Rss },
  { href: "/admin/review",       label: "Review",     Icon: Eye, badgeKey: "pendingReviewCount" as const },
  { href: "/admin/reviews",       label: "Reviews",    Icon: Star },
  { href: "/admin/reports",      label: "Reports",    Icon: AlertTriangle, badgeKey: "openReportCount" as const },
  { href: "/admin/support",      label: "Support",    Icon: MessageCircle, badgeKey: "openSupportRequestCount" as const },
  { href: "/admin/balances",     label: "Balances",   Icon: Tag },
  { href: "/admin/metrics",      label: "Metrics",    Icon: BarChart, adminOnly: true },
  { href: "/admin/users",        label: "Users",      Icon: User, adminOnly: true },
  { href: "/admin/audit",        label: "Audit",      Icon: Shield, adminOnly: true },
];

type Counts = {
  staffRole: "EMPLOYEE" | "ADMIN";
  openCaseCount: number | undefined;
  reviewNeededOrderCount: number | undefined;
  pendingVerificationCount: number | undefined;
  pendingCommentCount: number | undefined;
  pendingReviewCount: number | undefined;
  openSupportRequestCount: number | undefined;
  openReportCount: number | undefined;
};

export default function AdminMobileNav(counts: Counts) {
  const pathname = usePathname();
  const { staffRole } = counts;
  const rowRef = useRef<HTMLDivElement>(null);

  // A direct link or reload can land on a section near the end of this long
  // strip. Keep the current section visible without moving the page itself.
  useLayoutEffect(() => {
    const row = rowRef.current;
    const active = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !active) return;
    row.scrollLeft = Math.max(0, active.offsetLeft - (row.clientWidth - active.offsetWidth) / 2);
  }, [pathname]);

  return (
    <PhoneHeaderBar className="relative z-40 shrink-0">
    <nav
      aria-label="Admin sections"
      className="border-b border-stone-200/60 bg-[#F7F5F0]/90 backdrop-blur md:hidden"
    >
      <ScrollFadeRow
        scrollRef={rowRef}
        directChildren
        className="flex gap-0.5 overflow-x-auto px-1 py-1"
      >
        {NAV_ITEMS.filter(({ adminOnly }) => !adminOnly || staffRole === "ADMIN").map(({ href, label, Icon, badgeKey }) => {
        const active = isAdminNavItemActive(pathname, href);
        const badge = badgeKey ? counts[badgeKey] : 0;
        return (
          <Link
            key={href}
            href={href}
            prefetch={href === "/admin/metrics" ? false : undefined}
            aria-current={active ? "page" : undefined}
            className={`relative flex flex-col items-center gap-0.5 px-3 py-2 rounded-lg min-w-[56px] min-h-[44px] justify-center
              ${active
                ? "bg-[#2C1F1A] text-white"
                : "text-neutral-700 hover:bg-neutral-100"
              }`}
          >
            <Icon size={18} />
            <span className="text-[10px] leading-none">{label}</span>
            <AdminQueueBadge count={badge} mobile />
          </Link>
        );
        })}
      </ScrollFadeRow>
    </nav>
    </PhoneHeaderBar>
  );
}

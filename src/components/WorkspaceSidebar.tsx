"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart, Bell, BookOpen, Commission, EyeOff, Grid, Heart, MessageCircle, Package, Rss, Search,
  Settings, Shield, Star, Store, Tag, User,
} from "@/components/icons";
import MediaImage from "@/components/MediaImage";
import PhoneHeaderBar from "@/components/PhoneHeaderBar";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import { avatarInitial } from "@/lib/avatarInitials";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "@/lib/localAccountState";
import {
  accountNavGroups,
  currentWorkspaceHref,
  workshopNavGroups,
  type WorkspaceIcon,
  type WorkspaceKind,
  type WorkspaceNavItem,
} from "@/lib/workspaceNav";

const ICONS: Record<WorkspaceIcon, React.ComponentType<{ size?: number; className?: string }>> = {
  bell: Bell, book: BookOpen, chart: BarChart, commission: Commission, eyeOff: EyeOff, grid: Grid, heart: Heart,
  message: MessageCircle, package: Package, rss: Rss, search: Search, settings: Settings,
  shield: Shield, star: Star, store: Store, tag: Tag, user: User,
};

// What the server hands over. Absent while it loads or if it fails; the links
// still work and only the name and badges are missing.
export type WorkspaceSidebarIdentity = Readonly<{
  personName: string;
  shopName: string | null;
  avatarUrl: string | null;
  hasSeller: boolean;
  guildLabel: string | null;
  counts: Readonly<{
    listings?: number | null;
    ordersToShip?: number | null;
    ordersToShipCapped?: boolean;
    messages?: number | null;
    notifications?: number | null;
  }>;
}>;

function NavCount({ item, className }: { item: WorkspaceNavItem; className: string }) {
  if (!item.count) return null;
  const label = item.href === "/dashboard/sales" ? "pending" : "unread";
  return (
    <span className={className}>
      <span aria-hidden="true">{item.count > 99 ? "99+" : item.countCapped ? `${item.count}+` : item.count}</span>
      <span className="sr-only"> {item.countCapped ? "at least " : ""}{item.count} {label}</span>
    </span>
  );
}

function SideLink({ item, current }: { item: WorkspaceNavItem; current: boolean }) {
  const Icon = ICONS[item.icon];
  return (
    <Link
      href={item.href}
      aria-current={current ? "page" : undefined}
      className={`press flex min-h-[34px] items-center gap-2.5 rounded-xl px-3 py-1 text-[15px] transition-[background-color,color,box-shadow,scale] duration-150 ease-out ${
        current
          ? "bg-white font-medium text-neutral-900 shadow-[0_1px_0_rgba(44,31,26,0.08),0_6px_16px_-12px_rgba(0,0,0,0.4)]"
          : "text-neutral-600 hover:bg-[#EFEAE0] hover:text-neutral-900 active:bg-[#E3DCCB]"
      }`}
    >
      <Icon size={18} className="shrink-0" />
      <span className="min-w-0 truncate">{item.label}</span>
      <NavCount item={item} className="ml-auto inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-full bg-[#2C1F1A] px-1.5 text-xs tabular-nums text-[#FBF8F3]" />
    </Link>
  );
}

function PhoneLink({ item, current }: { item: WorkspaceNavItem; current: boolean }) {
  const Icon = ICONS[item.icon];
  return (
    <Link
      href={item.href}
      aria-current={current ? "page" : undefined}
      className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-sm transition-colors duration-150 ${
        current ? "bg-[#2C1F1A] font-medium text-[#FBF8F3]" : "bg-[#EFEAE0] text-neutral-800"
      }`}
    >
      <Icon size={15} className="shrink-0" />
      {item.label}
      <NavCount item={item} className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] tabular-nums ${
        current ? "bg-[#FBF8F3] text-[#2C1F1A]" : "bg-[#2C1F1A] text-[#FBF8F3]"
      }`} />
    </Link>
  );
}

// Set only in an effect, which never runs on the server, so one visitor's name
// can't reach another's page. It goes when the account does.
let lastIdentity: WorkspaceSidebarIdentity | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, () => {
    lastIdentity = null;
  });
}

export default function WorkspaceSidebar({
  kind,
  identity: identityProp = null,
}: {
  kind: WorkspaceKind;
  identity?: WorkspaceSidebarIdentity | null;
}) {
  const pathname = usePathname();
  // Workshop and My account are separate layouts, so moving between them mounts
  // this again and loads identity again. Show the last one until it arrives.
  React.useEffect(() => {
    if (identityProp) lastIdentity = identityProp;
  }, [identityProp]);
  const identity = identityProp ?? lastIdentity;
  const groups = kind === "workshop"
    ? workshopNavGroups({ counts: identity?.counts, guildLabel: identity?.guildLabel })
    : accountNavGroups({ counts: identity?.counts, hasSeller: identity ? identity.hasSeller : null });
  const current = currentWorkspaceHref(pathname, groups);
  const navLabel = kind === "workshop" ? "Workshop" : "My account";
  const displayName = kind === "workshop"
    ? identity?.shopName ?? identity?.personName ?? null
    : identity?.personName ?? null;

  // On phones the row scrolls sideways; keep the current page in view without
  // moving the page itself.
  const phoneRowRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const row = phoneRowRef.current;
    const active = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !active) return;
    let width = row.clientWidth;
    const center = () => {
      row.scrollLeft = Math.max(0, active.offsetLeft - (width - active.offsetWidth) / 2);
    };
    if (width) center();

    // Desktop hides this row. When it reappears or narrows, move it only
    // if the current link is clipped. Leave ordinary sideways scrolling alone.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const previous = width;
      width = row.clientWidth;
      if (!width || (previous && width >= previous)) return;
      const left = active.offsetLeft - row.scrollLeft;
      if (left < 0 || left + active.offsetWidth > width) center();
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [current]);

  return (
    <>
      {/* Phones and tablets */}
      <div className="-mx-4 sm:-mx-6 lg:hidden">
        {/* Space is reserved so the links stay still while the name loads. */}
        <div className="flex min-h-[60px] items-center gap-2.5 px-4 sm:px-6">
          {identity?.avatarUrl ? (
            <MediaImage
              src={identity.avatarUrl}
              alt=""
              width={36}
              height={36}
              className="size-9 shrink-0 rounded-full object-cover"
              fallbackClassName="size-9 shrink-0 rounded-full bg-[#EFEAE0]"
            />
          ) : displayName ? (
            <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#2C1F1A] text-sm font-medium text-[#FBF8F3]">
              {avatarInitial(displayName)}
            </span>
          ) : null}
          {displayName && <p className="min-w-0 truncate text-sm font-medium text-neutral-900">{displayName}</p>}
        </div>
      </div>
      <PhoneHeaderBar className="relative z-30 -mx-4 sm:-mx-6">
      <nav
        aria-label={navLabel}
        className="border-y border-[#2C1F1A]/10 bg-[#F7F5F0]/95 py-2 shadow-[0_8px_18px_-18px_rgba(44,31,26,0.65)] backdrop-blur-md lg:hidden"
      >
        <ScrollFadeRow
          scrollRef={phoneRowRef}
          directChildren
          className="relative flex gap-2 overflow-x-auto px-4 sm:px-6"
        >
          {groups.flatMap((group) => group.items).map((item) => (
            <PhoneLink key={item.href} item={item} current={current === item.href} />
          ))}
        </ScrollFadeRow>
      </nav>
      </PhoneHeaderBar>

      {/* Desktop: reserved space keeps the links still while the name loads. */}
      <aside
        aria-label={navLabel}
        className="sticky top-[var(--site-header-offset)] hidden max-h-[calc(100dvh-var(--site-header-offset))] overflow-y-auto overscroll-contain pb-6 pt-8 [scrollbar-width:none] lg:block [&::-webkit-scrollbar]:hidden"
      >
        <div className="flex min-h-[46px] items-center gap-3 px-1">
          {identity?.avatarUrl ? (
            <MediaImage
              src={identity.avatarUrl}
              alt=""
              width={46}
              height={46}
              className="size-[46px] shrink-0 rounded-full object-cover"
              fallbackClassName="size-[46px] shrink-0 rounded-full bg-[#EFEAE0]"
            />
          ) : (
            <span aria-hidden="true" className="flex size-[46px] shrink-0 items-center justify-center rounded-full bg-[#2C1F1A] font-medium text-[#FBF8F3]">
              {displayName ? avatarInitial(displayName) : ""}
            </span>
          )}
          <div className="min-w-0">
            <p className="truncate font-medium text-neutral-900">{displayName ?? navLabel}</p>
            <p className="text-[13px] text-neutral-500">{navLabel}</p>
          </div>
        </div>
        <div className="mt-2">
          {groups.map((group) => (
            <div key={group.label}>
              <p className="mx-3 mb-1.5 mt-4 text-xs font-semibold uppercase tracking-[0.06em] text-neutral-500">
                {group.label}
              </p>
              <div className="grid gap-1.5">
                {group.items.map((item) => (
                  <SideLink key={item.href} item={item} current={current === item.href} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </aside>
    </>
  );
}

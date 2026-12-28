import Link, { type LinkProps } from "next/link";
import MediaImage from "@/components/MediaImage";
import MessageTime from "@/components/MessageTime";
import { avatarInitials } from "@/lib/avatarInitials";

export default function ConversationListItem({
  id,
  title,
  avatarUrl,
  snippet,
  latestAt,
  unreadCount,
  current = false,
  archived = false,
  contextThumb = null,
  inboxReturnPath = "/messages",
  onNavigate,
}: {
  id: string;
  title: string;
  avatarUrl: string | null;
  snippet: string;
  latestAt: Date | string | null;
  unreadCount: number;
  current?: boolean;
  archived?: boolean;
  contextThumb?: string | null;
  inboxReturnPath?: string;
  onNavigate?: LinkProps["onNavigate"];
}) {
  // The active thread is already in view; keep unread emphasis on the rows
  // that still need the reader's attention.
  const unread = unreadCount > 0 && !current;
  const threadHref = inboxReturnPath === "/messages"
    ? `/messages/${id}`
    : `/messages/${id}?returnTo=${encodeURIComponent(inboxReturnPath)}`;

  const rowClass = `flex min-w-0 items-center gap-3 rounded-xl px-3 py-3 transition-[background-color,box-shadow] duration-150 ${
    current
      ? "bg-[#EFEAE0]"
      : "hover:bg-[#F1ECE3]"
  }`;
  const content = (
    <>
      <span className="relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#EFEAE0] text-xs font-semibold text-neutral-700">
        {avatarInitials(title, "?")}
        {avatarUrl && (
          <MediaImage
            src={avatarUrl}
            alt=""
            width={40}
            height={40}
            loading="lazy"
            className="absolute inset-0 size-10 object-cover"
            fallbackClassName="hidden"
          />
        )}
      </span>

      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className={`min-w-0 flex-1 truncate text-sm ${unread ? "font-semibold" : "font-medium"}`}>
            {title}
          </span>
          {latestAt && (
            <span className="shrink-0 whitespace-nowrap text-[11px] text-neutral-500">
              <MessageTime date={latestAt} />
            </span>
          )}
        </span>
        <span className="mt-0.5 flex min-w-0 items-center gap-2">
          <span className={`min-w-0 flex-1 truncate text-[13px] ${unread ? "font-medium text-neutral-800" : "text-neutral-600"}`}>
            {snippet}
          </span>
          {archived && (
            <span className="shrink-0 rounded-full bg-[#EFEAE0] px-2 py-0.5 text-[10px] font-medium text-neutral-600">
              Archived
            </span>
          )}
          {unread && (
            <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] tabular-nums text-white">
              {unreadCount > 99 ? "99+" : unreadCount}
              <span className="sr-only"> unread</span>
            </span>
          )}
        </span>
      </span>

      {contextThumb && (
        <span className="relative size-10 shrink-0 overflow-hidden rounded-lg bg-[#EFEAE0]">
          <MediaImage
            src={contextThumb}
            alt=""
            width={40}
            height={40}
            loading="lazy"
            className="size-10 object-cover"
            fallbackClassName="hidden"
          />
        </span>
      )}
    </>
  );

  return (
    <li className="border-b border-stone-200/60 py-1 last:border-b-0">
      {current ? (
        <div className={rowClass} aria-current="page">{content}</div>
      ) : (
        <Link href={threadHref} onNavigate={onNavigate} className={rowClass}>{content}</Link>
      )}
    </li>
  );
}

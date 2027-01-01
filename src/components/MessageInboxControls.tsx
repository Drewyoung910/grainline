"use client";

import Link from "next/link";
import type { ChangeEvent } from "react";
import SegmentedControl from "@/components/SegmentedControl";
import { Search, X } from "@/components/icons";

export type MessageInboxTab = "inbox" | "unread" | "sent" | "archived";

export function messageInboxHref(tab: MessageInboxTab, query: string, workspace?: string | null): string {
  const params = new URLSearchParams();
  if (workspace === "account" || workspace === "workshop") params.set("workspace", workspace);
  if (tab !== "inbox") params.set("tab", tab);
  if (query.trim()) params.set("q", query.trim());
  const suffix = params.toString();
  return suffix ? `/messages?${suffix}` : "/messages";
}

// Red means something needs you. Conversations waiting on the other person
// don't, so theirs is a plain number, which also keeps the tabs inside the
// narrow list beside a thread.
function CountBadge({ children, tone, more = false }: { children: number; tone: "alert" | "neutral"; more?: boolean }) {
  return (
    <span
      className={tone === "alert"
        ? "ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] tabular-nums text-white"
        : "ml-1 text-[11px] tabular-nums text-neutral-600"}
    >
      {children > 99 ? "99+" : more ? `${children}+` : children}
    </span>
  );
}

export default function MessageInboxControls({
  tab,
  query,
  unreadTotal,
  awaitingReplyTotal,
  awaitingReplyMore = false,
  compact = false,
  onTabChange,
  onQueryChange,
  workspace,
}: {
  tab: MessageInboxTab;
  query: string;
  unreadTotal: number;
  awaitingReplyTotal: number;
  awaitingReplyMore?: boolean;
  compact?: boolean;
  onTabChange?: (tab: MessageInboxTab) => void;
  onQueryChange?: (query: string) => void;
  workspace?: "account" | "workshop";
}) {
  const controlled = Boolean(onTabChange || onQueryChange);
  const clearHref = messageInboxHref(tab, "", workspace);
  const optionHref = (nextTab: MessageInboxTab) => controlled
    ? undefined
    : messageInboxHref(nextTab, query, workspace);

  return (
    // minmax(0, 1fr): the tabs can never stretch the search box past the pane.
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <SegmentedControl
        label="Conversations"
        value={tab}
        fullWidth
        size="sm"
        dense
        className="max-w-full"
        onChange={controlled ? (value) => onTabChange?.(value as MessageInboxTab) : undefined}
        options={[
          { value: "inbox", label: "Inbox", href: optionHref("inbox") },
          {
            value: "unread",
            href: optionHref("unread"),
            ariaLabel: unreadTotal > 0 ? `Unread, ${unreadTotal}` : "Unread",
            label: <span className="inline-flex items-center">Unread{unreadTotal > 0 && <CountBadge tone="alert">{unreadTotal}</CountBadge>}</span>,
          },
          {
            value: "sent",
            href: optionHref("sent"),
            ariaLabel: awaitingReplyTotal > 0 ? `Waiting on their reply, ${awaitingReplyTotal}${awaitingReplyMore ? " or more" : ""}` : "Waiting on their reply",
            label: (
              <span className="inline-flex items-center whitespace-nowrap" title="You wrote last; waiting on the other person's reply">
                Waiting
                {awaitingReplyTotal > 0 && <CountBadge tone="neutral" more={awaitingReplyMore}>{awaitingReplyTotal}</CountBadge>}
              </span>
            ),
          },
          { value: "archived", label: "Archived", href: optionHref("archived") },
        ]}
      />

      <form
        method="get"
        action="/messages"
        role="search"
        className="flex min-w-0 items-center gap-2"
        onSubmit={controlled ? (event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          onQueryChange?.(String(data.get("q") ?? ""));
        } : undefined}
      >
        {tab !== "inbox" && <input type="hidden" name="tab" value={tab} />}
        {workspace && <input type="hidden" name="workspace" value={workspace} />}
        <div className="group/search flex min-h-11 min-w-0 flex-1 items-center overflow-hidden rounded-full border border-[#2C1F1A]/16 bg-white shadow-[0_4px_14px_-12px_rgba(44,31,26,0.75)] field-shell">
          <button
            type="submit"
            aria-label="Search messages"
            onPointerUp={(event) => event.currentTarget.blur()}
            className="group flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-neutral-500 transition-colors hover:text-neutral-900 focus-visible:outline-none"
          >
            <span className="flex size-9 items-center justify-center rounded-full transition-colors group-hover:bg-neutral-100 group-active:bg-neutral-200/70 group-focus-visible:bg-neutral-100">
              <Search size={17} />
            </span>
          </button>
          <label htmlFor={`message-search-${compact ? "rail" : "inbox"}`} className="sr-only">Search messages</label>
          <input
            // The full inbox field is uncontrolled. Re-key it on the committed
            // search so Clear (or a new search) also clears a half-typed edit.
            key={controlled ? undefined : `q:${query}`}
            id={`message-search-${compact ? "rail" : "inbox"}`}
            name="q"
            {...(controlled
              ? { value: query, onChange: (event: ChangeEvent<HTMLInputElement>) => onQueryChange?.(event.target.value) }
              : { defaultValue: query })}
            enterKeyHint="search"
            autoComplete="off"
            maxLength={200}
            placeholder="Search messages"
            className="peer min-w-0 flex-1 bg-transparent py-2 pr-2 text-base outline-none focus-visible:shadow-none focus-visible:outline-none lg:text-sm"
          />
          {controlled || !query ? (
            <button
              type="button"
              onClick={(event) => {
                const field = event.currentTarget.form?.querySelector<HTMLInputElement>('input[name="q"]');
                if (controlled) onQueryChange?.("");
                else if (field) field.value = "";
                field?.focus();
              }}
              onPointerUp={(event) => event.currentTarget.blur()}
              aria-label="Clear message search"
              className="group flex min-h-11 min-w-11 items-center justify-center rounded-full text-neutral-400 peer-placeholder-shown:hidden transition-colors hover:text-neutral-700 focus-visible:outline-none"
            >
              <span className="flex size-9 items-center justify-center rounded-full transition-colors group-hover:bg-neutral-100 group-active:bg-neutral-200/70 group-focus-visible:bg-neutral-100">
                <X size={15} />
              </span>
            </button>
          ) : (
            <Link
              href={clearHref}
              aria-label="Clear message search"
              className="group flex min-h-11 min-w-11 items-center justify-center rounded-full text-neutral-400 transition-colors hover:text-neutral-700 focus-visible:outline-none"
            >
              <span className="flex size-9 items-center justify-center rounded-full transition-colors group-hover:bg-neutral-100 group-active:bg-neutral-200/70 group-focus-visible:bg-neutral-100">
                <X size={15} />
              </span>
            </Link>
          )}
        </div>
      </form>
    </div>
  );
}

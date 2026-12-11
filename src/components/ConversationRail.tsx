"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import MessageInboxControls, { messageInboxHref, type MessageInboxTab } from "@/components/MessageInboxControls";
import ConversationListItem from "@/components/ConversationListItem";
import { messageInboxReturnPath } from "@/lib/messageInboxNavigation";

type RailConversation = {
  id: string;
  title: string;
  avatarUrl: string | null;
  snippet: string;
  latestAt: string | null;
  unreadCount: number;
  latestFromMe: boolean;
};

function parseConversations(value: unknown): RailConversation[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    const item = row as Partial<RailConversation> | null;
    if (!item || typeof item.id !== "string" || typeof item.title !== "string") return [];
    return [{
      id: item.id,
      title: item.title,
      avatarUrl: typeof item.avatarUrl === "string" ? item.avatarUrl : null,
      snippet: typeof item.snippet === "string" ? item.snippet : "",
      latestAt: typeof item.latestAt === "string" ? item.latestAt : null,
      unreadCount: typeof item.unreadCount === "number" ? item.unreadCount : 0,
      latestFromMe: item.latestFromMe === true,
    }];
  });
}

const DESKTOP = "(min-width: 1024px)";
const REFRESH_AFTER_SEND_MS = 500;

// The list beside an open thread, desktop only. It loads separately so opening
// a conversation never blanks it, and it refreshes when the thread changes,
// after sending and when the tab regains focus.
export default function ConversationRail() {
  const pathname = usePathname();
  const searchQuery = useSearchParams().toString();
  const [conversations, setConversations] = React.useState<RailConversation[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [hasMore, setHasMore] = React.useState(false);
  const [tab, setTab] = React.useState<MessageInboxTab>("inbox");
  const [query, setQuery] = React.useState("");
  const [inboxReturnPath, setInboxReturnPath] = React.useState("/messages");
  const [contextReady, setContextReady] = React.useState(false);
  const [unreadTotal, setUnreadTotal] = React.useState(0);
  const [awaitingReplyTotal, setAwaitingReplyTotal] = React.useState(0);
  const [awaitingReplyMore, setAwaitingReplyMore] = React.useState(false);
  const controllerRef = React.useRef<AbortController | null>(null);

  React.useLayoutEffect(() => {
    const params = new URLSearchParams(searchQuery);
    const returnPath = messageInboxReturnPath(params.get("returnTo") ?? (pathname === "/messages" ? `${pathname}?${searchQuery}` : null));
    const returnUrl = new URL(returnPath, window.location.origin);
    const nextTab = returnUrl.searchParams.get("tab");
    setTab(nextTab === "unread" || nextTab === "sent" || nextTab === "archived" ? nextTab : "inbox");
    setQuery(returnUrl.searchParams.get("q") ?? "");
    setInboxReturnPath(returnPath);
    setContextReady(true);
  }, [pathname, searchQuery]);

  const load = React.useCallback(async () => {
    if (!contextReady || !window.matchMedia(DESKTOP).matches) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const params = new URLSearchParams();
      if (tab !== "inbox") params.set("tab", tab);
      if (query.trim()) params.set("q", query.trim());
      const returnUrl = new URL(inboxReturnPath, window.location.origin);
      const before = returnUrl.searchParams.get("before");
      const beforeId = returnUrl.searchParams.get("beforeId");
      if (before && beforeId) {
        params.set("before", before);
        params.set("beforeId", beforeId);
      }
      const suffix = params.toString();
      const res = await fetch(`/api/messages/inbox${suffix ? `?${suffix}` : ""}`, { cache: "no-store", signal: controller.signal });
      if (!res.ok) throw new Error(`Inbox failed (${res.status})`);
      const data: {
        conversations?: unknown;
        hasMore?: unknown;
        unreadTotal?: unknown;
        awaitingReplyTotal?: unknown;
        awaitingReplyMore?: unknown;
      } = await res.json();
      if (controller.signal.aborted) return;
      setConversations(parseConversations(data.conversations));
      setHasMore(data.hasMore === true);
      setUnreadTotal(typeof data.unreadTotal === "number" ? data.unreadTotal : 0);
      setAwaitingReplyTotal(typeof data.awaitingReplyTotal === "number" ? data.awaitingReplyTotal : 0);
      setAwaitingReplyMore(data.awaitingReplyMore === true);
      setFailed(false);
    } catch {
      // Keep whatever is already on screen; the thread itself still works.
      if (!controller.signal.aborted) setFailed(true);
    }
  }, [contextReady, inboxReturnPath, query, tab]);

  React.useEffect(() => {
    const delay = query ? 220 : 0;
    const timer = window.setTimeout(() => void load(), delay);
    return () => window.clearTimeout(timer);
  }, [load, pathname, query]);

  React.useEffect(() => {
    let timer: number | null = null;
    const afterSend = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(), REFRESH_AFTER_SEND_MS);
    };
    const onFocus = () => void load();
    const media = window.matchMedia(DESKTOP);
    const onMedia = () => { if (media.matches) void load(); };
    document.addEventListener("actionform:ok", afterSend);
    window.addEventListener("focus", onFocus);
    media.addEventListener("change", onMedia);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("actionform:ok", afterSend);
      window.removeEventListener("focus", onFocus);
      media.removeEventListener("change", onMedia);
      controllerRef.current?.abort();
    };
  }, [load]);

  const currentId = pathname.split("/")[2] ?? null;
  const replaceInboxReturnPath = (nextPath: string) => {
    setInboxReturnPath(nextPath);
    const url = new URL(window.location.href);
    if (nextPath === "/messages") url.searchParams.delete("returnTo");
    else url.searchParams.set("returnTo", nextPath);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  };
  const changeTab = (nextTab: MessageInboxTab) => {
    setTab(nextTab);
    replaceInboxReturnPath(messageInboxHref(nextTab, query, new URL(inboxReturnPath, window.location.origin).searchParams.get("workspace")));
  };
  const changeQuery = (nextQuery: string) => {
    setQuery(nextQuery);
    replaceInboxReturnPath(messageInboxHref(tab, nextQuery, new URL(inboxReturnPath, window.location.origin).searchParams.get("workspace")));
  };
  return (
    <aside
      aria-label="Conversations"
      className="hidden min-h-0 min-w-0 flex-col overflow-hidden border-r border-dashed border-stone-200/70 bg-transparent lg:flex"
    >
      <div className="shrink-0 border-b border-stone-200/70 px-4 pb-3 pt-4">
        <div className="mb-3 px-1">
          <h1 className="font-display text-2xl leading-tight text-neutral-900">Messages</h1>
        </div>
        <MessageInboxControls
          tab={tab}
          query={query}
          unreadTotal={unreadTotal}
          awaitingReplyTotal={awaitingReplyTotal}
          awaitingReplyMore={awaitingReplyMore}
          compact
          onTabChange={changeTab}
          onQueryChange={changeQuery}
        />
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain p-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {conversations === null && !failed && (
        <div aria-hidden="true" className="grid gap-1">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="flex items-center gap-3 rounded-xl px-3 py-3">
              <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse size-10 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-3.5 w-2/3 rounded-full" />
                <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-3 w-5/6 rounded-full" />
              </div>
            </div>
          ))}
        </div>
      )}
      {conversations !== null && failed && (
        // Earlier results stay visible, but say they may not match the
        // current search or tab.
        <p role="status" className="mx-1 mb-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Couldn&apos;t refresh this list.{" "}
          <button type="button" onClick={() => void load()} className="font-medium underline underline-offset-2">
            Try again
          </button>
        </p>
      )}
      {conversations === null && failed && (
        <p role="status" className="px-2.5 py-3 text-sm text-neutral-600">
          Couldn&apos;t load your conversations. <Link href="/messages" className="underline underline-offset-2">Open the inbox</Link>
        </p>
      )}
      {conversations !== null && conversations.length === 0 && (
        <div role="status" className="px-4 py-8 text-center text-sm text-neutral-600">
          {query.trim()
            ? "No conversations match that search."
            : tab === "archived"
              ? "No archived conversations."
              : hasMore
                ? "None among your newest conversations."
                : tab === "unread"
                  ? "You’re all caught up."
                  : tab === "sent"
                    ? "Nothing is waiting on the other person's reply."
                    : "No conversations yet."}
        </div>
      )}
      {conversations !== null && (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
          {conversations.map((conversation) => {
            const current = conversation.id === currentId;
            return (
              <ConversationListItem
                key={conversation.id}
                id={conversation.id}
                title={conversation.title}
                avatarUrl={conversation.avatarUrl}
                snippet={conversation.snippet}
                latestAt={conversation.latestAt}
                unreadCount={conversation.unreadCount}
                current={current}
                archived={tab === "archived"}
                inboxReturnPath={inboxReturnPath}
              />
            );
          })}
        </ul>
      )}
      {hasMore && (
        <div className="px-2.5 pb-2 pt-3 text-center">
          <Link href={inboxReturnPath} className="text-sm font-medium text-neutral-700 underline-offset-4 hover:underline">
            Older conversations
          </Link>
        </div>
      )}
      </div>
    </aside>
  );
}

"use client";

import * as React from "react";
import { useUser } from "@clerk/nextjs";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";
import Link from "next/link";
import { guardReplyNavigation } from "@/lib/messageDraftNavigation";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import MessageInboxControls, { messageInboxHref, type MessageInboxTab } from "@/components/MessageInboxControls";
import { useSharedUnreadMessageCount } from "@/components/UnreadBadge";
import ConversationListItem from "@/components/ConversationListItem";
import { messageInboxPagePath, messageInboxReturnPath, threadInboxPath } from "@/lib/messageInboxNavigation";
import { messageRouteId } from "@/lib/messageInputState";
import { parseConversationRailPage, type ConversationRailPage } from "@/lib/messageInboxPage";

const DESKTOP = "(min-width: 1024px)";
const REFRESH_AFTER_SEND_MS = 500;
const LIVE_REFRESH_INTERVAL_MS = 60_000;

// Order links encode the thread segment. Inbox rows carry the decoded ID.
function currentConversationId(pathname: string) {
  const segment = pathname.split("/")[2];
  if (!segment) return null;
  try {
    return messageRouteId(decodeURIComponent(segment));
  } catch {
    return null;
  }
}

// The list beside an open thread, desktop only. It loads separately so opening
// a conversation never blanks it, and it refreshes when the thread changes,
// after sending, when the tab regains focus or on a new message alert or count.
export default function ConversationRail() {
  const { user } = useUser();
  return user ? <ViewerRail key={user.id} viewerId={user.id} /> : <div aria-hidden="true" className="hidden lg:block" />;
}

function ViewerRail({ viewerId }: { viewerId: string }) {
  const pathname = usePathname();
  const searchQuery = useSearchParams().toString();
  const router = useRouter();
  // Reuse the header's update signal. Only the scoped inbox response can
  // supply a row, its snippet or its actual unread count.
  const unreadCount = useSharedUnreadMessageCount();
  const [page, setPage] = React.useState<(ConversationRailPage & { path: string }) | null>(null);
  const [failedPath, setFailedPath] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<MessageInboxTab>("inbox");
  const [query, setQuery] = React.useState("");
  const [inboxReturnPath, setInboxReturnPath] = React.useState("/messages");
  const [contextReady, setContextReady] = React.useState(false);
  const nextLiveRefresh = React.useRef(0);
  const changedDesktopInbox = React.useRef(false);
  const controllerRef = React.useRef<AbortController | null>(null);
  const resultsRef = React.useRef<HTMLDivElement>(null);
  const retryRef = React.useRef<HTMLButtonElement>(null);
  const focusAfterPaging = React.useRef(false);

  React.useLayoutEffect(() => {
    const params = new URLSearchParams(searchQuery);
    const returnPath = pathname === "/messages"
      ? messageInboxReturnPath(`/messages?${searchQuery}`)
      : threadInboxPath(params);
    const returnUrl = new URL(returnPath, window.location.origin);
    const nextTab = returnUrl.searchParams.get("tab");
    setTab(nextTab === "unread" || nextTab === "sent" || nextTab === "archived" ? nextTab : "inbox");
    const nextQuery = returnUrl.searchParams.get("q") ?? "";
    // Leave room for the next word while the URL stores a trimmed search.
    setQuery(draft => draft.trim().normalize("NFKC") === nextQuery ? draft : nextQuery);
    setInboxReturnPath(returnPath);
    setContextReady(true);
  }, [pathname, searchQuery]);

  // Paging replaces the scroll container. Typing and history changes also
  // replace it, but should leave focus where the reader put it.
  React.useLayoutEffect(() => {
    if (!focusAfterPaging.current) return;
    focusAfterPaging.current = false;
    resultsRef.current?.focus({ preventScroll: true });
  }, [inboxReturnPath]);

  const load = React.useCallback(async () => {
    if (!contextReady || !window.matchMedia(DESKTOP).matches) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const params = new URL(inboxReturnPath, window.location.origin).searchParams;
      params.delete("workspace");
      const suffix = params.toString();
      const res = await fetch(`/api/messages/inbox${suffix ? `?${suffix}` : ""}`, {
        cache: "no-store",
        signal: controller.signal,
        redirect: "error",
        headers: { [RENDERED_ACCOUNT_HEADER]: viewerId },
      });
      if (controller.signal.aborted) return;
      // Retain same-page data across transient failures only.
      if ([401, 403, 409].includes(res.status)) setPage(null);
      if (!res.ok) throw new Error(`Inbox failed (${res.status})`);
      const data: unknown = await res.json();
      if (controller.signal.aborted) return;
      setPage({ path: inboxReturnPath, ...parseConversationRailPage(data, inboxReturnPath) });
      if (retryRef.current && document.activeElement === retryRef.current) {
        resultsRef.current?.focus({ preventScroll: true });
      }
      setFailedPath(null);
    } catch {
      if (!controller.signal.aborted) setFailedPath(inboxReturnPath);
    }
  }, [contextReady, inboxReturnPath, viewerId]);

  React.useEffect(() => {
    const delay = query ? 220 : 0;
    const timer = window.setTimeout(() => void load(), delay);
    return () => window.clearTimeout(timer);
  }, [load, pathname, query, unreadCount]);

  React.useEffect(() => {
    let timer: number | null = null;
    const runRefresh = () => {
      timer = null;
      void load();
    };
    const scheduleRefresh = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(runRefresh, REFRESH_AFTER_SEND_MS);
    };
    // A busy thread can receive more replies than the inbox read budget.
    // Refresh once for the burst, then only if another arrival needs it.
    const onArrival = () => {
      if (timer !== null || document.hidden || !window.matchMedia(DESKTOP).matches) return;
      const delay = Math.max(REFRESH_AFTER_SEND_MS, nextLiveRefresh.current - performance.now());
      timer = window.setTimeout(() => {
        if (document.hidden) {
          timer = null;
          return;
        }
        nextLiveRefresh.current = performance.now() + LIVE_REFRESH_INTERVAL_MS;
        runRefresh();
      }, delay);
    };
    const refreshInbox = () => void load();
    const media = window.matchMedia(DESKTOP);
    const onMedia = () => {
      if (media.matches) void load();
      else if (changedDesktopInbox.current && window.location.pathname === "/messages") {
        // Refresh the server-rendered phone list on resize, not on every keystroke.
        changedDesktopInbox.current = false;
        router.refresh();
      }
    };
    document.addEventListener("actionform:ok", scheduleRefresh);
    document.addEventListener("grainline:message-alert", scheduleRefresh);
    document.addEventListener("grainline:thread-arrival", onArrival);
    document.addEventListener("grainline:archive-changed", refreshInbox);
    window.addEventListener("focus", refreshInbox);
    media.addEventListener("change", onMedia);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("actionform:ok", scheduleRefresh);
      document.removeEventListener("grainline:message-alert", scheduleRefresh);
      document.removeEventListener("grainline:thread-arrival", onArrival);
      document.removeEventListener("grainline:archive-changed", refreshInbox);
      window.removeEventListener("focus", refreshInbox);
      media.removeEventListener("change", onMedia);
      controllerRef.current?.abort();
    };
  }, [load, router]);

  // Keep rows during a same-page refresh only. Never show a previous
  // filter's rows or next cursor while the new request is pending.
  const conversations = page?.path === inboxReturnPath ? page.conversations : null;
  const olderPath = page?.path === inboxReturnPath ? page.olderPath : null;
  const failed = failedPath === inboxReturnPath;
  const newestPath = messageInboxPagePath(inboxReturnPath, null);
  const currentId = currentConversationId(pathname);
  const leaveThread = guardReplyNavigation(currentId ? `message-composer-${currentId}` : null);
  const replaceInboxReturnPath = (nextPath: string) => {
    nextPath = messageInboxReturnPath(nextPath);
    setInboxReturnPath(nextPath);
    if (pathname === "/messages") {
      changedDesktopInbox.current = true;
      window.history.replaceState(null, "", nextPath);
      return;
    }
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
          unreadTotal={page?.unreadTotal ?? 0}
          awaitingReplyTotal={page?.awaitingReplyTotal ?? 0}
          awaitingReplyMore={page?.awaitingReplyMore ?? false}
          compact
          onTabChange={changeTab}
          onQueryChange={changeQuery}
        />
      </div>
      <div
        key={inboxReturnPath}
        ref={resultsRef}
        role="region"
        aria-label="Conversation results"
        tabIndex={-1}
        aria-busy={conversations === null && !failed}
        className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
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
        <p role="status" className="mx-1 mb-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Couldn&apos;t refresh this list.{" "}
          <button ref={retryRef} type="button" onClick={() => void load()} className="font-medium underline underline-offset-2">
            Try again
          </button>
        </p>
      )}
      {conversations === null && failed && (
        <p role="status" className="px-2.5 py-3 text-sm text-neutral-600">
          Couldn&apos;t load your conversations.{" "}
          <button ref={retryRef} type="button" onClick={() => void load()} className="font-medium underline underline-offset-2">Try again</button>
          {currentId && <> or <Link href={inboxReturnPath} onNavigate={leaveThread} className="underline underline-offset-2">open the inbox</Link></>}
        </p>
      )}
      {conversations !== null && conversations.length === 0 && (
        <div role="status" className="px-4 py-8 text-center text-sm text-neutral-600">
          {olderPath || newestPath !== inboxReturnPath
            ? "No matching conversations on this page."
            : query.trim()
              ? "No conversations match that search."
              : tab === "archived"
                ? "No archived conversations."
                : tab === "unread"
                  ? "You’re all caught up."
                  : tab === "sent"
                    ? "Nothing is waiting on the other person's reply."
                    : "No conversations yet."}
        </div>
      )}
      {conversations !== null && (
        <ul className="grid grid-cols-[minmax(0,1fr)]">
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
                onNavigate={leaveThread}
                archived={tab === "archived"}
                inboxReturnPath={inboxReturnPath}
              />
            );
          })}
        </ul>
      )}
      {(olderPath || newestPath !== inboxReturnPath) && (
        <div className="flex flex-wrap justify-center gap-x-4 px-2.5 py-2 text-sm font-medium text-neutral-700">
          {newestPath !== inboxReturnPath && (
            <button type="button" className="min-h-11 underline-offset-4 hover:underline" onClick={event => {
              focusAfterPaging.current = document.activeElement === event.currentTarget;
              replaceInboxReturnPath(newestPath);
            }}>
              Newest
            </button>
          )}
          {olderPath && (
            <button type="button" className="min-h-11 underline-offset-4 hover:underline" onClick={event => {
              focusAfterPaging.current = document.activeElement === event.currentTarget;
              replaceInboxReturnPath(olderPath);
            }}>
              Older conversations
            </button>
          )}
        </div>
      )}
      </div>
    </aside>
  );
}

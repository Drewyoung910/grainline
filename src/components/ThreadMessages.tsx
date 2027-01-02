"use client";

import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";
import * as React from "react";
import { calendarDaysBetween } from "@/lib/inboxTime";
import { useMessageDay } from "@/components/MessageTime";
import Link from "next/link";
import { MessageCircle, Commission, CustomWork } from "@/components/icons";
import { avatarInitials } from "@/lib/avatarInitials";
import {
  DELETED_MESSAGE_BODY,
  hasCommissionContext,
  hasCustomRequestContext,
  parseCommissionInterestMessageBody,
  parseCustomOrderLinkMessageBody,
  parseCustomOrderRequestMessageBody,
  parseFileMessageBody,
  parseThreadPage,
  parseThreadMessagesEvent,
} from "@/lib/messageBodies";
import { messageStreamStatusMessage } from "@/lib/messageStreamState";
import { publicListingPath } from "@/lib/publicPaths";
import { DEFAULT_CURRENCY, formatCurrencyCents } from "@/lib/money";
import { formatCommissionBudgetRange } from "@/lib/commissionBudget";
import { isTrustedMediaUrl } from "@/lib/urlValidation";
import { parsePrivateMessageAttachment, type PrivateMessageAttachmentMetadata } from "@/lib/privateMessageAttachmentInput";
import {
  staffThreadMessagePresentation,
  type StaffThreadMessagePresentation,
  type StaffThreadReviewParticipant,
} from "@/lib/staffThreadMessagePresentation";

type Msg = {
  id: string;
  senderId: string;
  recipientId: string;
  body: string;
  kind?: string | null;
  isSystemMessage?: boolean | null;
  contextListing?: { id: string; title: string } | null;
  createdAt: string | Date;
  readAt?: string | Date | null;
  attachment?: PrivateMessageAttachmentMetadata;
};

type OtherUser = {
  imageUrl?: string | null;
  avatarImageUrl?: string | null;
  name?: string | null;
};

type ClientMessageCursor = { createdAtMs: number; id: string };

const SERVER_TIME_ZONE = "America/Chicago";

function validDate(value: string | Date): Date | null {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function customListingHref(conversationId: string, buyerId: string, message: Msg) {
  const params = new URLSearchParams({ conversationId, buyerId, requestId: message.id });
  const createdAt = validDate(message.createdAt);
  if (createdAt) params.set("requestAt", String(createdAt.getTime()));
  return `/dashboard/listings/custom?${params}`;
}

function formatMessageTime(value: string | Date, timeZone: string | undefined): string {
  const date = validDate(value);
  return date ? date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone }) : "";
}

function dayKey(value: string | Date, timeZone: string | undefined): string {
  const date = validDate(value);
  return date ? date.toLocaleDateString("en-CA", { timeZone }) : "";
}

function formatDayLabel(value: string | Date, timeZone: string | undefined): string {
  const date = validDate(value);
  if (!date) return "";
  const key = dayKey(date, timeZone);
  const now = new Date();
  if (key === dayKey(now, timeZone)) return "Today";
  // Whole calendar days, so a daylight-saving day can't shift "Yesterday".
  if (calendarDaysBetween(date, now, timeZone) === 1) return "Yesterday";
  const sameYear = date.toLocaleDateString("en-US", { year: "numeric", timeZone }) === now.toLocaleDateString("en-US", { year: "numeric", timeZone });
  return date.toLocaleDateString("en-US", sameYear
    ? { weekday: "short", month: "short", day: "numeric", timeZone }
    : { month: "short", day: "numeric", year: "numeric", timeZone });
}

function compareMessages(left: Msg, right: Msg) {
  const timeDelta = new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime();
  if (timeDelta !== 0) return timeDelta;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function mergeThreadMessages(current: Msg[], fresh: Msg[]) {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of fresh) byId.set(message.id, message);
  return [...byId.values()].sort(compareMessages);
}

function cursorForMessage(message: Msg | undefined): ClientMessageCursor | null {
  if (!message) return null;
  const createdAtMs = new Date(message.createdAt).getTime();
  return Number.isFinite(createdAtMs) ? { createdAtMs, id: message.id } : null;
}

function appendCursorParams(
  url: URL,
  cursor: ClientMessageCursor | null,
  timestampKey: "since" | "before",
) {
  if (!cursor) return;
  url.searchParams.set(timestampKey, String(cursor.createdAtMs));
  url.searchParams.set(`${timestampKey}Id`, cursor.id);
}

const hasImageExtension = (s: string) =>
  /^https:\/\/.+\.(png|jpe?g|gif|webp|avif)$/i.test(s.trim());
const hasPdfExtension = (s: string) => /^https:\/\/.+\.pdf$/i.test(s.trim());
const isTrustedImageUrl = (s: string) => isTrustedMediaUrl(s) && hasImageExtension(s);
const isTrustedPdfUrl = (s: string) => isTrustedMediaUrl(s) && hasPdfExtension(s);

// Keep private links on the authenticated route. A retry requests a fresh
// preview without retaining the temporary storage URL or looping on denial.
function ThreadImage({ url, name }: { url: string; name?: string | null }) {
  const [failed, setFailed] = React.useState(false);
  const label = name || "image attachment";
  if (failed) {
    return (
      <div className="max-w-full text-sm">
        <p role="status">Couldn’t load <bdi>{label}</bdi>.</p>
        <button type="button" className="min-h-11 font-medium underline underline-offset-4"
          onClick={() => setFailed(false)}>Retry image</button>
      </div>
    );
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
      className="block max-w-full" aria-label={`Open ${label} in a new tab`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt={label} loading="lazy" referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="block h-auto max-h-80 max-w-[min(100%,260px)] rounded-lg object-contain" />
    </a>
  );
}

function PdfChip({ url, name }: { url: string; name?: string | null }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm hover:bg-neutral-50"
    >
      {/* tiny PDF icon */}
      <svg
        xmlns="http://www.w3.org/2000/svg"
        className="h-4 w-4"
        viewBox="0 0 24 24"
        fill="#ef4444" /* red-500 */
        aria-hidden="true"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6z" />
        <path d="M14 2v6h6" fill="#fff" opacity="0.6" />
      </svg>
      <span className="min-w-0 max-w-[220px] truncate">{name ?? "Document.pdf"}</span>
      <span className="shrink-0 text-xs text-neutral-500">Open<span className="sr-only"> in a new tab</span></span>
    </a>
  );
}

function ThreadCard({ label, aside, children, Icon = CustomWork }: { label: string; aside?: React.ReactNode; children: React.ReactNode; Icon?: typeof CustomWork }) {
  return (
    <div className="min-w-0 space-y-2.5 overflow-hidden break-words rounded-xl border border-dashed border-amber-200 bg-amber-50/70 p-4 text-left">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.1em] text-neutral-500">
          <Icon size={14} className="text-[#2C1F1A]" />
          {label}
        </div>
        {aside}
      </div>
      {children}
    </div>
  );
}

function CardDetails({ rows }: { rows: ReadonlyArray<[string, React.ReactNode]> }) {
  if (rows.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[13px]">
      {rows.map(([term, value]) => (
        <React.Fragment key={term}>
          <dt className="text-neutral-500">{term}</dt>
          <dd className="text-neutral-800">{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

function ReviewAuthorLabel({
  presentation,
}: {
  presentation: StaffThreadMessagePresentation | null;
}) {
  if (!presentation) return null;
  return (
    <div
      className={`mb-1 break-words text-[11px] font-semibold text-neutral-700 ${
        presentation.alignRight ? "text-right" : "text-left"
      }`}
    >
      {presentation.authorLabel}
    </div>
  );
}

export default function ThreadMessages({
  convoId,
  viewerId,
  meId,
  initial,
  initialHasMoreBefore = false,
  otherUser,
  height,
  refreshEventFormId,
  liveUpdates = true,
  canCreateCustomListings = true,
  reviewParticipants,
}: {
  convoId: string;
  viewerId: string;
  meId: string;
  initial: Msg[];
  initialHasMoreBefore?: boolean;
  otherUser?: OtherUser | null;
  height?: number | string;
  refreshEventFormId?: string;
  liveUpdates?: boolean;
  canCreateCustomListings?: boolean;
  reviewParticipants?: readonly StaffThreadReviewParticipant[];
}) {
  const [msgs, setMsgs] = React.useState<Msg[]>(initial || []);
  const [streamError, setStreamError] = React.useState<string | null>(null);
  const [hasMoreBefore, setHasMoreBefore] = React.useState(initialHasMoreBefore);
  const [earlierFailed, setEarlierFailed] = React.useState(false);
  const [loadingEarlier, setLoadingEarlier] = React.useState(false);
  const boxRef = React.useRef<HTMLDivElement | null>(null);
  const lastCursorRef = React.useRef<ClientMessageCursor | null>(
    cursorForMessage(initial?.[initial.length - 1]),
  );
  const [arrivals, setArrivals] = React.useState(0);
  const lastArrivalRef = React.useRef<ClientMessageCursor | null>(null);
  const atBottomRef = React.useRef(true);
  const openedThreadRef = React.useRef(convoId);
  const listRef = React.useRef<HTMLUListElement>(null);
  const readRequestRef = React.useRef<{
    conversationId: string;
    requested: number;
    completed: number;
    refreshInbox: boolean;
    inFlight: boolean;
    controller: AbortController | null;
  }>({
    conversationId: convoId,
    requested: 0,
    completed: 0,
    refreshInbox: false,
    inFlight: false,
    controller: null,
  });
  // Only messages that arrive while the thread is open spring in. Everything
  // already there, including older history loaded later, just appears.
  const [openedAt] = React.useState(() =>
    (initial ?? []).reduce((latest, message) => Math.max(latest, new Date(message.createdAt).getTime()), 0),
  );

  const scrollToBottom = (smooth = true) => {
    const el = boxRef.current;
    if (!el) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (smooth && !reduceMotion) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  };

  const flushPendingReadRequests = React.useCallback(async () => {
    const state = readRequestRef.current;
    if (
      state.conversationId !== convoId ||
      state.inFlight ||
      state.completed >= state.requested ||
      document.hidden
    ) {
      return;
    }

    const controller = new AbortController();
    state.inFlight = true;
    state.controller = controller;

    try {
      while (
        readRequestRef.current === state &&
        state.completed < state.requested &&
        !document.hidden
      ) {
        const requested = state.requested;
        const response = await fetch(`/api/messages/${convoId}/read`, {
          method: "POST",
          redirect: "error",
          headers: { [RENDERED_ACCOUNT_HEADER]: viewerId },
          signal: controller.signal,
        });
        if (!response.ok || controller.signal.aborted || readRequestRef.current !== state) return;
        state.completed = Math.max(state.completed, requested);
      }
      // Let the existing read finish before the list asks for counts.
      if (state.refreshInbox && state.completed === state.requested) {
        state.refreshInbox = false;
        document.dispatchEvent(new Event("grainline:thread-arrival"));
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      // Keep the request pending. A later arrival or visibility change retries it.
    } finally {
      if (readRequestRef.current === state) {
        state.inFlight = false;
        if (state.controller === controller) state.controller = null;
      }
    }
  }, [convoId, viewerId]);

  const queueLiveInboundRead = React.useCallback((fresh: Msg[]) => {
    const state = readRequestRef.current;
    if (!liveUpdates || state.conversationId !== convoId) return;

    // A send refresh and the live stream can overlap. Announce only new
    // inbound rows, without moving focus or speaking the message body.
    let added = 0;
    for (const message of fresh.filter(m => m.recipientId === meId).sort(compareMessages)) {
      const cursor = cursorForMessage(message);
      const last = lastArrivalRef.current;
      if (!cursor || (last && (cursor.createdAtMs < last.createdAtMs ||
        (cursor.createdAtMs === last.createdAtMs && cursor.id <= last.id)))) continue;
      lastArrivalRef.current = cursor;
      added += 1;
    }
    if (added) setArrivals(count => count + added);
    if (!fresh.some((message) => message.recipientId === meId && !message.readAt)) {
      // A second tab may have read the new reply before this stream saw it.
      if (added) document.dispatchEvent(new Event("grainline:thread-arrival"));
      return;
    }
    if (added) state.refreshInbox = true;
    state.requested += 1;
    void flushPendingReadRequests();
  }, [convoId, flushPendingReadRequests, liveUpdates, meId]);

  React.useEffect(() => {
    const previous = readRequestRef.current;
    previous.controller?.abort();
    const state = {
      conversationId: convoId,
      requested: 0,
      completed: 0,
      refreshInbox: false,
      inFlight: false,
      controller: null as AbortController | null,
    };
    readRequestRef.current = state;

    return () => {
      if (readRequestRef.current === state) state.controller?.abort();
    };
  }, [convoId]);

  React.useEffect(() => {
    if (!liveUpdates) return;
    const onVisibilityChange = () => {
      if (!document.hidden) void flushPendingReadRequests();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [flushPendingReadRequests, liveUpdates]);

  React.useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    let lastBottom = Math.max(0, el.scrollHeight - el.clientHeight);
    const onScroll = () => {
      // A queued scroll can run after content growth but before the resize
      // callback. The previous bottom is still the end the reader scrolled to.
      const bottom = Math.max(0, el.scrollHeight - el.clientHeight);
      const atPreviousEnd = (lastBottom > 0 || atBottomRef.current) &&
        Math.abs(el.scrollTop - lastBottom) <= 1;
      atBottomRef.current = el.scrollTop >= bottom - 80 || (bottom > lastBottom && atPreviousEnd);
      if (!observer) lastBottom = bottom;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    const fallbackTimer = setTimeout(() => {
      if (atBottomRef.current) scrollToBottom(false);
    }, 500);
    // Images, link cards and late layout keep growing the thread after the
    // first paint. While the reader is at the bottom, follow that growth so
    // the newest message stays in view; once they scroll up, leave them be.
    const list = listRef.current;
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          lastBottom = Math.max(0, el.scrollHeight - el.clientHeight);
          if (atBottomRef.current) el.scrollTop = el.scrollHeight;
        });
    if (observer) {
      observer.observe(el);
      if (list) observer.observe(list);
    }
    return () => {
      el.removeEventListener("scroll", onScroll);
      clearTimeout(fallbackTimer);
      observer?.disconnect();
    };
  }, []);

  // Earlier history belongs to the conversation that asked for it; switching
  // threads cancels it so it can't land in the new one.
  const earlierAbortRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => earlierAbortRef.current?.abort(), []);
  const pendingAnchorRef = React.useRef<{ id: string; offset: number } | null>(null);
  React.useLayoutEffect(() => {
    const pending = pendingAnchorRef.current;
    const box = boxRef.current;
    if (!pending || !box) return;
    const anchor = box.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(pending.id)}"]`);
    if (!anchor) return;
    pendingAnchorRef.current = null;
    box.scrollTop += anchor.getBoundingClientRect().top - box.getBoundingClientRect().top - pending.offset;
  }, [msgs]);
  React.useEffect(() => {
    earlierAbortRef.current?.abort();
    earlierAbortRef.current = null;
    setLoadingEarlier(false);
    setMsgs(initial || []);
    lastCursorRef.current = cursorForMessage(initial?.[initial.length - 1]);
    lastArrivalRef.current = lastCursorRef.current;
    setArrivals(0);
    setHasMoreBefore(initialHasMoreBefore);
    // Server refreshes can replace the array without changing conversations.
    // Only a new conversation should override a reader's scroll position.
    if (openedThreadRef.current !== convoId) {
      openedThreadRef.current = convoId;
      atBottomRef.current = true;
    }
    pendingAnchorRef.current = null;
    let active = true;
    requestAnimationFrame(() => {
      if (active && atBottomRef.current) scrollToBottom(false);
    });
    return () => { active = false; };
  }, [convoId, initial, initialHasMoreBefore]);

  const loadEarlier = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (earlierAbortRef.current || loadingEarlier || !hasMoreBefore || msgs.length === 0) return;
    const cursor = cursorForMessage(msgs[0]);
    if (!cursor) return;

    const trigger = event.currentTarget;
    const controller = new AbortController();
    earlierAbortRef.current = controller;
    setLoadingEarlier(true);
    setEarlierFailed(false);
    try {
      const url = new URL(`/api/messages/${convoId}/list`, window.location.origin);
      appendCursorParams(url, cursor, "before");
      const response = await fetch(url.toString(), { cache: "no-store", signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setEarlierFailed(true);
        return;
      }
      const data = parseThreadPage(await response.json());
      if (controller.signal.aborted) return;
      if (!data) {
        setEarlierFailed(true);
        return;
      }
      const earlier: Msg[] = data.messages;
      // The last page removes the button. Keep a keyboard reader in the
      // history without moving the scroll anchor or interrupting a reply.
      if (!data.hasMoreBefore && document.activeElement === trigger) {
        boxRef.current?.focus({ preventScroll: true });
      }
      setHasMoreBefore(data.hasMoreBefore);
      if (earlier.length) {
        // Keep the message at the top of the view where it is. Measuring the
        // whole list's growth would also count a live message that arrived at
        // the bottom meanwhile, and push the reader down by its height. The
        // correction runs after the rows commit (layout effect below).
        const box = boxRef.current;
        const anchorId = msgs[0].id;
        const anchor = box?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchorId)}"]`) ?? null;
        if (anchor && box) {
          // Even a short first page can fit entirely in the viewport. An
          // explicit history request takes precedence over following resizes.
          atBottomRef.current = false;
          pendingAnchorRef.current = {
            id: anchorId,
            offset: anchor.getBoundingClientRect().top - box.getBoundingClientRect().top,
          };
        }
        setMsgs((current) => mergeThreadMessages(current, earlier));
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setEarlierFailed(true);
    } finally {
      if (earlierAbortRef.current === controller) {
        earlierAbortRef.current = null;
        setLoadingEarlier(false);
      }
    }
  };

  // Scroll to bottom after a message is sent. Also fire an immediate fetch
  // so the sent message appears within a few hundred ms instead of waiting
  // for the next 3s poll or SSE push.
  React.useEffect(() => {
    if (!liveUpdates) return;

    let active = true;
    let controller: AbortController | null = null;

    const onOk = async (event: Event) => {
      if (refreshEventFormId) {
        const formId = event instanceof CustomEvent ? event.detail?.formId : null;
        if (formId !== refreshEventFormId) return;
      }
      controller?.abort();
      const currentController = new AbortController();
      controller = currentController;
      try {
        const u = new URL(`/api/messages/${convoId}/list`, window.location.origin);
        appendCursorParams(u, lastCursorRef.current, "since");
        const res = await fetch(u.toString(), { cache: "no-store", signal: currentController.signal });
        if (!active || currentController.signal.aborted) return;
        if (!res.ok) return;
        const data = parseThreadPage(await res.json());
        if (!active || currentController.signal.aborted) return;
        if (!data) return;
        const fresh: Msg[] = data.messages;
        if (fresh.length) {
          queueLiveInboundRead(fresh);
          setMsgs((prev) => {
            const merged = mergeThreadMessages(prev, fresh);
            lastCursorRef.current = cursorForMessage(merged[merged.length - 1]);
            return merged;
          });
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        // Polling will catch up on the next tick.
      }
      setTimeout(() => {
        if (!active) return;
        const el = boxRef.current;
        if (!el) return;
        const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        el.scrollTo({ top: el.scrollHeight, behavior: reduceMotion ? "auto" : "smooth" });
      }, 200);
    };
    document.addEventListener("actionform:ok", onOk);
    return () => {
      active = false;
      controller?.abort();
      document.removeEventListener("actionform:ok", onOk);
    };
  }, [convoId, queueLiveInboundRead, refreshEventFormId, liveUpdates]);

  React.useEffect(() => {
    if (!liveUpdates) {
      setStreamError(null);
      return;
    }

    let closed = false;
    let eventSource: EventSource | null = null;
    let reconnectId: number | null = null;
    let consecutiveFailures = 0;
    setStreamError(null);

    const apply = (fresh: Msg[]) => {
      if (!fresh.length) return;
      queueLiveInboundRead(fresh);
      setMsgs((prev) => {
        const merged = mergeThreadMessages(prev, fresh);
        lastCursorRef.current = cursorForMessage(merged[merged.length - 1]);
        return merged;
      });
      if (atBottomRef.current) requestAnimationFrame(() => {
        if (!closed && atBottomRef.current) scrollToBottom(true);
      });
    };

    const scheduleReconnect = (requestedDelayMs?: number) => {
      if (closed || document.hidden || reconnectId !== null) return;
      const delayMs = requestedDelayMs
        ?? Math.min(1000 * (2 ** Math.min(consecutiveFailures, 5)), 30_000);
      reconnectId = window.setTimeout(() => {
        reconnectId = null;
        connect();
      }, delayMs);
    };

    function connect() {
      if (closed || document.hidden) return;
      try {
        const u = new URL(`/api/messages/${convoId}/stream`, window.location.origin);
        appendCursorParams(u, lastCursorRef.current, "since");
        const es = new EventSource(u.toString());
        eventSource = es;
        es.onopen = () => {
          if (closed || eventSource !== es) return;
          consecutiveFailures = 0;
          setStreamError(null);
        };
        es.onmessage = (ev) => {
          if (closed || eventSource !== es) return;
          const messages = parseThreadMessagesEvent(ev.data);
          if (messages) apply(messages);
        };
        // The server reports when it can't read new messages for a while,
        // and when it can again.
        es.addEventListener("degraded", () => {
          if (closed || eventSource !== es) return;
          setStreamError("New messages may be delayed. They'll appear when the connection recovers, or refresh the page.");
        });
        es.addEventListener("recovered", () => {
          if (closed || eventSource !== es) return;
          setStreamError(null);
        });
        es.addEventListener("reconnect", () => {
          if (closed || eventSource !== es) return;
          es.close();
          eventSource = null;
          scheduleReconnect(100);
        });
        es.onerror = () => {
          if (closed || eventSource !== es) return;
          es.close();
          eventSource = null;
          consecutiveFailures += 1;
          if (consecutiveFailures >= 5) {
            setStreamError(messageStreamStatusMessage(0));
          }
          scheduleReconnect();
        };
      } catch (error) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 5) {
          setStreamError(messageStreamStatusMessage(0));
        }
        console.warn("[thread-messages] event stream setup failed", error);
        scheduleReconnect();
      }
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        eventSource?.close();
        eventSource = null;
        if (reconnectId !== null) {
          window.clearTimeout(reconnectId);
          reconnectId = null;
        }
        return;
      }
      if (!eventSource) connect();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    connect();
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      eventSource?.close();
      if (reconnectId !== null) {
        window.clearTimeout(reconnectId);
      }
    };
  }, [convoId, liveUpdates, queueLiveInboundRead]);

  const boxHeight = typeof height === "number" ? `${height}px` : height;

  // Group consecutive messages from the same sender, but break a run after a
  // five-minute pause. Only the final bubble carries the avatar and timestamp,
  // which keeps a busy thread readable without hiding meaningful time gaps.
  const isLastInSenderRun = React.useMemo(() => {
    const result = new Set<string>();
    for (let i = 0; i < msgs.length; i++) {
      const next = msgs[i + 1];
      const gapMs = next
        ? new Date(next.createdAt).getTime() - new Date(msgs[i].createdAt).getTime()
        : Number.POSITIVE_INFINITY;
      const isLast = !next || next.senderId !== msgs[i].senderId || gapMs > 5 * 60 * 1000;
      if (isLast) result.add(msgs[i].id);
    }
    return result;
  }, [msgs]);

  // Only server rows count. Do not imply delivery, a read receipt or staff authorship.
  const lastOwnMessageId = reviewParticipants ? null : msgs.findLast(
    (message) => message.senderId === meId && !message.isSystemMessage,
  )?.id;

  const otherAvatar = otherUser?.avatarImageUrl ?? otherUser?.imageUrl ?? null;
  const hydrated = useMessageDay() !== "";
  const timeZone = hydrated ? undefined : SERVER_TIME_ZONE;

  return (
    <div
      ref={boxRef}
      role="region"
      tabIndex={0}
      aria-label="Conversation history"
      className="min-h-0 w-full min-w-0 max-w-full flex-1 touch-pan-y overflow-x-hidden overflow-y-auto overscroll-contain px-4 pb-4 pt-3 focus-visible:outline-offset-[-2px] sm:px-6"
      style={boxHeight ? { height: boxHeight } : undefined}
    >
      {liveUpdates && (
        <span role="status" aria-atomic="true" className="sr-only">
          {arrivals > 0 ? `${arrivals} new message${arrivals === 1 ? "" : "s"} in this conversation.` : null}
        </span>
      )}
      {streamError && (
        <div role="status" className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {streamError}
        </div>
      )}
      {hasMoreBefore && (
        <div className="mb-3 flex justify-center">
          <button
            type="button"
            onClick={loadEarlier}
            aria-disabled={loadingEarlier || undefined}
            aria-busy={loadingEarlier || undefined}
            className="btn btn-sm btn-secondary"
          >
            {loadingEarlier ? "Loading earlier messages…" : earlierFailed ? "Couldn't load. Try again" : "Load earlier messages"}
          </button>
        </div>
      )}
      {msgs.length === 0 && (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <div className="float-gently flex h-16 w-16 items-center justify-center rounded-full bg-[#EFEAE0] text-[#2C1F1A] mb-4">
            <MessageCircle size={28} />
          </div>
          <h3 className="text-base font-medium text-neutral-800 mb-1">
            {otherUser?.name ? `Say hi to ${otherUser.name}` : "Start the conversation"}
          </h3>
          <p className="text-sm text-neutral-500 max-w-xs">
            Send the first message below. Replies appear here in real time.
          </p>
        </div>
      )}
      <ul ref={listRef} className="min-w-0 space-y-1.5 pb-2">
        {msgs.map((m, index) => {
          const previous = index > 0 ? msgs[index - 1] : null;
          const dayDivider = !previous || dayKey(previous.createdAt, timeZone) !== dayKey(m.createdAt, timeZone)
            ? (
              <li key={`day-${m.id}`} role="presentation" className="flex justify-center pb-2 pt-3">
                <span className="px-3 py-1 text-[11px] font-medium text-neutral-600">
                  {formatDayLabel(m.createdAt, timeZone)}
                </span>
              </li>
            )
            : null;
          const mine = m.senderId === meId;
          const reviewPresentation = staffThreadMessagePresentation(
            m.senderId,
            reviewParticipants,
          );
          const alignRight = mine || reviewPresentation?.alignRight === true;
          // Participant bubbles distinguish speakers by position and color.
          // Describe that distinction without replacing the message content.
          const speaker = reviewPresentation ? null : (
            <span className="sr-only">
              {m.isSystemMessage ? "System message. " : mine ? "Your message. " : "Incoming message. "}
            </span>
          );
          const body = (m.body ?? "").toString().trim();
          const deleted = body === DELETED_MESSAGE_BODY;
          const kind = deleted ? null : m.kind;
          // Only present a structured action when its stored envelope contains
          // the context that the destination can actually use.
          const card = kind === "commission_interest_card"
            ? parseCommissionInterestMessageBody(body)
            : null;
          const req = kind === "custom_order_request"
            ? parseCustomOrderRequestMessageBody(body)
            : null;
          const link = kind === "custom_order_link"
            ? parseCustomOrderLinkMessageBody(body)
            : null;

          // ── Commission interest card ────────────────────────────────────
          if (card && hasCommissionContext(card)) {
            // The maker sends this card, so the maker is the one who can turn
            // the agreed commission into the buyer's private listing.
            const canCreateCustomListing = canCreateCustomListings && mine;
            return (
              <React.Fragment key={m.id}>
              {dayDivider}
              <li
                data-message-id={m.id}
aria-label={reviewPresentation ? `Message from ${reviewPresentation.authorLabel}` : undefined}
                className={`min-w-0 max-w-[min(90%,30rem)] pb-2 ${alignRight ? "ml-auto" : ""}`}
              >
                {speaker}
                <ReviewAuthorLabel presentation={reviewPresentation} />
                <ThreadCard
                  label="Commission interest"
                  Icon={Commission}
                  aside={!reviewPresentation && m.recipientId === meId && m.readAt === null ? (
                    <span className="rounded-full bg-[#2C1F1A] px-2 py-0.5 text-[11px] font-medium text-[#FBF8F3]">New</span>
                  ) : null}
                >
                  <p className="text-sm text-neutral-700">
                    {mine ? (
                      "You expressed interest in this commission request."
                    ) : (
                      <>
                        <strong className="font-semibold text-neutral-900">{card.sellerName ?? "A maker"}</strong>{" "}
                        {reviewPresentation ? "is interested in this commission request." : "is interested in your commission request."}
                      </>
                    )}
                  </p>
                  {card.commissionTitle && (
                    <p className="text-[15px] font-medium text-neutral-900">{card.commissionTitle}</p>
                  )}
                  <CardDetails rows={[
                    ...(formatCommissionBudgetRange(card.budgetMinCents, card.budgetMaxCents)
                      ? [["Budget", formatCommissionBudgetRange(card.budgetMinCents, card.budgetMaxCents)] as [string, React.ReactNode]]
                      : []),
                    ...(card.timeline ? [["Timeline", card.timeline] as [string, React.ReactNode]] : []),
                  ]} />
                  {(card.commissionId || canCreateCustomListing) && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {card.commissionId && (
                        <Link href={`/commission/${card.commissionId}`} className="btn btn-sm btn-secondary">
                          View request
                        </Link>
                      )}
                      {canCreateCustomListing && (
                        <Link
                          href={customListingHref(convoId, m.recipientId, m)}
                          className="btn btn-sm btn-primary"
                        >
                          Create custom listing
                        </Link>
                      )}
                    </div>
                  )}
                </ThreadCard>
                <div className={`mt-1 px-1 text-[11px] text-neutral-600 ${alignRight ? "text-right" : ""}`}>
                  {formatMessageTime(m.createdAt, timeZone)}
                </div>
              </li>
              </React.Fragment>
            );
          }

          // ── Custom order request card ───────────────────────────────────
          if (req && hasCustomRequestContext(req)) {
            const canCreateCustomListing = canCreateCustomListings && !mine;
            return (
              <React.Fragment key={m.id}>
              {dayDivider}
              <li
                data-message-id={m.id}
aria-label={reviewPresentation ? `Message from ${reviewPresentation.authorLabel}` : undefined}
                className={`min-w-0 max-w-[min(90%,30rem)] pb-2 ${alignRight ? "ml-auto" : ""}`}
              >
                {speaker}
                <ReviewAuthorLabel presentation={reviewPresentation} />
                <ThreadCard label="Custom order request">
                  {req.description && (
                    <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-neutral-900">{req.description}</p>
                  )}
                  <CardDetails rows={[
                    ...(req.dimensions ? [["Size", req.dimensions] as [string, React.ReactNode]] : []),
                    ...(req.budget != null ? [["Budget", formatCurrencyCents(Math.round(Number(req.budget) * 100), DEFAULT_CURRENCY)] as [string, React.ReactNode]] : []),
                    ...(req.timelineLabel ? [["Timeline", req.timelineLabel] as [string, React.ReactNode]] : []),
                    ...(req.listingTitle ? [["Inspired by", req.listingTitle] as [string, React.ReactNode]] : []),
                  ]} />
                  {canCreateCustomListing && (
                    <div className="pt-1">
                      <Link
                        href={customListingHref(convoId, m.senderId, m)}
                        className="btn btn-sm btn-primary"
                      >
                        Create custom listing
                      </Link>
                    </div>
                  )}
                </ThreadCard>
                <div className={`mt-1 px-1 text-[11px] text-neutral-600 ${alignRight ? "text-right" : ""}`}>
                  {formatMessageTime(m.createdAt, timeZone)}
                  {m.id === lastOwnMessageId && <> · Sent</>}
                </div>
              </li>
              </React.Fragment>
            );
          }

          // ── Custom order link card ──────────────────────────────────────
          if (link?.listingId) {
            return (
              <React.Fragment key={m.id}>
              {dayDivider}
              <li
                data-message-id={m.id}
aria-label={reviewPresentation ? `Message from ${reviewPresentation.authorLabel}` : undefined}
                className={`min-w-0 max-w-[min(90%,30rem)] pb-2 ${alignRight ? "ml-auto" : ""}`}
              >
                {speaker}
                <ReviewAuthorLabel presentation={reviewPresentation} />
                <ThreadCard label="Custom piece ready">
                  {link.title && (
                    <p className="text-[15px] font-medium text-neutral-900">{link.title}</p>
                  )}
                  {link.priceCents != null && (
                    <p className="text-sm text-neutral-700">
                      {formatCurrencyCents(link.priceCents, link.currency ?? DEFAULT_CURRENCY)}
                    </p>
                  )}
                  <div className="pt-1">
                    <Link href={publicListingPath(link.listingId, link.title)} className="btn btn-sm btn-primary">
                      View custom piece
                    </Link>
                  </div>
                </ThreadCard>
                <div className={`mt-1 px-1 text-[11px] text-neutral-600 ${alignRight ? "text-right" : ""}`}>
                  {formatMessageTime(m.createdAt, timeZone)}
                </div>
              </li>
              </React.Fragment>
            );
          }

          // ── Standard message rendering ──────────────────────────────────
          const privateImage = kind === "file" && body === "Sent an attachment"
            ? parsePrivateMessageAttachment(m.attachment, m.id)
            : undefined;
          const privateImageUrl = privateImage ? `/api/messages/${encodeURIComponent(convoId)}/attachments/${encodeURIComponent(privateImage.id)}` : null;
          const file = parseFileMessageBody(body);
          const fileUrlTrusted = file ? isTrustedMediaUrl(file.url) : false;

          const isImage = file
            ? fileUrlTrusted && ((file.type?.startsWith("image/") ?? false) || hasImageExtension(file.url))
            : isTrustedImageUrl(body);

          const isPdf = file
            ? fileUrlTrusted && (file.type === "application/pdf" || hasPdfExtension(file.url))
            : isTrustedPdfUrl(body);

          // Attachment bubbles are always light for readability
          const isAttachment = kind === "file" || privateImage || file || isImage || isPdf;
          const bubbleClass = isAttachment
            ? "bg-white text-neutral-900 ring-1 ring-stone-200/80"
            : mine
            ? "bg-[#2C1F1A] text-[#FBF8F3]"
            : "bg-[#F1ECE3] text-neutral-900";

          let bubble: React.ReactNode;

          if (card || req || link) {
            bubble = (
              <span>
                {link ? "Custom listing link unavailable" : "Request details unavailable"}
              </span>
            );
          } else if (privateImage && privateImageUrl) {
            bubble = <ThreadImage key={privateImageUrl} url={privateImageUrl} name={privateImage.originalName} />;
          } else if (file) {
            if (isImage) {
              bubble = <ThreadImage key={file.url} url={file.url} name={file.name} />;
            } else if (isPdf) {
              bubble = <PdfChip url={file.url} name={file.name ?? undefined} />;
            } else if (fileUrlTrusted) {
              bubble = (
                <a
                  href={file.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm hover:bg-neutral-50"
                  aria-label={`Open ${file.name ?? "file attachment"} in a new tab`}
                >
                  <span className="min-w-0 max-w-[220px] truncate">{file.name ?? "File attachment"}</span>
                  <span className="shrink-0 text-xs text-neutral-500">
                    Open<span className="sr-only"> in a new tab</span>
                  </span>
                </a>
              );
            } else {
              bubble = <div className="whitespace-pre-wrap break-words">{file.name ?? "Attachment unavailable"}</div>;
            }
          } else if (isImage) {
            bubble = <ThreadImage key={body} url={body} />;
          } else if (isPdf) {
            bubble = <PdfChip url={body} name={"Document.pdf"} />;
          } else if (kind === "file") {
            // Missing private metadata and retired file envelopes are not
            // ordinary message text. Never offer an unverified URL fallback.
            bubble = <span className="text-sm text-neutral-600">Attachment unavailable</span>;
          } else {
            bubble = <div className="whitespace-pre-wrap break-words">{body}</div>;
          }

          const showAvatar = !mine && isLastInSenderRun.has(m.id);
          const avatarPlaceholder = !mine && !isLastInSenderRun.has(m.id);
          const senderAvatar = reviewPresentation?.imageUrl ?? otherAvatar;
          const isLastInRun = isLastInSenderRun.has(m.id);

          return (
            <React.Fragment key={m.id}>
            {dayDivider}
            <li
              data-message-id={m.id}
aria-label={reviewPresentation ? `Message from ${reviewPresentation.authorLabel}` : undefined}
              className={`flex items-end gap-2 ${isLastInRun ? "pb-2" : ""} ${alignRight ? "justify-end" : "justify-start"} ${
                new Date(m.createdAt).getTime() > openedAt
                  ? alignRight ? "message-new origin-bottom-right" : "message-new origin-bottom-left"
                  : ""
              }`}
            >
              {/* Avatar slot for other person's messages */}
              {!mine && (
                <div className="shrink-0 w-8">
                  {showAvatar ? (
                    <div className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-full bg-[#EFEAE0] text-[10px] font-semibold text-neutral-700">
                      {senderAvatar ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={senderAvatar} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <span aria-hidden="true">{avatarInitials(reviewPresentation?.authorLabel ?? otherUser?.name ?? "", "?")}</span>
                      )}
                    </div>
                  ) : (
                    /* invisible spacer keeps bubbles aligned */
                    <div className="h-8 w-8" aria-hidden />
                  )}
                  {/* suppress lint warning on avatarPlaceholder — used implicitly above */}
                  {avatarPlaceholder && null}
                </div>
              )}

              <div className={`min-w-0 max-w-[75%] sm:max-w-[65%] ${alignRight ? "text-right" : ""}`}>
                {speaker}
                <ReviewAuthorLabel presentation={reviewPresentation} />
                {!deleted && m.contextListing ? (
                  <Link
                    href={publicListingPath(m.contextListing.id, m.contextListing.title)}
                    className="mb-1 block truncate text-left text-[11px] font-medium text-neutral-500 hover:text-neutral-900 hover:underline"
                  >
                    Regarding {m.contextListing.title}
                  </Link>
                ) : null}
                <div className={`inline-block max-w-full [overflow-wrap:anywhere] rounded-[1.15rem] px-3.5 py-2 text-left text-[15px] leading-relaxed ${
                  isLastInRun ? alignRight ? "rounded-br-md" : "rounded-bl-md" : ""
                } ${bubbleClass}`}>
                  {bubble}
                </div>
                {(isLastInRun || m.id === lastOwnMessageId) && (
                  <div className="mt-1 px-1 text-[11px] text-neutral-600">
                    {formatMessageTime(m.createdAt, timeZone)}
                    {m.id === lastOwnMessageId && <> · Sent</>}
                  </div>
                )}
              </div>
            </li>
            </React.Fragment>
          );
        })}
      </ul>
    </div>
  );
}

import { messageInboxPagePath } from "./messageInboxNavigation.ts";
import { messageRouteId } from "./messageInputState.ts";

const MESSAGE_INBOX_PAGE_LIMIT = 50;

export type RailConversation = {
  id: string;
  title: string;
  avatarUrl: string | null;
  snippet: string;
  latestAt: string | null;
  unreadCount: number;
};

export type ConversationRailPage = {
  conversations: RailConversation[];
  olderPath: string | null;
  unreadTotal: number;
  awaitingReplyTotal: number;
  awaitingReplyMore: boolean;
};

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseConversations(value: unknown): RailConversation[] {
  if (!Array.isArray(value) || value.length > MESSAGE_INBOX_PAGE_LIMIT) {
    throw new Error("Invalid inbox list");
  }

  const ids = new Set<string>();
  return value.map((row) => {
    const item = row && typeof row === "object" ? row as Record<string, unknown> : null;
    const id = messageRouteId(item?.id);
    if (!item || !id || ids.has(id) || !isCount(item.unreadCount)) {
      throw new Error("Invalid inbox row");
    }
    ids.add(id);

    return {
      id,
      title: typeof item.title === "string" && item.title.trim() ? item.title : "User",
      avatarUrl: typeof item.avatarUrl === "string" ? item.avatarUrl : null,
      snippet: typeof item.snippet === "string" ? item.snippet : "",
      latestAt: typeof item.latestAt === "string" && Number.isFinite(Date.parse(item.latestAt))
        ? item.latestAt
        : null,
      unreadCount: item.unreadCount,
    };
  });
}

export function parseConversationRailPage(value: unknown, inboxReturnPath: string): ConversationRailPage {
  if (!value || typeof value !== "object") throw new Error("Invalid inbox page");
  const page = value as Record<string, unknown>;
  if (page.error != null || typeof page.hasMore !== "boolean"
    || !isCount(page.unreadTotal) || !isCount(page.awaitingReplyTotal)
    || typeof page.awaitingReplyMore !== "boolean") {
    throw new Error("Invalid inbox page");
  }

  const olderPath = page.hasMore ? messageInboxPagePath(inboxReturnPath, page.nextCursor) : null;
  if ((page.hasMore && (!olderPath || olderPath === inboxReturnPath))
    || (!page.hasMore && page.nextCursor !== null)) {
    throw new Error("Invalid inbox page");
  }

  return {
    conversations: parseConversations(page.conversations),
    olderPath,
    unreadTotal: page.unreadTotal,
    awaitingReplyTotal: page.awaitingReplyTotal,
    awaitingReplyMore: page.awaitingReplyMore,
  };
}

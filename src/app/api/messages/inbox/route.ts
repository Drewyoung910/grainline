// src/app/api/messages/inbox/route.ts
// The newest conversations for the desktop list beside an open thread.
import { renderedAccountIsCurrent } from "@/lib/renderedAccountPrecondition";
import { auth } from "@clerk/nextjs/server";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { countActorUnreadMessages, listActorConversationInbox } from "@/lib/conversationMessageAuthority";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { parseMessageCursor } from "@/lib/messageCursor";
import { messageInboxNextCursor } from "@/lib/messageInboxNavigation";
import { messageSearchQuery } from "@/lib/messageInputState";
import { formatSnippet } from "@/lib/messageSnippet";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { messageInboxRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { truncateText } from "@/lib/sanitize";
import { sellerConversationParticipantCards } from "@/lib/sellerProfileParticipantAccess";

const RAIL_CONVERSATIONS = 50;
const SNIPPET_LENGTH = 120;

export async function GET(request: Request) {
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Sign in required" }, { status: 401 });
  if (!renderedAccountIsCurrent(request, userId)) {
    return privateJson({ error: "Your account changed. Refresh to load your inbox." }, { status: 409 });
  }

  const { success, reset } = await safeRateLimit(messageInboxRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many message reads."));

  let me: Awaited<ReturnType<typeof ensureUserByClerkId>>;
  try {
    me = await ensureUserByClerkId(userId);
  } catch (err) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;
    throw err;
  }

  const url = new URL(request.url);
  const rawTab = url.searchParams.get("tab") ?? "inbox";
  const tab = rawTab === "unread" || rawTab === "sent" || rawTab === "archived"
    ? rawTab
    : "inbox";
  const query = messageSearchQuery(url.searchParams.get("q"));
  const cursor = parseMessageCursor(
    url.searchParams.get("before"),
    url.searchParams.get("beforeId"),
    { requireId: true },
  );
  const archived = tab === "archived";
  const [conversations, unreadTotal] = await Promise.all([
    listActorConversationInbox(me.id, {
      archived,
      query,
      cursor,
      limit: RAIL_CONVERSATIONS + 1,
    }),
    countActorUnreadMessages(me.id),
  ]);
  // Drop the look-ahead row before filtering, as the full inbox does: the next
  // page starts after conversation 50, so filtering the 51st in here would
  // show it on both pages and make the two views disagree.
  const pageConversations = conversations.slice(0, RAIL_CONVERSATIONS);
  const visibleConversations = tab === "unread"
    ? pageConversations.filter((conversation) => conversation.unreadCount > 0)
    : tab === "sent"
      ? pageConversations.filter((conversation) => conversation.latestMessage?.senderId === me.id)
      : pageConversations;

  const summaryConversations = archived || query || cursor
    ? await listActorConversationInbox(me.id, {
        archived: false,
        query: "",
        cursor: null,
        limit: RAIL_CONVERSATIONS + 1,
      })
    : conversations;
  const otherUserIds = Array.from(new Set(
    visibleConversations.map((conversation) =>
      conversation.userAId === me.id ? conversation.userB.id : conversation.userA.id),
  ));
  const sellers = await sellerConversationParticipantCards(me.id, otherUserIds);
  const sellerByUserId = new Map(sellers.map((seller) => [seller.userId, seller]));

  return privateJson({
    hasMore: conversations.length > RAIL_CONVERSATIONS,
    nextCursor: conversations.length > RAIL_CONVERSATIONS
      ? messageInboxNextCursor(pageConversations.at(-1))
      : null,
    unreadTotal,
    awaitingReplyTotal: summaryConversations.filter(
      (conversation) => conversation.latestMessage?.senderId === me.id,
    ).length,
    awaitingReplyMore: summaryConversations.length > RAIL_CONVERSATIONS,
    conversations: visibleConversations.map((conversation) => {
      const other = conversation.userAId === me.id ? conversation.userB : conversation.userA;
      const seller = sellerByUserId.get(other.id) ?? null;
      const latest = conversation.latestMessage;
      return {
        id: conversation.id,
        title: seller?.displayName || other.name || "User",
        avatarUrl: seller?.avatarImageUrl || other.imageUrl || null,
        snippet: truncateText(formatSnippet(latest?.body, latest?.kind), SNIPPET_LENGTH),
        latestAt: latest?.createdAt ?? null,
        unreadCount: conversation.unreadCount,
        latestFromMe: latest?.senderId === me.id,
      };
    }),
  });
}

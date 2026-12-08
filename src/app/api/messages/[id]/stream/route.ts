import { auth } from "@clerk/nextjs/server";
import {
  getActorConversation,
  listActorMessages,
} from "@/lib/conversationMessageAuthority";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import { messageStreamRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { MESSAGE_POLL_LIMIT } from "@/lib/messagePolling";
import { parseMessageCursor } from "@/lib/messageCursor";
import * as Sentry from "@sentry/nextjs";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: 401 });

  const { success, reset } = await safeRateLimit(messageStreamRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many message update requests."));

  let me: Awaited<ReturnType<typeof ensureUserByClerkId>>;
  try {
    me = await ensureUserByClerkId(userId);
  } catch (err) {
    if (isAccountAccessError(err)) {
      return privateJson({ error: err.message, code: err.code }, { status: err.status });
    }
    throw err;
  }

  const conversation = await getActorConversation(me.id, id);
  const isParticipant = conversation
    && (conversation.userAId === me.id || conversation.userBId === me.id);
  if (!isParticipant) return privateJson({ error: "Forbidden" }, { status: 403 });

  const url = new URL(req.url);
  const sinceRaw = url.searchParams.get("since");
  const sinceIdRaw = url.searchParams.get("sinceId");
  // The list authority needs the id tie-breaker. Without one, every poll would fail
  // and the stream would stay open delivering nothing.
  let cursor = parseMessageCursor(sinceRaw, sinceIdRaw, { requireId: true });
  if ((sinceRaw !== null || sinceIdRaw !== null) && !cursor) {
    return privateJson({ error: "Invalid message cursor" }, { status: 400 });
  }

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();

      let closed = false;
      let pollDelayMs = 3000;
      let timeout: ReturnType<typeof setTimeout> | null = null;
      let lifetimeTimeout: ReturnType<typeof setTimeout> | null = null;
      let reportedPollError = false;
      // Consecutive failed reads. After a few, tell the page so it can say
      // live updates are paused instead of looking connected.
      let failedPolls = 0;
      const clearTimers = () => {
        if (timeout) clearTimeout(timeout);
        if (lifetimeTimeout) clearTimeout(lifetimeTimeout);
      };
      const safeEnqueue = (chunk: string) => {
        if (closed) return false;
        try {
          controller.enqueue(encoder.encode(chunk));
          return true;
        } catch {
          closed = true;
          clearTimers();
          return false;
        }
      };
      const send = (data: unknown) => safeEnqueue(`data: ${JSON.stringify(data)}\n\n`);
      const ping = () => safeEnqueue(`: ping\n\n`);
      const closeStream = () => {
        if (closed) return;
        closed = true;
        clearTimers();
        try {
          controller.close();
        } catch {
          // The client may already have closed the stream; cleanup is enough.
        }
      };

      const poll = async () => {
        if (closed) return;
        try {
          const messages = await listActorMessages(me.id, id, {
            direction: "after",
            cursor,
            limit: MESSAGE_POLL_LIMIT,
          });
          if (failedPolls >= 3 && !safeEnqueue("event: recovered\ndata: {}\n\n")) return;
          failedPolls = 0;
          if (messages.length) {
            const lastMessage = messages[messages.length - 1];
            cursor = { createdAt: new Date(lastMessage.createdAt), id: lastMessage.id };
            if (!send({ type: "messages", messages })) return;
            pollDelayMs = 3000;
          } else {
            // keep-alive comment so proxies don’t close us
            if (!ping()) return;
            pollDelayMs = Math.min(pollDelayMs + 1000, 10000);
          }
        } catch (err) {
          if (!reportedPollError) {
            reportedPollError = true;
            Sentry.captureException(err, {
              tags: { source: "message_stream_poll" },
              extra: { conversationId: id },
            });
          }
          failedPolls += 1;
          if (failedPolls >= 3) {
            if (!safeEnqueue("event: degraded\ndata: {}\n\n")) return;
          } else if (!ping()) return;
          pollDelayMs = Math.min(pollDelayMs * 2, 15000);
        }
        if (!closed) timeout = setTimeout(poll, pollDelayMs);
      };

      timeout = setTimeout(poll, 0);
      lifetimeTimeout = setTimeout(() => {
        if (!safeEnqueue("event: reconnect\ndata: {}\n\n")) return;
        closeStream();
      }, 50_000);

      // close handler
      req.signal?.addEventListener("abort", closeStream, { once: true });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "private, no-store, no-cache, no-transform, max-age=0",
      Vary: "Cookie",
      Connection: "keep-alive",
    },
  });
}

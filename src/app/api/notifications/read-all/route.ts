import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { markReadRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import { markOwnerNotificationsRead } from "@/lib/notificationOwnerAccess";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJsonOrEmptyObject,
} from "@/lib/requestBody";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";

export const runtime = "nodejs";
const NOTIFICATION_READ_ALL_BODY_MAX_BYTES = 16 * 1024;
const ReadAllSchema = z.strictObject({
  ids: z.array(z.string().max(191).refine((id) => id.trim().length > 0)).min(1).optional(),
});

export async function POST(req: Request) {
  const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
  if (crossOriginRejection) {
    return privateJson({ error: "Forbidden" }, { status: 403 });
  }

  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: 401 });

  const { success, reset } = await safeRateLimit(markReadRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many notification updates."));

  let me: Awaited<ReturnType<typeof ensureUserByClerkId>>;
  try {
    me = await ensureUserByClerkId(userId);
  } catch (err) {
    if (isAccountAccessError(err)) {
      return privateJson({ error: err.message, code: err.code }, { status: err.status });
    }
    throw err;
  }

  let body: unknown;
  try {
    body = await readBoundedJsonOrEmptyObject(req, NOTIFICATION_READ_ALL_BODY_MAX_BYTES);
  } catch (error) {
    if (isRequestBodyTooLargeError(error)) {
      return privateJson({ error: "Request body too large" }, { status: 413 });
    }
    if (isInvalidJsonBodyError(error)) {
      return privateJson({ error: "Invalid input" }, { status: 400 });
    }
    throw error;
  }
  // An empty list means "mark all read" downstream, so a bad list must not become one.
  const parsed = ReadAllSchema.safeParse(body);
  if (!parsed.success) return privateJson({ error: "Invalid input" }, { status: 400 });
  const rawIds = parsed.data.ids ?? [];
  const ids = Array.from(new Set(rawIds)).slice(0, 100);

  const updated = await markOwnerNotificationsRead(me.id, ids);

  return privateJson({
    ok: true,
    markedCount: updated.count,
    cappedIds: rawIds.length > ids.length,
  });
}

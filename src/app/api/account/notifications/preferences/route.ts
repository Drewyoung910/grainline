// POST { type: string, enabled: boolean }
// Auth required
// Updates user.notificationPreferences JSON field
import { auth } from "@clerk/nextjs/server";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import {
  isAlwaysOnInAppPreferenceKey,
  isValidEmailPreferenceKey,
  VALID_PREFERENCE_KEYS,
} from "@/lib/notificationPreferenceKeys";
import { isAlwaysOnEmailPreferenceKey } from "@/lib/emailPreferencePolicy";
import { notificationPreferenceRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { clearOneClickEmailSuppression } from "@/lib/emailSuppression";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { updateUserOwnerNotificationPreference } from "@/lib/userOwnerPrivateAccess";
import { z } from "zod";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { renderedAccountIsCurrent } from "@/lib/renderedAccountPrecondition";

const PreferencesSchema = z.object({
  type: z.enum(VALID_PREFERENCE_KEYS),
  enabled: z.boolean(),
});
const NOTIFICATION_PREFERENCE_BODY_MAX_BYTES = 8 * 1024;

export async function POST(request: NextRequest) {
  if (getExplicitCrossOriginPostRejection(request)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  if (!renderedAccountIsCurrent(request, userId)) {
    return privateJson({ error: "Your account changed. Reload before changing notifications." }, { status: HTTP_STATUS.CONFLICT });
  }
  let me: Awaited<ReturnType<typeof ensureUserByClerkId>>;
  try {
    me = await ensureUserByClerkId(userId);
  } catch (err) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;
    throw err;
  }
  const { success, reset } = await safeRateLimit(notificationPreferenceRatelimit, me.id);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many notification preference changes."));

  let body;
  try {
    body = PreferencesSchema.parse(await readBoundedJson(request, NOTIFICATION_PREFERENCE_BODY_MAX_BYTES));
  } catch (e) {
    if (isRequestBodyTooLargeError(e)) {
      return privateJson({ error: "Request body too large" }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE });
    }
    if (isInvalidJsonBodyError(e)) {
      return privateJson({ error: "Invalid JSON" }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (e instanceof z.ZodError) {
      return privateJson({ error: "Invalid input", details: e.issues }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    throw e;
  }
  const { type, enabled } = body;
  if (isAlwaysOnEmailPreferenceKey(type)) {
    return privateJson(
      { error: "Order, case, and refund emails are always sent." },
      { status: HTTP_STATUS.BAD_REQUEST },
    );
  }
  // A person who switched one off before this rule can still switch it back on.
  if (!enabled && isAlwaysOnInAppPreferenceKey(type)) {
    return privateJson(
      { error: "Order, case, refund, payout and account notices can't be turned off." },
      { status: HTTP_STATUS.BAD_REQUEST },
    );
  }

  await prisma.$transaction(async (tx) => {
    const updated = await updateUserOwnerNotificationPreference(tx, {
      userId: me.id,
      preferenceKey: type,
      enabled,
    });
    if (!updated) {
      throw new Error("Notification preference authority did not update active user");
    }

    if (enabled && isValidEmailPreferenceKey(type)) {
      await clearOneClickEmailSuppression(me.email, tx);
    }
  });

  return privateJson({ ok: true });
}

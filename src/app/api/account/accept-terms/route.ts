import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { ensureUser } from "@/lib/ensureUser";
import { safeRateLimit, termsAcceptanceRatelimit, rateLimitResponse } from "@/lib/ratelimit";
import { CURRENT_TERMS_VERSION } from "@/lib/termsAcceptance";
import { isRequestBodyTooLargeError, readOptionalBoundedJson } from "@/lib/requestBody";
import { invalidateAccountStateCache } from "@/lib/accountStateCache";
import { logUserAuditActionOrThrow } from "@/lib/audit";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { acceptUserOwnerLegalTerms } from "@/lib/userOwnerPrivateAccess";
import { withDbUserContext } from "@/lib/dbUserContext";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";

const AcceptTermsSchema = z.object({
  // Parse older tabs too so they receive an actionable refresh message.
  expectedUserId: z.string().min(1).optional(),
  termsAccepted: z.literal(true),
  ageAttested: z.literal(true),
  termsVersion: z.literal(CURRENT_TERMS_VERSION),
});
const ACCEPT_TERMS_BODY_MAX_BYTES = 8 * 1024;

function staleForm() {
  return privateJson(
    { error: "Reload the page to review the terms for your current account." },
    { status: HTTP_STATUS.CONFLICT },
  );
}

export async function POST(req: Request) {
  if (getExplicitCrossOriginPostRejection(req)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });

  const { success, reset } = await safeRateLimit(termsAcceptanceRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many acceptance attempts."));

  let body: unknown;
  try {
    body = await readOptionalBoundedJson(req, ACCEPT_TERMS_BODY_MAX_BYTES, null);
  } catch (error) {
    if (isRequestBodyTooLargeError(error)) {
      return privateJson({ error: "Request body too large" }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE });
    }
    throw error;
  }
  const parsed = AcceptTermsSchema.safeParse(body);
  if (!parsed.success) {
    return privateJson(
      { error: "Terms acceptance and age confirmation are required.", code: "TERMS_ACCEPTANCE_REQUIRED" },
      { status: HTTP_STATUS.BAD_REQUEST },
    );
  }

  // The page identity is only a precondition. Never use it to select the account.
  if (parsed.data.expectedUserId !== userId) return staleForm();

  let me: Awaited<ReturnType<typeof ensureUser>>;
  try {
    me = await ensureUser();
  } catch (error) {
    const accountResponse = accountAccessErrorResponse(error);
    if (accountResponse) return accountResponse;
    throw error;
  }

  if (!me) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });

  if (me.clerkId !== userId) return staleForm();

  const user = await withDbUserContext(me.id, async (tx) => {
    const updated = await acceptUserOwnerLegalTerms(tx, {
      userId: me.id,
      termsVersion: CURRENT_TERMS_VERSION,
    });
    await logUserAuditActionOrThrow({
      client: tx,
      actorId: me.id,
      action: "TERMS_ACCEPTED",
      targetType: "USER",
      targetId: me.id,
      metadata: {
        termsVersion: updated.termsVersion,
        termsAcceptedAt: updated.termsAcceptedAt.toISOString(),
        ageAttestedAt: updated.ageAttestedAt.toISOString(),
        route: "/api/account/accept-terms",
      },
    });
    return updated;
  });
  await invalidateAccountStateCache(userId, "accept_terms_account_state_cache_invalidate");

  return privateJson({
    ok: true,
    termsAcceptedAt: user.termsAcceptedAt.toISOString(),
    termsVersion: user.termsVersion,
    ageAttestedAt: user.ageAttestedAt.toISOString(),
  });
}

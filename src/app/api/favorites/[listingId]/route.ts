import { RENDERED_ACCOUNT_HEADER, renderedAccountIsCurrent } from "@/lib/renderedAccountPrecondition";
import { auth } from "@clerk/nextjs/server";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import { rateLimitResponse, safeRateLimit, saveRatelimit } from "@/lib/ratelimit";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { logServerError } from "@/lib/serverErrorLogger";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import {
  isFavoriteListingId,
  removeOwnerFavorite,
} from "@/lib/favoriteAccess";

type Params = { listingId: string };

export async function DELETE(req: Request, ctx: { params: Promise<Params> }) {
  const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
  if (crossOriginRejection) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }

  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: 401 });

  // The Saved page supplies its rendered account. Public hearts and older
  // clients may not have a viewer, but a supplied value must match.
  if (req.headers.has(RENDERED_ACCOUNT_HEADER) && !renderedAccountIsCurrent(req, userId)) {
    return privateJson({ error: "Your account changed. Reload your saved pieces." }, { status: HTTP_STATUS.CONFLICT });
  }

  const { success: rlOk, reset } = await safeRateLimit(saveRatelimit, userId);
  if (!rlOk) return privateResponse(rateLimitResponse(reset, "Too many save actions."));

  const { listingId } = await ctx.params;
  if (!isFavoriteListingId(listingId)) {
    return privateJson({ error: "Invalid listing id" }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  let me;
  try {
    me = await ensureUserByClerkId(userId);
  } catch (err) {
    if (isAccountAccessError(err)) {
      return privateJson({ error: err.message, code: err.code }, { status: err.status });
    }
    throw err;
  }

  try {
    await removeOwnerFavorite(me.id, listingId);
  } catch (error) {
    logServerError(error, {
      source: "favorite_delete",
      extra: { userId: me.id, listingId },
    });
    return privateJson({ error: "Could not remove saved item." }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
  }

  return privateJson({ ok: true });
}

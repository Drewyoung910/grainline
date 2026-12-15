import { checkoutAccountConflict } from "@/lib/checkoutRequest";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { shippingAddressRatelimit, safeRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import { savedAddressSchema } from "@/lib/checkoutAddressSchema";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { updateUserOwnerShippingAddress } from "@/lib/userOwnerPrivateAccess";
import { z } from "zod";

const SHIPPING_ADDRESS_BODY_MAX_BYTES = 24 * 1024;

export async function GET(req: Request) {
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  const accountConflict = checkoutAccountConflict(req, userId);
  if (accountConflict) return accountConflict;
  let user: Awaited<ReturnType<typeof ensureUserByClerkId>>;
  try {
    user = await ensureUserByClerkId(userId);
  } catch (err) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;
    throw err;
  }

  const { success, reset } = await safeRateLimit(shippingAddressRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many requests."));

  return privateJson({
    name: user.shippingName ?? null,
    line1: user.shippingLine1 ?? null,
    line2: user.shippingLine2 ?? null,
    city: user.shippingCity ?? null,
    state: user.shippingState?.toUpperCase() ?? null,
    postalCode: user.shippingPostalCode ?? null,
    phone: user.shippingPhone ?? null,
  });
}

export async function PUT(req: Request) {
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  const accountConflict = checkoutAccountConflict(req, userId);
  if (accountConflict) return accountConflict;
  let user: Awaited<ReturnType<typeof ensureUserByClerkId>>;
  try {
    user = await ensureUserByClerkId(userId);
  } catch (err) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;
    throw err;
  }

  const { success, reset } = await safeRateLimit(shippingAddressRatelimit, userId);
  if (!success) return privateResponse(rateLimitResponse(reset, "Too many requests."));

  let body;
  try {
    body = savedAddressSchema.parse(await readBoundedJson(req, SHIPPING_ADDRESS_BODY_MAX_BYTES));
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

  const updated = await updateUserOwnerShippingAddress(prisma, {
    userId: user.id,
    ...body,
  });
  if (!updated) {
    return privateJson({ error: "User not found" }, { status: HTTP_STATUS.NOT_FOUND });
  }

  return privateJson({ ok: true });
}

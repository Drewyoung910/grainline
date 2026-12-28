import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { shippingAddressRatelimit, safeRateLimit, rateLimitResponse } from "@/lib/ratelimit";
import { checkAddressLengths, sanitizeAddressField, sanitizeAddressName, sanitizeOptionalAddressField } from "@/lib/addressFields";
import { renderedAccountIsCurrent } from "@/lib/renderedAccountPrecondition";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { updateUserOwnerShippingAddress } from "@/lib/userOwnerPrivateAccess";
import { z } from "zod";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";

const US_STATE_CODES = new Set([
  "AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA",
  "HI","ID","IL","IN","IA","KS","KY","LA","ME","MD",
  "MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ",
  "NM","NY","NC","ND","OH","OK","OR","PA","RI","SC",
  "SD","TN","TX","UT","VT","VA","WA","WV","WI","WY"
]);

const RawAddressSchema = z.object({
  name: z.string().max(100),
  line1: z.string().max(200),
  line2: z.string().max(200).optional().nullable(),
  city: z.string().max(100),
  // A longer value can start with a different valid code (New York → NE).
  state: z.string().max(50).trim().regex(/^[A-Za-z]{2}$/, "Invalid US state code"),
  postalCode: z.string().max(20),
  phone: z.string().max(20).optional().nullable(),
}).superRefine(checkAddressLengths);
const AddressSchema = z.object({
  name: z.string().min(1).max(100),
  line1: z.string().min(1).max(200),
  line2: z.string().max(200).nullable(),
  city: z.string().min(1).max(100),
  state: z.string().length(2).refine(s => US_STATE_CODES.has(s), { message: "Invalid US state code" }),
  postalCode: z.string().regex(/^\d{5}(-\d{4})?$/),
  phone: z.string().max(20).nullable(),
});
const SHIPPING_ADDRESS_BODY_MAX_BYTES = 24 * 1024;

function normalizeShippingAddressInput(raw: z.infer<typeof RawAddressSchema>) {
  return {
    name: sanitizeAddressName(raw.name),
    line1: sanitizeAddressField(raw.line1, 200),
    line2: sanitizeOptionalAddressField(raw.line2, 200),
    city: sanitizeAddressField(raw.city, 100),
    state: sanitizeAddressField(raw.state, 2).toUpperCase(),
    postalCode: sanitizeAddressField(raw.postalCode, 20),
    phone: sanitizeOptionalAddressField(raw.phone, 20),
  };
}

export async function GET(req: Request) {
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  if (!renderedAccountIsCurrent(req, userId)) {
    return privateJson({ error: "Reload to confirm your account before using a saved address." }, { status: HTTP_STATUS.CONFLICT });
  }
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
    // Older deployments returned an address without checking the rendered account.
    accountConfirmed: true,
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
  if (getExplicitCrossOriginPostRejection(req)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  if (!renderedAccountIsCurrent(req, userId)) {
    return privateJson({ error: "Reload to confirm your account before using a saved address." }, { status: HTTP_STATUS.CONFLICT });
  }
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
    body = AddressSchema.parse(normalizeShippingAddressInput(
      RawAddressSchema.parse(await readBoundedJson(req, SHIPPING_ADDRESS_BODY_MAX_BYTES)),
    ));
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

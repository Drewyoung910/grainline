import { after } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { existingSellerForEdit } from "@/lib/ensureSeller";
import { accountAccessErrorResponse } from "@/lib/apiAccountAccess";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { z } from "zod";
import { rateLimitResponse, safeRateLimit, vacationRatelimit } from "@/lib/ratelimit";
import { expireOpenCheckoutSessionsForSeller } from "@/lib/checkoutSessionExpiry";
import { revalidatePublicSellerVisibilityCaches } from "@/lib/searchCache";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { sanitizeText, truncateText } from "@/lib/sanitize";
import { containsSlur, SHOP_TEXT_SLUR_MESSAGE } from "@/lib/profanity";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { logServerError } from "@/lib/serverErrorLogger";
import { sellerStripeOwnerState } from "@/lib/sellerStripePrivateAccess";
import { sellerOwnerVacationUpdate } from "@/lib/sellerProfileOwnerAccess";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";

const VacationSchema = z.object({
  vacationMode: z.boolean(),
  expectedVacationMode: z.boolean().optional(),
  vacationReturnDate: z.string().max(40).optional().nullable(),
  vacationMessage: z.string().max(200).optional().nullable(),
});

export const runtime = "nodejs";
const SELLER_VACATION_BODY_MAX_BYTES = 16 * 1024;
const VACATION_RETURN_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseVacationReturnDate(value: string | null | undefined) {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const match = VACATION_RETURN_DATE_RE.exec(trimmed);
  if (!match) return null;

  const [, yearRaw, monthRaw, dayRaw] = match;
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const day = Number(dayRaw);
  const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function isPastVacationReturnDate(date: Date, now = new Date()) {
  const todayNoonUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12, 0, 0, 0),
  );
  // Native date inputs carry no timezone; allow one UTC day of cushion for local "today".
  const earliestAllowedNoonUtc = new Date(todayNoonUtc.getTime() - 24 * 60 * 60 * 1000);
  return date.getTime() < earliestAllowedNoonUtc.getTime();
}

export async function POST(req: Request) {
  try {
    if (getExplicitCrossOriginPostRejection(req)) {
      return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
    }
    const { userId } = await auth();
    if (!userId) return privateJson({ error: "Sign in required" }, { status: HTTP_STATUS.UNAUTHORIZED });

    const { success, reset } = await safeRateLimit(vacationRatelimit, userId);
    if (!success) return privateResponse(rateLimitResponse(reset, "Too many vacation mode updates."));

    const seller = await existingSellerForEdit(userId, req.headers.get("X-Setup-Shop"));
    if (!seller) {
      return privateJson({ error: "Your shop changed. Reload this page before continuing." }, { status: HTTP_STATUS.CONFLICT });
    }
    let vacParsed;
    try {
      vacParsed = VacationSchema.parse(await readBoundedJson(req, SELLER_VACATION_BODY_MAX_BYTES));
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
    const vacationMode = vacParsed.vacationMode;
    const vacationReturnDate = parseVacationReturnDate(vacParsed.vacationReturnDate);
    if (vacParsed.vacationReturnDate && !vacationReturnDate) {
      return privateJson({ error: "Invalid return date" }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    if (vacationMode && vacationReturnDate && isPastVacationReturnDate(vacationReturnDate)) {
      return privateJson({ error: "Return date cannot be in the past" }, { status: HTTP_STATUS.BAD_REQUEST });
    }
    const vacationMessage = vacParsed.vacationMessage
      ? truncateText(sanitizeText(vacParsed.vacationMessage), 200) || null
      : null;
    if (containsSlur(vacationMessage)) {
      return privateJson({ error: SHOP_TEXT_SLUR_MESSAGE }, { status: HTTP_STATUS.BAD_REQUEST });
    }

    // An older form cannot tell us which mode the maker reviewed.
    const stale = () => privateJson(
      { error: "Your vacation settings may have changed. Reload this page before saving." },
      { status: HTTP_STATUS.CONFLICT },
    );
    if (vacParsed.expectedVacationMode === undefined || vacParsed.expectedVacationMode !== seller.vacationMode) {
      return stale();
    }

    const updatedSeller = await sellerOwnerVacationUpdate(seller.userId, {
      sellerProfileId: seller.id,
      expectedVacationMode: vacParsed.expectedVacationMode,
      vacationMode,
      vacationReturnDate,
      vacationMessage,
    });
    if (!updatedSeller) return stale();
    revalidatePublicSellerVisibilityCaches();

    if (vacationMode) {
      const stripeState = await sellerStripeOwnerState(seller.userId);
      after(() =>
        expireOpenCheckoutSessionsForSeller({
          sellerId: seller.id,
          stripeAccountId: stripeState?.stripeAccountId ?? null,
          source: "seller_vacation",
        }),
      );
    }

    return privateJson({ ok: true });
  } catch (err) {
    const accountResponse = accountAccessErrorResponse(err);
    if (accountResponse) return accountResponse;

    logServerError(err, {
      level: "warning",
      source: "seller_vacation_update",
      extra: { route: "/api/seller/vacation" },
    });
    return privateJson({ error: "Server error" }, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR });
  }
}

// src/app/api/commission/route.ts
import { geocodePublicLocality } from "@/lib/reverse-geocode";
import { NextRequest } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { userClerkCommissionContext, userIdByClerkId } from "@/lib/userIdentityAccess";
import { Category } from "@prisma/client";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { CATEGORY_VALUES } from "@/lib/categories";
import {
  commissionAttemptRatelimit,
  commissionCreateRatelimit,
  commissionReferenceImageIpRatelimit,
  getIP,
  rateLimitResponse,
  safeRateLimit,
  searchRatelimit,
} from "@/lib/ratelimit";
import { sanitizeText, sanitizeRichText, truncateText } from "@/lib/sanitize";
import { COMMISSION_DESCRIPTION_MIN_LENGTH, COMMISSION_TITLE_MIN_LENGTH } from "@/lib/customOrderRequestInput";
import { containsProfanity, containsSlur, SHOP_TEXT_SLUR_MESSAGE } from "@/lib/profanity";
import { captureProfanityFlag } from "@/lib/profanityTelemetry";
import { publicCommissionInterestCounts } from "@/lib/commissionInterestCount";
import {
  assignOwnerCommissionRequestMetros,
  createOwnerCommissionRequest,
  publicCommissionRequestCount,
  publicCommissionRequestPage,
} from "@/lib/commissionRequestAccess";
import { isFirstPartyMediaUrl } from "@/lib/urlValidation";
import { filterVerifiedFirstPartyMediaUrlsForUser } from "@/lib/uploadPersistenceVerification";
import { parseMoneyInputToCents } from "@/lib/money";
import { parseBoundedPositiveIntParam } from "@/lib/queryParams";
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from "@/lib/requestBody";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { logServerError } from "@/lib/serverErrorLogger";
import {
  COMMISSION_LOCATION_MIN_PRIVACY_RADIUS_METERS,
  isSupportedLocationPoint,
  privacySafeLocationPoint,
} from "@/lib/locationPrivacy";
import { z } from "zod";

const BudgetInputSchema = z.union([z.string().max(20), z.number().finite()]);

const CommissionCreateSchema = z.object({
  title: z.string().min(1).max(100),
  description: z.string().min(1).max(1000),
  category: z.string().optional().nullable(),
  budgetMin: BudgetInputSchema.optional().nullable(),
  budgetMax: BudgetInputSchema.optional().nullable(),
  timeline: z.string().max(200).optional().nullable(),
  referenceImageUrls: z.array(z.string().url().refine(
    (u) => isFirstPartyMediaUrl(u),
    { message: "Invalid image URL" }
  )).max(3).optional(),
  isNational: z.boolean().optional(),
  // Buyers without a seller profile say where they are instead. Only a city
  // and state, geocoded to the town's center, then blurred like any location.
  localCity: z.string().max(80).optional().nullable(),
  localState: z.string().max(40).optional().nullable(),
});
const COMMISSION_CREATE_BODY_MAX_BYTES = 24 * 1024;

export async function GET(req: NextRequest) {
  const rate = await safeRateLimit(searchRatelimit, getIP(req));
  if (!rate.success) return privateResponse(rateLimitResponse(rate.reset, "Too many commission requests."));

  const url = new URL(req.url);
  const page = parseBoundedPositiveIntParam(url.searchParams.get("page"), 1, 1000);
  const category = url.searchParams.get("category") ?? "";
  const pageSize = 20;

  const categoryValid = category && CATEGORY_VALUES.includes(category as Category);

  const { userId } = await auth();
  let meId: string | null = null;
  if (userId) {
    const me = await userIdByClerkId(prisma, userId);
    meId = me?.id ?? null;
  }
  const publicFilter = {
    category: categoryValid ? category as Category : null,
  };
  const total = await publicCommissionRequestCount(meId, publicFilter);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const { rows: requestRows } = await publicCommissionRequestPage(meId, {
    ...publicFilter,
    offset: (currentPage - 1) * pageSize,
    limit: pageSize,
  });
  const interestCounts = requestRows.length > 0
    ? await publicCommissionInterestCounts(requestRows.map(({ id }) => id), meId)
    : new Map<string, number>();
  const requests = requestRows.map((request) => ({
    id: request.id,
    title: request.title,
    description: request.description,
    category: request.category,
    budgetMinCents: request.budgetMinCents,
    budgetMaxCents: request.budgetMaxCents,
    timeline: request.timeline,
    referenceImageUrls: request.referenceImageUrls,
    status: request.status,
    expiresAt: request.expiresAt,
    createdAt: request.createdAt,
    interestedCount: interestCounts.get(request.id) ?? 0,
    buyer: { name: request.buyerName, imageUrl: request.buyerImageUrl },
  }));

  return privateJson({ requests, total, page: currentPage, totalPages: Math.ceil(total / pageSize) });
}

export async function POST(req: NextRequest) {
  if (getExplicitCrossOriginPostRejection(req)) {
    return privateJson({ error: "Forbidden" }, { status: HTTP_STATUS.FORBIDDEN });
  }
  const { userId } = await auth();
  if (!userId) return privateJson({ error: "Unauthorized" }, { status: HTTP_STATUS.UNAUTHORIZED });
  const { success: attemptOk, reset: attemptReset } = await safeRateLimit(commissionAttemptRatelimit, `post:${userId}`);
  if (!attemptOk) return privateResponse(rateLimitResponse(attemptReset, "Too many attempts."));

  const me = await userClerkCommissionContext(prisma, userId);
  if (!me) return privateJson({ error: "User not found" }, { status: HTTP_STATUS.UNAUTHORIZED });
  if (me.banned || me.deletedAt) return privateJson({ error: "Account is suspended" }, { status: HTTP_STATUS.FORBIDDEN });

  let parsed;
  try {
    parsed = CommissionCreateSchema.parse(await readBoundedJson(req, COMMISSION_CREATE_BODY_MAX_BYTES));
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
  const { title, description, category, budgetMin, budgetMax, timeline, referenceImageUrls, isNational, localCity, localState } = parsed;

  if (containsSlur([title, description, timeline].join("\n"))) {
    return privateJson({ error: SHOP_TEXT_SLUR_MESSAGE }, { status: HTTP_STATUS.BAD_REQUEST });
  }

  // Mild words are log-only and do not block submission
  {
    const profanityResult = containsProfanity(`${title} ${description}`);
    if (profanityResult.flagged) {
      captureProfanityFlag({
        source: "commission_create",
        matchCount: profanityResult.matches.length,
        extra: { clerkUserId: userId },
      });
    }
  }

  const categoryValid = category && CATEGORY_VALUES.includes(category as Category);
  const parsedBudgetMin = budgetMin != null ? parseMoneyInputToCents(budgetMin) : null;
  const parsedBudgetMax = budgetMax != null ? parseMoneyInputToCents(budgetMax) : null;
  // A zero budget says nothing, so it is the same as leaving the field blank.
  const budgetMinCents = parsedBudgetMin === 0 ? null : parsedBudgetMin;
  const budgetMaxCents = parsedBudgetMax === 0 ? null : parsedBudgetMax;

  if (budgetMin != null && parsedBudgetMin === null) return privateJson({ error: "Minimum budget must be a valid dollar amount." }, { status: HTTP_STATUS.BAD_REQUEST });
  if (budgetMax != null && parsedBudgetMax === null) return privateJson({ error: "Maximum budget must be a valid dollar amount." }, { status: HTTP_STATUS.BAD_REQUEST });
  if (budgetMinCents !== null && budgetMinCents > 10_000_000) return privateJson({ error: "Minimum budget cannot exceed $100,000." }, { status: HTTP_STATUS.BAD_REQUEST });
  if (budgetMaxCents !== null && budgetMaxCents > 10_000_000) return privateJson({ error: "Maximum budget cannot exceed $100,000." }, { status: HTTP_STATUS.BAD_REQUEST });
  if (budgetMaxCents !== null && budgetMinCents !== null && budgetMaxCents < budgetMinCents) return privateJson({ error: "Maximum budget must be greater than minimum." }, { status: HTTP_STATUS.BAD_REQUEST });

  // Resolve location for local scope
  const wantsLocal = isNational === false;
  let reqLat: number | null = null;
  let reqLng: number | null = null;
  let reqIsNational = true;
  let reqRadiusMeters: number | null = null;
  let metroSourceLat: number | null = null;
  let metroSourceLng: number | null = null;

  if (wantsLocal) {
    const sellerLat = me.sellerProfile?.lat;
    const sellerLng = me.sellerProfile?.lng;
    if (sellerLat != null && sellerLng != null) {
      metroSourceLat = Number(sellerLat);
      metroSourceLng = Number(sellerLng);
    } else {
      const city = sanitizeText(localCity?.trim() ?? "");
      const state = localState?.trim() ?? "";
      if (!city || !state) {
        return privateJson(
          { error: "Add your city and state so nearby makers can find this request." },
          { status: HTTP_STATUS.BAD_REQUEST },
        );
      }
      const place = await geocodePublicLocality(city, state);
      if (!place) {
        return privateJson(
          { error: "We couldn't find that city. Check the spelling, or post it to all makers." },
          { status: HTTP_STATUS.BAD_REQUEST },
        );
      }
      metroSourceLat = place.latitude;
      metroSourceLng = place.longitude;
    }
    if (!isSupportedLocationPoint(metroSourceLat, metroSourceLng)) {
      return privateJson(
        { error: "Please update your seller profile with a valid location before posting a local request" },
        { status: HTTP_STATUS.BAD_REQUEST },
      );
    }
    const profileRadius = Number(me.sellerProfile?.radiusMeters ?? 0);
    reqRadiusMeters = Math.max(
      Number.isFinite(profileRadius) ? profileRadius : 0,
      COMMISSION_LOCATION_MIN_PRIVACY_RADIUS_METERS,
    );
    const publicPoint = privacySafeLocationPoint({
      lat: metroSourceLat,
      lng: metroSourceLng,
      radiusMeters: reqRadiusMeters,
    });
    reqLat = publicPoint.lat;
    reqLng = publicPoint.lng;
    reqIsNational = false;
  }

  // Every text check runs before the daily quota is spent below.
  const cleanedTitle = truncateText(sanitizeText(title.trim()), 150);
  const cleanedDescription = truncateText(sanitizeRichText(description.trim()), 5000);
  const cleanedTimeline = timeline
    ? truncateText(sanitizeText(timeline.trim()), 200) || null
    : null;
  if (!cleanedTitle || !cleanedDescription) {
    return privateJson(
      { error: "Title and description must include visible text." },
      { status: HTTP_STATUS.BAD_REQUEST },
    );
  }
  if (Array.from(cleanedTitle).length < COMMISSION_TITLE_MIN_LENGTH) {
    return privateJson(
      { error: `Give your request a title of at least ${COMMISSION_TITLE_MIN_LENGTH} characters.` },
      { status: HTTP_STATUS.BAD_REQUEST },
    );
  }
  if (Array.from(cleanedDescription).length < COMMISSION_DESCRIPTION_MIN_LENGTH) {
    return privateJson(
      { error: `Please add at least ${COMMISSION_DESCRIPTION_MIN_LENGTH} characters of description so makers have enough detail to respond.` },
      { status: HTTP_STATUS.BAD_REQUEST },
    );
  }

  // Bound the object/lifecycle verification work independently. The daily
  // creation quota is spent only after every requested photo is verified.
  if ((referenceImageUrls?.length ?? 0) > 0) {
    const { success: imageIpOk, reset: imageIpReset } = await safeRateLimit(
      commissionReferenceImageIpRatelimit,
      getIP(req),
    );
    if (!imageIpOk) {
      return privateResponse(rateLimitResponse(imageIpReset, "Too many commission requests with reference images from this network."));
    }
  }

  const images = await filterVerifiedFirstPartyMediaUrlsForUser({
    urls: referenceImageUrls ?? [],
    max: 3,
    clerkUserId: userId,
    accountUserId: me.id,
    allowedEndpoints: ["messageImage"],
  });
  if (images.length !== (referenceImageUrls?.length ?? 0)) {
    return privateJson(
      { error: "We couldn't verify every reference photo. Remove or re-upload the photos before posting." },
      { status: HTTP_STATUS.BAD_REQUEST },
    );
  }

  const { success: rlOk, reset } = await safeRateLimit(commissionCreateRatelimit, userId);
  if (!rlOk) return privateResponse(rateLimitResponse(reset, "You can post up to 5 commission requests per day."));

  const request = await createOwnerCommissionRequest(me.id, {
    title: cleanedTitle,
    description: cleanedDescription,
    category: categoryValid ? (category as Category) : null,
    budgetMinCents,
    budgetMaxCents,
    timeline: cleanedTimeline,
    referenceImageUrls: images,
    isNational: reqIsNational,
    lat: reqLat,
    lng: reqLng,
    radiusMeters: reqRadiusMeters,
  });

  // Assign metro geography — non-fatal
  if (metroSourceLat != null && metroSourceLng != null) {
    try {
      const { findOrCreateMetro } = await import("@/lib/geo-metro");
      const { metroId, cityMetroId } = await findOrCreateMetro(metroSourceLat, metroSourceLng);
      if (metroId || cityMetroId) {
        await assignOwnerCommissionRequestMetros(me.id, request.id, metroId, cityMetroId);
      }
    } catch (e) {
      logServerError(e, {
        source: "commission_geo_assignment",
        level: "warning",
        extra: { commissionRequestId: request.id },
      });
    }
  }

  return privateJson({ id: request.id });
}

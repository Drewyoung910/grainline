import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { ensureUserByClerkId, isAccountAccessError } from "@/lib/ensureUser";
import { finalizeSellerOrderFulfillment } from "@/lib/orderFulfillmentFinalization";
import {
  updateSellerOrderNotes,
  type OrderFulfillmentConflictReason,
} from "@/lib/orderFulfillmentAuthority";
import { privateJson, privateResponse } from "@/lib/privateResponse";
import { fulfillmentRatelimit, rateLimitResponse, safeRateLimit } from "@/lib/ratelimit";
import {
  assertKnownContentLengthUnder,
  isInvalidContentLengthError,
  isMissingContentLengthError,
  isRequestBodyTooLargeError,
  readOptionalBoundedJson,
} from "@/lib/requestBody";
import { HTTP_STATUS } from "@/lib/httpStatus";
import { getExplicitCrossOriginPostRejection } from "@/lib/requestOriginGuard";
import { normalizeFormLineBreaks, sanitizeText } from "@/lib/sanitize";
import { logServerError } from "@/lib/serverErrorLogger";
import { APP_BASE_URL } from "@/lib/appBaseUrl";
import { DEAUTHORIZED_SELLER_FULFILLMENT_HOLD_MESSAGE } from "@/lib/orderReviewHolds";

const FulfillmentSchema = z.union([
  z.object({
    action: z.enum(["ready_for_pickup", "shipped"]),
    trackingCarrier: z.string().max(100).optional().nullable(),
    trackingNumber: z.string().max(100).optional().nullable(),
  }),
  z.strictObject({
    // Legacy handlers treat a missing sellerNotes on update_notes as a clear.
    action: z.literal("edit_notes"),
    notesVersion: z.string().regex(/^[a-f0-9]{64}$/),
    // Up to two UTF-16 units per character. Check normalized text below.
    noteEntry: z.string().max(4000).nullable(),
  }),
]);

export const runtime = "nodejs";
export const maxDuration = 30;

const VALID_TRACKING_CARRIERS = new Set(["UPS", "USPS", "FedEx", "DHL", "Other"]);
const TRACKING_NUMBER_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{4,99}$/;
const FULFILLMENT_JSON_BODY_MAX_BYTES = 24 * 1024;
const FULFILLMENT_FORM_BODY_MAX_BYTES = 24 * 1024;

function conflictResponse(reason: OrderFulfillmentConflictReason) {
  switch (reason) {
    case "active_case":
      return privateJson(
        { error: "Resolve the open case before changing fulfillment." },
        { status: HTTP_STATUS.CONFLICT },
      );
    case "refunded":
      return privateJson(
        { error: "Do not ship or hand over this order. Check the refund status and contact support if anything is unclear." },
        { status: 400 },
      );
    case "open_dispute":
      return privateJson(
        { error: "You can’t update shipping or pickup for this order. Contact support to check for a bank inquiry or dispute." },
        { status: HTTP_STATUS.CONFLICT },
      );
    case "seller_deauthorized":
      return privateJson(
        { error: DEAUTHORIZED_SELLER_FULFILLMENT_HOLD_MESSAGE },
        { status: HTTP_STATUS.CONFLICT },
      );
    case "label_claim_active":
      return privateJson(
        { error: "A label purchase is in progress or needs review. Refresh the order before entering tracking. If it stays pending, contact support." },
        { status: HTTP_STATUS.CONFLICT },
      );
    case "label_purchased":
      return privateJson(
        { error: "A Grainline shipping label has already been purchased for this order." },
        { status: HTTP_STATUS.CONFLICT },
      );
    case "buyer_data_purged":
      return privateJson(
        { error: "Seller notes are unavailable after buyer data is purged." },
        { status: HTTP_STATUS.CONFLICT },
      );
    case "unpaid":
    case "state_changed":
    case "method_mismatch":
      return privateJson(
        { error: "Order state changed. Refresh and try again." },
        { status: HTTP_STATUS.CONFLICT },
      );
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const crossOriginRejection = getExplicitCrossOriginPostRejection(req);
    if (crossOriginRejection) {
      return privateJson({ error: "Forbidden" }, { status: 403 });
    }

    const { userId: clerkId } = await auth();
    if (!clerkId) return privateJson({ error: "Unauthorized" }, { status: 401 });

    let me: Awaited<ReturnType<typeof ensureUserByClerkId>>;
    try {
      me = await ensureUserByClerkId(clerkId);
    } catch (error) {
      if (isAccountAccessError(error)) {
        return privateJson({ error: error.message, code: error.code }, { status: error.status });
      }
      throw error;
    }

    const { success, reset } = await safeRateLimit(fulfillmentRatelimit, me.id);
    if (!success) return privateResponse(rateLimitResponse(reset, "Too many fulfillment updates."));

    const { id } = await params;
    let rawPayload: Record<string, unknown> = {};
    const contentType = req.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      try {
        rawPayload = (await readOptionalBoundedJson(
          req,
          FULFILLMENT_JSON_BODY_MAX_BYTES,
          {},
        )) as Record<string, unknown>;
      } catch (error) {
        if (isRequestBodyTooLargeError(error)) {
          return privateJson({ error: "Request body too large" }, { status: 413 });
        }
        throw error;
      }
    } else {
      try {
        assertKnownContentLengthUnder(req, FULFILLMENT_FORM_BODY_MAX_BYTES);
      } catch (error) {
        if (isRequestBodyTooLargeError(error)) {
          return privateJson(
            { error: "Request body too large" },
            { status: HTTP_STATUS.PAYLOAD_TOO_LARGE },
          );
        }
        if (isMissingContentLengthError(error)) {
          return privateJson(
            { error: "Content-Length header is required" },
            { status: HTTP_STATUS.LENGTH_REQUIRED },
          );
        }
        if (isInvalidContentLengthError(error)) {
          return privateJson(
            { error: "Invalid Content-Length header" },
            { status: HTTP_STATUS.BAD_REQUEST },
          );
        }
        throw error;
      }
      let form: FormData;
      try {
        form = await req.formData();
      } catch {
        return privateJson({ error: "Unsupported content type." }, { status: 415 });
      }
      if (form.getAll("action").some(value => value === "edit_notes" || value === "update_notes") &&
          ["action", "notesVersion", "noteEntry"].some(key => form.getAll(key).length > 1)) {
        return privateJson({ error: "Send each note field only once." }, { status: 400 });
      }
      rawPayload = Object.fromEntries(form.entries()) as Record<string, unknown>;
    }

    if (rawPayload?.action === "update_notes") {
      return privateJson({ error: "Copy your draft and reload this order before changing notes." }, { status: 409 });
    }
    if (rawPayload?.action !== "edit_notes" &&
        (rawPayload?.sellerNotes !== undefined || rawPayload?.noteEntry !== undefined || rawPayload?.notesVersion !== undefined)) {
      return privateJson({ error: "Save notes separately." }, { status: 400 });
    }
    let payload: z.infer<typeof FulfillmentSchema>;
    try {
      payload = FulfillmentSchema.parse(rawPayload);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return privateJson({ error: "Invalid input", details: error.issues }, { status: 400 });
      }
      return privateJson({ error: "Invalid input" }, { status: 400 });
    }

    if (payload.action === "edit_notes") {
      // Only explicit null clears saved notes. Never normalize the prior history.
      const sellerNotes = payload.noteEntry === null ? null : sanitizeText(normalizeFormLineBreaks(payload.noteEntry));
      if (sellerNotes === "" || (sellerNotes !== null && Array.from(sellerNotes).length > 2000)) {
        return privateJson({ error: "Enter a note with 1–2,000 characters." }, { status: 400 });
      }
      const result = await updateSellerOrderNotes({
        actorUserId: me.id,
        orderId: id,
        sellerNotes,
        notesVersion: payload.notesVersion,
      });
      if (result.outcome === "busy") {
        return privateJson({
          code: "NOTES_BUSY", error: "This order is being updated. Your notes weren’t saved. Try again.",
        }, { status: 409 });
      }
      if (result.outcome === "stale") {
        return privateJson({ error: "The notes changed. Copy any draft and reload to see the latest notes." }, { status: 409 });
      }
      if (result.outcome === "too_long") {
        return privateJson({ error: "Saved notes and this entry must fit within 2,000 characters." }, { status: 400 });
      }
      if (result.outcome === "unauthorized") {
        return privateJson({ error: "Forbidden" }, { status: 403 });
      }
      if (result.outcome === "conflict") return conflictResponse(result.reason);
      if (req.headers.get("X-Grainline-Receipt") === "1") {
        return privateJson({
          ok: true, orderId: result.orderId, action: payload.action,
          sellerNotes: result.sellerNotes, notesVersion: result.notesVersion,
        });
      }
    } else {
      const trackingCarrier = payload.trackingCarrier?.trim() || null;
      const trackingNumber = payload.trackingNumber?.trim() || null;
      if (payload.action === "shipped") {
        if (!trackingCarrier) {
          return privateJson({ error: "Tracking carrier is required." }, { status: 400 });
        }
        if (!VALID_TRACKING_CARRIERS.has(trackingCarrier)) {
          return privateJson({ error: "Unsupported tracking carrier." }, { status: 400 });
        }
        if (!trackingNumber) {
          return privateJson({ error: "Tracking number is required." }, { status: 400 });
        }
        if (!TRACKING_NUMBER_RE.test(trackingNumber)) {
          return privateJson({ error: "Invalid tracking number." }, { status: 400 });
        }
      } else if (trackingCarrier || trackingNumber) {
        return privateJson({ error: "Tracking only applies to shipped orders." }, { status: 400 });
      }
      const result = await finalizeSellerOrderFulfillment({
        actorUserId: me.id,
        orderId: id,
        action: payload.action,
        trackingCarrier,
        trackingNumber,
      });
      if (result.outcome === "unauthorized") {
        return privateJson({ error: "Forbidden" }, { status: 403 });
      }
      if (result.outcome === "conflict") return conflictResponse(result.reason);
      // Existing forms still use the redirect. A manual redirect in fetch
      // cannot distinguish an updated order from a sign-in redirect.
      if (req.headers.get("X-Grainline-Receipt") === "1") {
        return privateJson({ ok: true, orderId: result.orderId, action: result.action, packageId: null });
      }
    }

    return NextResponse.redirect(
      new URL(`/dashboard/sales/${id}`, APP_BASE_URL),
      { status: 303 },
    );
  } catch (error) {
    logServerError(error, { source: "order_fulfillment_route" });
    return privateJson({ error: "Server error" }, { status: 500 });
  }
}

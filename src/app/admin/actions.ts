"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { prisma } from "@/lib/db";
import { userClerkGate } from "@/lib/userIdentityAccess";
import {
  ADMIN_PIN_COOKIE_NAME,
  verifyAdminPinCookieValue,
} from "@/lib/adminPin";
import { adminActionRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { logServerError } from "@/lib/serverErrorLogger";
import { adminPinExpiredActionState } from "@/lib/adminPinApi";
import { PACKAGE_FULFILLMENT } from "@/lib/shipping-token";
import { staffText } from "@/lib/staffFormText";
import { codePointLength } from "@/lib/textLength";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import {
  appendStaffOrderNote,
  markStaffOrderReviewed,
  recordStaffOrderLabelVoided,
  recordStaffPackageVoided,
} from "@/lib/orderStaffMutationAuthority";

export type AdminOrderActionState = { ok: boolean; error?: string };

const ORDER_NOTE_MAX_CHARS = 2_000;
const ORDER_REVIEW_NOTE_MAX_CHARS = 10_000;
const LABEL_VOID_EVIDENCE_MAX_CHARS = 1_000;

class LabelVoidTransitionError extends Error {
  constructor(readonly status: string) {
    super(`Label void transition failed with status: ${status}`);
  }
}

async function requireAdmin() {
  const { userId, sessionId } = await auth();
  if (!userId) throw new Error("Unauthorized");
  const { success } = await safeRateLimit(adminActionRatelimit, userId);
  if (!success) throw new Error("Rate limited");
  const user = await userClerkGate(prisma, userId);
  if (
    !user ||
    user.banned ||
    user.deletedAt ||
    (user.role !== "EMPLOYEE" && user.role !== "ADMIN")
  ) {
    throw new Error("Forbidden");
  }
  const cookieStore = await cookies();
  const pinVerified = await verifyAdminPinCookieValue(
    cookieStore.get(ADMIN_PIN_COOKIE_NAME)?.value,
    userId,
    sessionId,
  );
  if (!pinVerified) throw new Error("Admin PIN required");
  return user;
}

export async function markReviewed(orderId: string, version: unknown, _prevState?: unknown): Promise<AdminOrderActionState> {
  try {
    const admin = await requireAdmin();
    const status = await markStaffOrderReviewed(
      admin.id,
      orderId,
      getOrderStaffReadClient(),
      version,
    );
    if (status === "stale") {
      return {
        ok: false,
        error: "The order changed or this page is out of date. Reload and check the latest notes and payment events before reviewing again.",
      };
    }
    if (status === "unchanged") {
      return {
        ok: false,
        error: "This order may already be reviewed or unavailable. Check for unresolved refund updates or active label-cost reconciliation.",
      };
    }
    revalidatePath(`/admin/orders/${orderId}`);
    revalidatePath("/admin/flagged");
    revalidatePath("/admin/orders");
    return { ok: true };
  } catch (error) {
    const pinExpired = adminPinExpiredActionState(error);
    if (pinExpired) return pinExpired;
    logServerError(error, {
      source: "admin_order_mark_reviewed",
      extra: { orderId },
    });
    return { ok: false, error: "Could not mark this order reviewed." };
  }
}

export async function recordLabelVoided(
  orderId: string,
  _prevState: unknown,
  formData: FormData,
): Promise<AdminOrderActionState> {
  try {
    const admin = await requireAdmin();
    const evidence = staffText(formData, "evidence");
    if (!evidence || codePointLength(evidence) < 10) {
      return { ok: false, error: "Add at least 10 characters of carrier void or reconciliation evidence." };
    }
    if (evidence.length > LABEL_VOID_EVIDENCE_MAX_CHARS) {
      return {
        ok: false,
        error: `Evidence is limited to ${LABEL_VOID_EVIDENCE_MAX_CHARS.toLocaleString("en-US")} characters.`,
      };
    }

    const selected = formData.getAll("packageId");
    if (selected.length && PACKAGE_FULFILLMENT !== true) {
      return { ok: false, error: "Package updates are unavailable. Refresh the order before continuing." };
    }
    const packageId = selected[0];
    if (selected.length && (selected.length !== 1 || typeof packageId !== "string" ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(packageId))) {
      return { ok: false, error: "Choose the package matching the carrier confirmation." };
    }
    const staffClient = getOrderStaffReadClient();
    const result = await staffClient.$transaction(async (tx) => {
      if (typeof packageId === "string") {
        const labelStatus = await recordStaffPackageVoided(admin.id, orderId, packageId, evidence, tx);
        if (labelStatus !== "updated") throw new LabelVoidTransitionError(labelStatus);
        return { noteStatus: "updated", labelStatus };
      }
      const noteStatus = await appendStaffOrderNote(
        admin.id,
        orderId,
        `Carrier label void/reconciliation evidence: ${evidence}`,
        tx,
      );
      if (noteStatus !== "updated") {
        return { noteStatus, labelStatus: null };
      }

      const labelStatus = await recordStaffOrderLabelVoided(admin.id, orderId, tx);
      if (labelStatus !== "updated") {
        // The evidence note and its audit record must not persist unless the
        // label transition succeeds in the same transaction.
        throw new LabelVoidTransitionError(labelStatus);
      }
      return { noteStatus, labelStatus };
    });

    if (result.noteStatus === "missing") return { ok: false, error: "Order not found." };
    if (result.noteStatus === "too_long") {
      return {
        ok: false,
        error: `This order already has too many review notes. Keep total notes under ${ORDER_REVIEW_NOTE_MAX_CHARS.toLocaleString("en-US")} characters.`,
      };
    }
    revalidatePath(`/admin/orders/${orderId}`);
    revalidatePath("/admin/flagged");
    revalidatePath("/admin/orders");
    return { ok: true };
  } catch (error) {
    if (error instanceof LabelVoidTransitionError) {
      if (error.status === "missing") return { ok: false, error: "Order not found." };
      if (error.status === "not_purchased") {
        return { ok: false, error: "This order does not have a purchased Grainline label matching that selection. Refresh and check the package." };
      }
      if (error.status === "active_clawback") {
        return { ok: false, error: "Resolve pending purchases and active label-cost reconciliation before voiding the label status." };
      }
      if (error.status === "too_long") {
        return {
          ok: false,
          error: `This order already has too many review notes. Keep total notes under ${ORDER_REVIEW_NOTE_MAX_CHARS.toLocaleString("en-US")} characters.`,
        };
      }
    }
    const pinExpired = adminPinExpiredActionState(error);
    if (pinExpired) return pinExpired;
    logServerError(error, {
      source: "admin_order_record_label_voided",
      extra: { orderId },
    });
    return { ok: false, error: "Could not record this label as voided." };
  }
}

export async function appendNote(orderId: string, _prevState: unknown, formData: FormData): Promise<AdminOrderActionState> {
  try {
    const admin = await requireAdmin();
    const note = staffText(formData, "note");
    if (!note) return { ok: false, error: "Enter a note before appending." };
    if (note.length > ORDER_NOTE_MAX_CHARS) {
      return { ok: false, error: `Notes are limited to ${ORDER_NOTE_MAX_CHARS.toLocaleString("en-US")} characters per append.` };
    }

    const result = await appendStaffOrderNote(
      admin.id,
      orderId,
      note,
      getOrderStaffReadClient(),
    );

    if (result === "missing") return { ok: false, error: "Order not found." };
    if (result === "too_long") {
      return {
        ok: false,
        error: `This order already has too many review notes. Keep total notes under ${ORDER_REVIEW_NOTE_MAX_CHARS.toLocaleString("en-US")} characters.`,
      };
    }
    revalidatePath(`/admin/orders/${orderId}`);
    return { ok: true };
  } catch (error) {
    const pinExpired = adminPinExpiredActionState(error);
    if (pinExpired) return pinExpired;
    logServerError(error, {
      source: "admin_order_append_note",
      extra: { orderId },
    });
    return { ok: false, error: "Could not append this note." };
  }
}

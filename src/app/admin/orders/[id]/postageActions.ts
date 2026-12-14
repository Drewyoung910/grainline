"use server";

import { revalidatePath } from "next/cache";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";
import { adminActionRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { postageDecision, submitPostageDecision } from "@/lib/postageStaff";

export async function confirmPostage(orderId: string, input: unknown, _previous: string, form: FormData) {
  if (process.env.NODE_ENV !== "test" || process.env.POSTAGE_REHEARSAL !== "1") return "Postage review is disabled.";
  const actor = await requireAdminPageAccess("ADMIN");
  if (!actor || actor.role !== "ADMIN") return "Verify your admin PIN and reload the order.";
  const decision = postageDecision.safeParse(input);
  if (!decision.success || typeof orderId !== "string" || !/^[A-Za-z0-9_-]{1,191}$/.test(orderId)) {
    return "Invalid review. Reload the order.";
  }
  if (!(form instanceof FormData) || form.getAll("confirmed").length !== 1 || form.get("confirmed") !== "yes") {
    return "Check the confirmation box before continuing.";
  }
  try {
    const { success } = await safeRateLimit(adminActionRatelimit, actor.id);
    if (!success) return "Too many attempts. Wait a minute and reload the order.";
    const saved = await submitPostageDecision(getOrderStaffReadClient(), actor.id, orderId, decision.data);
    revalidatePath("/admin/orders/" + orderId);
    revalidatePath("/admin/orders");
    revalidatePath("/admin/flagged");
    if (!saved) return decision.data.action === "close"
      ? "The review changed. Reload the order and check for outstanding holds."
      : "The review changed or the references do not match. Reload the order and check both receipts.";
    return decision.data.action === "close" ? "Postage review closed." : "Receipt acknowledged.";
  } catch {
    return "Could not confirm the result. Reload the order before trying again.";
  }
}

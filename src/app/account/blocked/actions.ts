"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { ensureUserByClerkId } from "@/lib/ensureUser";
import { blockRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { deleteUserBlock } from "@/lib/blockMutationAccess";

export async function unblockUser(
  blockedId: string,
  renderedUserId: string,
  _prevState?: unknown,
  _formData?: FormData,
): Promise<{ ok: boolean; error?: string }> {
  const { userId } = await auth();
  if (!userId) throw new Error("Unauthorized");
  const { success } = await safeRateLimit(blockRatelimit, userId);
  if (!success) {
    return { ok: false, error: "Too many block changes in the last hour. Try again later." };
  }

  const me = await ensureUserByClerkId(userId);
  if (renderedUserId !== me.id) {
    return { ok: false, error: "Your account changed. Refresh before unblocking." };
  }

  await deleteUserBlock(me.id, blockedId);

  revalidatePath("/account/blocked");
  return { ok: true };
}

"use server";

import { Prisma } from "@prisma/client";
import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { requireAdminPageAccess } from "@/lib/adminPageAccess";
import { logAdminActionOrThrow } from "@/lib/audit";
import { withDbUserContext } from "@/lib/dbUserContext";
import { deleteBlogCommentNotificationServiceRows } from "@/lib/notificationServiceAccess";
import { adminActionRatelimit, safeRateLimit } from "@/lib/ratelimit";
import { logServerError } from "@/lib/serverErrorLogger";

/**
 * Staff delete a comment from its report, published or waiting. The pending
 * queue on Admin > Blog keeps its own rule: it never removes a comment another
 * reviewer has already approved.
 */
export async function deleteReportedBlogComment(
  commentId: string,
): Promise<{ ok: boolean; error?: string }> {
  const { userId } = await auth();
  if (!userId) return { ok: false, error: "Sign in again to delete this comment." };
  const { success } = await safeRateLimit(adminActionRatelimit, userId);
  if (!success) return { ok: false, error: "Too many staff actions. Wait a few minutes and try again." };
  const staff = await requireAdminPageAccess();
  if (!staff) return { ok: false, error: "Enter your admin PIN again, then delete this comment." };
  if (typeof commentId !== "string" || !/^[A-Za-z0-9_-]{1,191}$/u.test(commentId)) {
    return { ok: false, error: "That comment isn't available. Refresh the page." };
  }

  try {
    await withDbUserContext(staff.id, async (tx) => {
      const deleted = await tx.blogComment.delete({
        where: { id: commentId },
        select: { id: true, postId: true, authorId: true },
      });
      await deleteBlogCommentNotificationServiceRows(tx, deleted.id);
      await logAdminActionOrThrow({
        client: tx,
        adminId: staff.id,
        action: "DELETE_BLOG_COMMENT",
        targetType: "BLOG_COMMENT",
        targetId: deleted.id,
        metadata: { postId: deleted.postId, authorId: deleted.authorId },
      });
    });
  } catch (error) {
    // Another staff member got there first. Show the current state.
    const alreadyGone = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025";
    if (!alreadyGone) {
      logServerError(error, { source: "admin_report_comment_delete", extra: { commentId } });
      return { ok: false, error: "The comment wasn't deleted. Try again." };
    }
  }
  revalidatePath("/admin/reports");
  return { ok: true };
}

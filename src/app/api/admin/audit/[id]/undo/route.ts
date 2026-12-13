import { auth } from '@clerk/nextjs/server'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/db'
import { userClerkGate } from '@/lib/userIdentityAccess'
import { undoAdminAction } from '@/lib/audit'
import { adminActionRatelimit, rateLimitResponse, safeRateLimit } from '@/lib/ratelimit'
import {
  isInvalidJsonBodyError,
  isRequestBodyTooLargeError,
  readBoundedJson,
} from '@/lib/requestBody'
import { logServerError } from '@/lib/serverErrorLogger'
import { privateJson, privateResponse } from '@/lib/privateResponse'
import { HTTP_STATUS } from '@/lib/httpStatus'
import { requireStaffAdminPinForApi } from '@/lib/adminPinApi'
import { z } from 'zod'

const UndoSchema = z.object({
  reason: z.string().min(1).max(500),
})
const ADMIN_AUDIT_UNDO_BODY_MAX_BYTES = 16 * 1024

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, sessionId } = await auth()
  if (!userId) return privateJson({ error: 'Unauthorized' }, { status: HTTP_STATUS.UNAUTHORIZED })
  const admin = await userClerkGate(prisma, userId)
  if (!admin || admin.banned || admin.deletedAt || admin.role !== 'ADMIN') return privateJson({ error: 'Forbidden' }, { status: HTTP_STATUS.FORBIDDEN })
  const pinResponse = await requireStaffAdminPinForApi(request, userId, sessionId)
  if (pinResponse) return pinResponse
  const { success, reset } = await safeRateLimit(adminActionRatelimit, userId)
  if (!success) return privateResponse(rateLimitResponse(reset, 'Too many admin actions.'))
  const { id } = await params
  let body
  try {
    body = UndoSchema.parse(await readBoundedJson(request, ADMIN_AUDIT_UNDO_BODY_MAX_BYTES))
  } catch (e) {
    if (isRequestBodyTooLargeError(e)) {
      return privateJson({ error: 'Request body too large' }, { status: HTTP_STATUS.PAYLOAD_TOO_LARGE })
    }
    if (isInvalidJsonBodyError(e)) {
      return privateJson({ error: 'Invalid JSON' }, { status: HTTP_STATUS.BAD_REQUEST })
    }
    if (e instanceof z.ZodError) {
      return privateJson({ error: 'Invalid input', details: e.issues }, { status: HTTP_STATUS.BAD_REQUEST })
    }
    throw e
  }
  const { reason } = body
  try {
    await undoAdminAction({ logId: id, adminId: admin.id, reason })
    return privateJson({ ok: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Action could not be undone'
    if (message === 'A newer account action took precedence. Refresh before retrying.') {
      return privateJson({ error: message }, { status: HTTP_STATUS.CONFLICT })
    }
    if (message === 'Database undo succeeded. Clerk synchronization is queued for retry.' ||
        message === 'Database undo succeeded. Clerk synchronization is unconfirmed. Ask an operator to review it.') {
      return privateJson({ error: message, undoApplied: true }, { status: HTTP_STATUS.SERVICE_UNAVAILABLE })
    }
    const safeMessages = new Set([
      'Action not found',
      'Already undone',
      'Already undone (concurrent request)',
      'Undo window expired (24 hours)',
      'Admins cannot undo their own actions',
      'Cannot automatically undo this ban because its audit metadata is incomplete. Use the manual unban workflow.',
      'User ban state changed before undo could be applied',
      'Seller profile changed before undo could be applied',
      'Listing changed before undo could be applied',
      'This person deleted their account and it is waiting for cleanup, so it cannot be unbanned.',
      'Clerk could not be reached, so nothing was changed. Try again.',
      'Cannot retry Clerk unban because the account is currently banned',
    ])
    const safeMessage = safeMessages.has(message) || message.endsWith('cannot be undone')
      ? message
      : 'This action cannot be undone.'
    if (safeMessage === 'This action cannot be undone.') {
      logServerError(error, { source: 'admin_audit_undo_route', extra: { auditLogId: id, adminId: admin.id } })
    }
    return privateJson({ error: safeMessage }, { status: HTTP_STATUS.BAD_REQUEST })
  }
}

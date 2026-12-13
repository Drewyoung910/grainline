import * as Sentry from "@sentry/nextjs";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";
import { Prisma } from "@prisma/client";
import { banClerkUserAndRevokeSessions, unbanClerkUser } from "@/lib/clerkUserLifecycle";
import { sanitizeEmailOutboxError } from "@/lib/emailOutboxSanitize";
import { getOrderStaffReadClient } from "@/lib/orderStaffReadDb";

type QueryClient = Pick<Prisma.TransactionClient, "$queryRaw">;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const USER_ID_PATTERN = /^[A-Za-z0-9._:-]{1,191}$/u;

export type UserClerkLifecycleClaim = Readonly<{
  userId: string;
  clerkId: string;
  desiredBanned: boolean;
  desiredGeneration: bigint;
  sourceAuditLogId: string | null;
  attemptCount: number;
  claimToken: string;
}>;

export type UserClerkLifecycleClaimResult =
  | Readonly<{ action: "process"; claim: UserClerkLifecycleClaim }>
  | Readonly<{ action: "done"; desiredGeneration: bigint }>
  | Readonly<{ action: "missing" | "unavailable" }>;

function validId(value: unknown): value is string {
  return typeof value === "string" && USER_ID_PATTERN.test(value);
}

export function isDefinitiveUserClerkLifecycleProviderRejection(
  error: unknown,
) {
  if (!isClerkAPIResponseError(error)
    || typeof error !== "object"
    || error === null
    || !("status" in error)
    || typeof error.status !== "number") {
    return false;
  }
  return error.status >= 400
    && error.status < 500
    && error.status !== 408;
}

export async function enqueueUserClerkLifecycleSync(
  client: QueryClient,
  input: {
    actorId: string;
    targetId: string;
    sourceAuditLogId: string;
    desiredBanned: boolean;
  },
) {
  const rows = await client.$queryRaw<Array<{ generation: unknown }>>(Prisma.sql`
    SELECT public.grainline_user_clerk_lifecycle_enqueue(
      ${input.actorId}::text,
      ${input.targetId}::text,
      ${input.sourceAuditLogId}::text,
      ${input.desiredBanned}::boolean
    ) AS generation
  `);
  const generation = rows[0]?.generation;
  if (rows.length !== 1 || typeof generation !== "bigint" || generation < 1n) {
    throw new TypeError("User Clerk lifecycle enqueue returned an invalid generation");
  }
  return generation;
}

// The authority validates both the initiating admin and current target state,
// then records a sync request and enqueues its generation atomically.
export async function enqueueUnbanConvergence(
  client: QueryClient,
  input: { actorId: string; targetId: string },
) {
  if (!validId(input.actorId) || !validId(input.targetId) || input.actorId === input.targetId) {
    throw new RangeError("User Clerk lifecycle unban convergence input is invalid");
  }
  const rows = await client.$queryRaw<Array<{ generation: unknown }>>(Prisma.sql`
    SELECT public.grainline_user_clerk_lifecycle_unban_convergence_enqueue(
      ${input.actorId}::text,
      ${input.targetId}::text
    ) AS generation
  `);
  const generation = rows[0]?.generation;
  if (rows.length !== 1 || typeof generation !== "bigint" || generation < 1n) {
    throw new TypeError("User Clerk lifecycle convergence returned an invalid generation");
  }
  return generation;
}

export async function enqueueBanRepairUserClerkLifecycleSync(
  input: { sourceAuditLogId: string; targetId: string },
  client: QueryClient = getOrderStaffReadClient(),
) {
  if (!validId(input.sourceAuditLogId) || !validId(input.targetId)) {
    throw new RangeError("User Clerk lifecycle repair enqueue input is invalid");
  }
  const rows = await client.$queryRaw<Array<{ generation: unknown }>>(Prisma.sql`
    SELECT public.grainline_user_clerk_lifecycle_repair_enqueue(
      ${input.sourceAuditLogId}::text,
      ${input.targetId}::text
    ) AS generation
  `);
  const generation = rows[0]?.generation;
  if (rows.length !== 1 || typeof generation !== "bigint" || generation < 1n) {
    throw new TypeError("User Clerk lifecycle repair enqueue returned an invalid generation");
  }
  return generation;
}

export async function userClerkLifecycleHealthSummary(
  staleBefore: Date,
  client: QueryClient = getOrderStaffReadClient(),
) {
  if (!(staleBefore instanceof Date) || !Number.isFinite(staleBefore.getTime())) {
    throw new RangeError("User Clerk lifecycle health cutoff is invalid");
  }
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT * FROM public.grainline_user_clerk_lifecycle_health(
      ${staleBefore}::timestamp
    )
  `);
  const row = rows[0];
  if (
    rows.length !== 1
    || !row
    || typeof row.staleClaimCount !== "number"
    || !Number.isSafeInteger(row.staleClaimCount)
    || row.staleClaimCount < 0
    || typeof row.overdueRetryCount !== "number"
    || !Number.isSafeInteger(row.overdueRetryCount)
    || row.overdueRetryCount < 0
  ) {
    throw new TypeError("User Clerk lifecycle health returned an invalid result");
  }
  return Object.freeze({
    staleClaimCount: row.staleClaimCount,
    overdueRetryCount: row.overdueRetryCount,
    issueCount: row.staleClaimCount + row.overdueRetryCount,
  });
}

export async function claimUserClerkLifecycleSync(
  targetUserId: string | null = null,
  client: QueryClient = getOrderStaffReadClient(),
): Promise<UserClerkLifecycleClaimResult> {
  const rows = await client.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT * FROM public.grainline_user_clerk_lifecycle_claim(
      ${targetUserId}::text
    )
  `);
  const row = rows[0];
  if (rows.length !== 1 || !row || typeof row.action !== "string") {
    throw new TypeError("User Clerk lifecycle claim returned an invalid result");
  }
  if (row.action !== "process") {
    if (row.action === "done") {
      if (typeof row.desiredGeneration !== "bigint" || row.desiredGeneration < 1n) {
        throw new TypeError("Completed lifecycle claim has no valid generation");
      }
      return Object.freeze({ action: "done" as const, desiredGeneration: row.desiredGeneration });
    }
    if (!new Set(["missing", "unavailable"]).has(row.action)) {
      throw new TypeError("User Clerk lifecycle claim returned an unknown action");
    }
    return Object.freeze({
      action: row.action as "missing" | "unavailable",
    });
  }
  if (
    !validId(row.userId)
    || !validId(row.clerkId)
    || typeof row.desiredBanned !== "boolean"
    || typeof row.desiredGeneration !== "bigint"
    || row.desiredGeneration < 1n
    || (row.sourceAuditLogId !== null && !validId(row.sourceAuditLogId))
    || typeof row.attemptCount !== "number"
    || !Number.isSafeInteger(row.attemptCount)
    || row.attemptCount < 1
    || typeof row.claimToken !== "string"
    || !UUID_PATTERN.test(row.claimToken)
  ) {
    throw new TypeError("User Clerk lifecycle claim returned an invalid payload");
  }
  return Object.freeze({
    action: "process" as const,
    claim: Object.freeze({
      userId: row.userId,
      clerkId: row.clerkId,
      desiredBanned: row.desiredBanned,
      desiredGeneration: row.desiredGeneration,
      sourceAuditLogId: row.sourceAuditLogId,
      attemptCount: row.attemptCount,
      claimToken: row.claimToken,
    }),
  });
}

export async function completeUserClerkLifecycleSync(
  claim: UserClerkLifecycleClaim,
  client: QueryClient = getOrderStaffReadClient(),
) {
  const rows = await client.$queryRaw<Array<{ result: unknown }>>(Prisma.sql`
    SELECT public.grainline_user_clerk_lifecycle_complete(
      ${claim.userId}::text,
      ${claim.desiredGeneration}::bigint,
      ${claim.claimToken}::uuid
    ) AS result
  `);
  const result = rows[0]?.result;
  if (
    rows.length !== 1
    || !new Set(["completed", "superseded", "missing"]).has(String(result))
  ) {
    throw new TypeError("User Clerk lifecycle completion returned an invalid result");
  }
  return String(result) as "completed" | "superseded" | "missing";
}

export async function failUserClerkLifecycleSync(
  claim: UserClerkLifecycleClaim,
  error: unknown,
  client: QueryClient = getOrderStaffReadClient(),
) {
  const sanitizedError = sanitizeEmailOutboxError(error).slice(0, 1000) || "Clerk lifecycle sync failed";
  const rows = await client.$queryRaw<Array<{ result: unknown }>>(Prisma.sql`
    SELECT public.grainline_user_clerk_lifecycle_fail(
      ${claim.userId}::text,
      ${claim.desiredGeneration}::bigint,
      ${claim.claimToken}::uuid,
      ${sanitizedError}::text
    ) AS result
  `);
  const result = rows[0]?.result;
  if (
    rows.length !== 1
    || !new Set(["failed", "superseded", "missing"]).has(String(result))
  ) {
    throw new TypeError("User Clerk lifecycle failure returned an invalid result");
  }
  return String(result) as "failed" | "superseded" | "missing";
}

export async function processUserClerkLifecycleSyncBatch(
  { take = 20, targetUserId = null, expectedGeneration }: {
    take?: number;
    targetUserId?: string | null;
    expectedGeneration?: bigint;
  } = {},
) {
  if (!Number.isSafeInteger(take) || take < 1 || take > 100) {
    throw new RangeError("User Clerk lifecycle batch size is invalid");
  }
  if (targetUserId !== null && !validId(targetUserId)) {
    throw new RangeError("User Clerk lifecycle target is invalid");
  }

  if (expectedGeneration !== undefined && (take !== 1 || !targetUserId
    || typeof expectedGeneration !== "bigint" || expectedGeneration < 1n)) {
    throw new RangeError("Expected generation requires one targeted sync");
  }

  let checked = 0;
  let completed = 0;
  let superseded = 0;
  let failed = 0;
  let consecutiveUnconfirmed = 0;
  let idleAction: "done" | "missing" | "unavailable" | null = null;

  while (checked < take) {
    const result = await claimUserClerkLifecycleSync(targetUserId);
    if (result.action !== "process") {
      if (result.action === "done" && expectedGeneration !== undefined
        && result.desiredGeneration !== expectedGeneration) {
        superseded += 1;
        break;
      }
      idleAction = result.action;
      break;
    }
    checked += 1;
    const claim = result.claim;
    // Finish any claim we acquired. Only credit the requesting action if
    // this was the generation it enqueued, including a concurrent drain.
    const matchesRequest = expectedGeneration === undefined || expectedGeneration === claim.desiredGeneration;
    let providerCompleted = false;
    try {
      if (claim.desiredBanned) {
        await banClerkUserAndRevokeSessions(claim.clerkId);
      } else {
        await unbanClerkUser(claim.clerkId);
      }
      providerCompleted = true;
      const completion = await completeUserClerkLifecycleSync(claim);
      consecutiveUnconfirmed = 0;
      if (!matchesRequest || completion === "superseded") superseded += 1;
      else if (completion === "completed") completed += 1;
      else {
        failed += 1;
        idleAction = "missing";
        if (targetUserId !== null) break;
      }
    } catch (error) {
      const definitiveRejection =
        !providerCompleted && isDefinitiveUserClerkLifecycleProviderRejection(error);
      Sentry.captureException(error, {
        tags: { source: "user_clerk_lifecycle_sync" },
        extra: {
          userId: claim.userId,
          desiredBanned: claim.desiredBanned,
          desiredGeneration: claim.desiredGeneration.toString(),
          sourceAuditLogId: claim.sourceAuditLogId,
          attemptCount: claim.attemptCount,
          claimHeldForReview: !definitiveRejection,
        },
      });
      // A network error, provider 5xx or database completion error is
      // ambiguous: the Clerk mutation may still land after this invocation
      // returns. Keep the exact claim held so an opposing generation cannot
      // run until an operator proves the original invocation dead. A Clerk
      // 4xx is a completed rejection and may safely use bounded retry.
      if (!definitiveRejection) {
        if (matchesRequest) failed += 1;
        else superseded += 1;
        idleAction = "unavailable";
        // A held token excludes this user from the next claim. Allow one
        // unrelated account through, but limit new holds during an outage.
        consecutiveUnconfirmed += 1;
        if (targetUserId !== null || consecutiveUnconfirmed >= 2) break;
        continue;
      }
      consecutiveUnconfirmed = 0;
      try {
        const failure = await failUserClerkLifecycleSync(claim, error);
        if (!matchesRequest || failure === "superseded") superseded += 1;
        else {
          failed += 1;
          if (failure === "missing") idleAction = "missing";
        }
      } catch (writeError) {
        // The retry schedule itself may not have committed. Never issue
        // another provider call based on a failed acknowledgement.
        Sentry.captureException(writeError, {
          tags: { source: "user_clerk_lifecycle_retry_write" },
          extra: { userId: claim.userId, claimHeldForReview: true },
        });
        if (matchesRequest) failed += 1;
        else superseded += 1;
        idleAction = "unavailable";
        break;
      }
    }
  }

  return Object.freeze({ checked, completed, superseded, failed, idleAction });
}

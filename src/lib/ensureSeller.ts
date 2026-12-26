// src/lib/ensureSeller.ts
import { randomUUID } from "node:crypto";
import { auth, currentUser, clerkClient } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { AccountAccessError, ensureUserByClerkId } from "@/lib/ensureUser";
import { userAccountByClerkId, userClerkGate } from "@/lib/userIdentityAccess";
import { sellerOwnerBootstrap, sellerOwnerCore } from "@/lib/sellerProfileOwnerAccess";
import {
  normalizeDisplayNameForLookup,
  sanitizeUserName,
} from "@/lib/sanitize";

// A stale form must never bootstrap a shop on a different account.
// The expected ID is a precondition only. The owner read uses session identity.
export async function existingSellerForEdit(clerkId: string, expected: unknown) {
  if (typeof expected !== "string" || !expected) return null;
  const actor = await userClerkGate(prisma, clerkId);
  if (!actor || actor.banned || actor.deletedAt) return null;
  const shop = await sellerOwnerCore(actor.id);
  if (shop?.sellerProfileId !== expected) return null;
  return {
    id: shop.sellerProfileId,
    userId: actor.id,
    vacationMode: shop.vacationMode,
    displayName: shop.displayName,
    chargesEnabled: shop.chargesEnabled,
  };
}

export async function ensureSeller() {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  return ensureSellerForAuthenticatedClerkId(userId);
}

// Call only with the current request's auth().userId, never a form or route value.
// Profile actions already authenticated and rate-limited this session.
export async function ensureSellerForAuthenticatedClerkId(userId: string) {
  // 1) Ensure we have a local User row
  let me = await userAccountByClerkId(prisma, userId);

  if (!me) {
    // Use currentUser first (cheap), fall back to clerkClient
    const cu = await currentUser();
    const u = cu ?? (await (await clerkClient()).users.getUser(userId));

    const primaryEmail = u?.emailAddresses?.find(
      (e) => e.id === u.primaryEmailAddressId,
    )?.emailAddress;
    const name = u?.fullName ?? null;
    const imageUrl = u?.imageUrl ?? null;

    me = await ensureUserByClerkId(userId, {
      name,
      imageUrl,
      ...(primaryEmail ? { email: primaryEmail } : {}),
    });
  }
  if (me.deletedAt) {
    throw new AccountAccessError(
      "This account has been deleted. Contact support@thegrainline.com",
      "ACCOUNT_DELETED",
    );
  }
  if (me.banned) {
    throw new AccountAccessError(
      "Your account has been suspended. Contact support@thegrainline.com",
      "ACCOUNT_SUSPENDED",
    );
  }

  // 2) Atomically load or create the SellerProfile row.
  const displayName = sanitizeUserName(me.name ?? "") || "Maker";
  const seller = await sellerOwnerBootstrap(me.id, {
    proposedSellerProfileId: randomUUID(),
    displayName,
    displayNameNormalized: normalizeDisplayNameForLookup(displayName),
  });

  return { me, seller };
}

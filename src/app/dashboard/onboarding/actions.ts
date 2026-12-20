"use server";

import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { normalizeDisplayNameForLookup, sanitizeText, sanitizeUserName, truncateText } from "@/lib/sanitize";
import { verifyFirstPartyMediaUrlForPersistence } from "@/lib/uploadPersistenceVerification";
import { syncSellerProfileDirectUploadReferences } from "@/lib/directUploadLifecycle";
import { IMAGE_UPLOAD_TYPES } from "@/lib/uploadRules";
import { cleanSellerProfileRichText, SELLER_PROFILE_TEXT_LIMITS } from "@/lib/sellerProfileText";
import { safeRateLimit, sellerProfileRatelimit } from "@/lib/ratelimit";
import { logServerError } from "@/lib/serverErrorLogger";
import { containsSlur, SHOP_TEXT_SLUR_MESSAGE } from "@/lib/profanity";
import { userAccountByClerkId } from "@/lib/userIdentityAccess";
import {
  advanceSellerOwnerOnboardingStep,
  completeSellerOwnerOnboarding,
  sellerOwnerOnboardingMutationState,
  sellerOwnerShopSettingsStateInContext,
  updateSellerOwnerOnboardingStepOne,
  updateSellerOwnerOnboardingStepTwo,
} from "@/lib/sellerOwnerPrivateAccess";
import { sellerDeliveryReady } from "@/lib/sellerDeliveryReadiness";
import { withDbUserContext, withSerializableDbUserContext } from "@/lib/dbUserContext";

type ActionResult = { ok: true } | { ok: false; error: string };

const SELLER_PROFILE_RATE_LIMITED = "SELLER_PROFILE_RATE_LIMITED";
const ONBOARDING_CHANGED = "ONBOARDING_CHANGED";

function actionError(error: unknown): ActionResult {
  if (error instanceof Error && error.message === SELLER_PROFILE_RATE_LIMITED) {
    return { ok: false, error: "Too many profile updates. Try again shortly." };
  }
  if (error instanceof Error && error.message === "SHOP_CHANGED") {
    return { ok: false, error: "Your shop changed. Reload this page before continuing." };
  }
  if (error instanceof Error && error.message === ONBOARDING_CHANGED) {
    return { ok: false, error: "Onboarding changed in another tab. Refresh and try again." };
  }
  logServerError(error, { source: "seller_onboarding_action" });
  return { ok: false, error: "We couldn't save that step. Please try again." };
}

async function getSeller(expectedSellerId: string): Promise<{
  id: string;
  userId: string;
  onboardingStep: number;
  chargesEnabled: boolean;
  listingCount: number;
  clerkUserId: string;
}> {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  const { success } = await safeRateLimit(sellerProfileRatelimit, userId);
  if (!success) throw new Error(SELLER_PROFILE_RATE_LIMITED);

  const me = await userAccountByClerkId(prisma, userId);
  if (!me) throw new Error("No seller profile");
  if (me.banned || me.deletedAt) throw new Error("Account suspended");

  const seller = await sellerOwnerOnboardingMutationState(me.id);
  if (!seller) throw new Error("No seller profile");
  // Always derive authority from the session. A form in another tab can
  // belong to a previous sign-in even when the new owner has a valid shop.
  if (seller.id !== expectedSellerId) throw new Error("SHOP_CHANGED");
  return {
    id: seller.id,
    userId: seller.userId,
    onboardingStep: seller.onboardingStep,
    chargesEnabled: seller.chargesEnabled,
    listingCount: seller._count.listings,
    clerkUserId: userId,
  };
}

export async function saveStep1(formData: FormData, expectedSellerId: string): Promise<ActionResult> {
  try {
    const seller = await getSeller(expectedSellerId);
    const displayName = sanitizeUserName(String(formData.get("displayName") || ""));
    const bio = cleanSellerProfileRichText(formData.get("bio"), SELLER_PROFILE_TEXT_LIMITS.bio);
    const taglineRaw = truncateText(String(formData.get("tagline") || "").trim(), 100);
    const tagline = taglineRaw ? sanitizeText(taglineRaw) : null;
    if (containsSlur([displayName, bio, tagline].join("\n"))) {
      return { ok: false, error: SHOP_TEXT_SLUR_MESSAGE };
    }
    const avatarImageUrl = String(formData.get("avatarImageUrl") || "").trim() || null;
    if (avatarImageUrl) {
      const verification = await verifyFirstPartyMediaUrlForPersistence({
        url: avatarImageUrl,
        allowedEndpoints: ["galleryImage"],
        clerkUserId: seller.clerkUserId,
        accountUserId: seller.userId,
        allowedContentTypes: IMAGE_UPLOAD_TYPES,
      });
      if (!verification.ok) {
        return { ok: false, error: "Use an uploaded Grainline image for your profile photo." };
      }
    }

    await withDbUserContext(seller.userId, async (tx) => {
      const locked = await advanceSellerOwnerOnboardingStep(tx, {
        sellerProfileId: seller.id,
        userId: seller.userId,
        expectedStep: seller.onboardingStep,
        nextStep: seller.onboardingStep,
      });
      if (locked.count === 0) throw new Error(ONBOARDING_CHANGED);
      await updateSellerOwnerOnboardingStepOne(tx, {
        sellerProfileId: seller.id,
        userId: seller.userId,
        ...(displayName
          ? {
              displayName,
              displayNameNormalized: normalizeDisplayNameForLookup(displayName),
            }
          : {}),
        bio,
        tagline,
        avatarImageUrl,
      });
      if (avatarImageUrl) {
        await syncSellerProfileDirectUploadReferences({
          client: tx,
          userId: seller.userId,
          sellerProfileId: seller.id,
          requireAllTracked: true,
        });
      }
      if (seller.onboardingStep > 2) {
        const restored = await advanceSellerOwnerOnboardingStep(tx, {
          sellerProfileId: seller.id,
          userId: seller.userId,
          expectedStep: 2,
          nextStep: seller.onboardingStep,
        });
        if (restored.count === 0) throw new Error(ONBOARDING_CHANGED);
      }
    });
    revalidatePath("/dashboard/onboarding");
    return { ok: true };
  } catch (error) {
    return actionError(error);
  }
}

export async function saveStep2(formData: FormData, expectedSellerId: string): Promise<ActionResult> {
  try {
    const seller = await getSeller(expectedSellerId);
    if (seller.onboardingStep < 2) {
      return { ok: false, error: "Complete the shop-profile step before continuing." };
    }
    const yearsRaw = formData.get("yearsInBusiness");
    const yearsNum = yearsRaw ? parseInt(String(yearsRaw), 10) : NaN;
    const yearsInBusiness = !Number.isNaN(yearsNum) ? Math.max(0, Math.min(100, yearsNum)) : null;
    const city = truncateText(sanitizeText(String(formData.get("city") || "").trim()), 100) || null;
    const state = truncateText(sanitizeText(String(formData.get("state") || "").trim()), 100) || null;
    const returnPolicy = cleanSellerProfileRichText(formData.get("returnPolicy"), SELLER_PROFILE_TEXT_LIMITS.policy);
    const shippingPolicy = cleanSellerProfileRichText(formData.get("shippingPolicy"), SELLER_PROFILE_TEXT_LIMITS.policy);
    const acceptsCustomOrders = formData.get("acceptsCustomOrders") === "on";
    if (containsSlur([city, state, returnPolicy, shippingPolicy].join("\n"))) {
      return { ok: false, error: SHOP_TEXT_SLUR_MESSAGE };
    }

    await withDbUserContext(seller.userId, async (tx) => {
      const locked = await advanceSellerOwnerOnboardingStep(tx, {
        sellerProfileId: seller.id,
        userId: seller.userId,
        expectedStep: seller.onboardingStep,
        nextStep: seller.onboardingStep,
      });
      if (locked.count === 0) throw new Error(ONBOARDING_CHANGED);
      await updateSellerOwnerOnboardingStepTwo(tx, {
        sellerProfileId: seller.id,
        userId: seller.userId,
        yearsInBusiness,
        city,
        state,
        returnPolicy,
        shippingPolicy,
        acceptsCustomOrders,
      });
      if (seller.onboardingStep > 3) {
        const restored = await advanceSellerOwnerOnboardingStep(tx, {
          sellerProfileId: seller.id,
          userId: seller.userId,
          expectedStep: 3,
          nextStep: seller.onboardingStep,
        });
        if (restored.count === 0) throw new Error(ONBOARDING_CHANGED);
      }
    });
    revalidatePath("/dashboard/onboarding");
    return { ok: true };
  } catch (error) {
    return actionError(error);
  }
}

export async function advanceStep(targetStep: number, expectedSellerId: string): Promise<ActionResult> {
  try {
    const seller = await getSeller(expectedSellerId);
    if (
      !Number.isInteger(targetStep)
      || targetStep < 1
      || targetStep > 5
      || targetStep > seller.onboardingStep + 1
    ) {
      return { ok: false, error: "Complete the current onboarding step first." };
    }
    // Backward movement is local navigation. Persisting it would replace the
    // seller's later resume point when an earlier step is revisited.
    if (targetStep <= seller.onboardingStep) return { ok: true };
    const result = await advanceSellerOwnerOnboardingStep(prisma, {
      sellerProfileId: seller.id,
      userId: seller.userId,
      expectedStep: seller.onboardingStep,
      nextStep: targetStep,
    });
    if (result.count === 0) {
      return { ok: false, error: "Onboarding changed in another tab. Refresh and try again." };
    }
    revalidatePath("/dashboard/onboarding");
    return { ok: true };
  } catch (error) {
    return actionError(error);
  }
}

export async function completeOnboarding(expectedSellerId: string): Promise<ActionResult> {
  try {
    const seller = await getSeller(expectedSellerId);
    if (seller.onboardingStep < 5) {
      return { ok: false, error: "Finish the current step before completing setup." };
    }
    if (!seller.chargesEnabled) {
      return { ok: false, error: "Connect Stripe before completing onboarding." };
    }
    if (seller.listingCount < 1) {
      return { ok: false, error: "Create your first listing before completing onboarding." };
    }
    const completion = await withSerializableDbUserContext(seller.userId, async (tx) => {
      // Keep the readiness read and completion write in one serializable
      // transaction. A concurrent settings writer then forces a retry instead
      // of letting a stale delivery method authorize completion.
      const settings = await sellerOwnerShopSettingsStateInContext(
        tx,
        seller.id,
        seller.userId,
      );
      if (!settings || !sellerDeliveryReady(settings)) {
        return { deliveryReady: false, completed: false };
      }
      const completed = await completeSellerOwnerOnboarding(tx, {
        sellerProfileId: seller.id,
        userId: seller.userId,
      });
      return { deliveryReady: true, completed };
    });
    if (!completion.deliveryReady) {
      return { ok: false, error: "Check your delivery settings before finishing setup." };
    }
    if (!completion.completed) {
      return {
        ok: false,
        error: "Refresh and check your payment connection, listing and delivery options before finishing setup.",
      };
    }
  } catch (error) {
    return actionError(error);
  }
  redirect("/dashboard");
}

// src/app/dashboard/seller/page.tsx
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { ensureSeller } from "@/lib/ensureSeller";
import { revalidatePath } from "next/cache";
import SellerLocationSection from "@/components/SellerLocationSection";
import VacationModeForm from "./VacationModeForm";
import BroadcastComposer from "@/components/BroadcastComposer";
import SellerShipFromAddressFields from "@/components/SellerShipFromAddressFields";
import ActionForm, { SubmitButton } from "@/components/ActionForm";
import ScrollFadeRow from "@/components/ScrollFadeRow";
import SegmentedControl from "@/components/SegmentedControl";
import type { Metadata } from "next";

export const metadata: Metadata = { robots: { index: false, follow: false } };
import StripeLoginButton from "./StripeLoginButton";
import StripeConnectButton from "./StripeConnectButton";
import { NotificationToggle } from "@/components/NotificationToggle";
import { isAlwaysOnInAppPreferenceKey, normalizeNotificationPreferences, type NotificationPreferenceKey } from "@/lib/notificationPreferenceKeys";
import { sanitizeText } from "@/lib/sanitize";
import { containsSlur, SHOP_TEXT_SLUR_MESSAGE } from "@/lib/profanity";
import {
  isE164Phone,
  sanitizeAddressField,
  sanitizeAddressName,
  sanitizeOptionalAddressField,
  sanitizeOptionalE164Phone,
} from "@/lib/addressFields";
import { accountAccessPageRedirectPath, ensureUser } from "@/lib/ensureUser";
import { publicSellerShopPath } from "@/lib/publicPaths";
import { safeRateLimit, sellerProfileRatelimit } from "@/lib/ratelimit";
import { revalidateFooterMetrosCache } from "@/lib/footerMetros";
import { logServerError } from "@/lib/serverErrorLogger";
import { ChevronRight } from "@/components/icons";
import { mirrorStripeChargesEnabled } from "@/lib/stripeWebhookMirror";
import { latestSellerPayoutFailure } from "@/lib/sellerPayoutEventAuthority";
import { userOwnerNotificationPreferences } from "@/lib/userRelationshipAccess";
import {
  sellerOwnerShopSettingsState,
  updateSellerOwnerMetroAssignment,
  updateSellerOwnerShopSettings,
} from "@/lib/sellerOwnerPrivateAccess";
import {
  parseOptionalMoneyField,
  parseSellerLocationInput,
  sellerShopSettingsDatabaseErrorMessage,
  validateSellerShippingInput,
} from "@/lib/sellerShopSettingsInput";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import { withDbUserContext } from "@/lib/dbUserContext";
import { sellerOwnerFollowerCount } from "@/lib/sellerFollowAccess";
import { listingOwnerCounts } from "@/lib/listingOwnerAccess";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";
import Link from "next/link";

const MAX_SELLER_SHIPPING_MONEY_CENTS = 500_000; // $5,000
const MAX_DEFAULT_PACKAGE_DIMENSION_IN = 240;
const MAX_DEFAULT_PACKAGE_WEIGHT_LB = 500;
type SellerSettingsSection = "operations" | "shipping" | "notifications" | "updates";

const inputClass =
  "w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm";
const checkboxClass =
  "h-4 w-4 rounded border-neutral-300 text-neutral-900 accent-[#2C1F1A] focus:ring-neutral-300";

function shortText(v: unknown, maxLength: number) {
  const s = typeof v === "string" ? sanitizeText(v).slice(0, maxLength).trim() : "";
  return s || null;
}
function toBoundedNonNegativeFloat(v: unknown, max: number) {
  const raw = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  // Accept ".5" as well as "0.5".
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) return null;
  const n = Number(raw);
  if (n == null) return null;
  if (n < 0 || n > max) return null;
  return n;
}

async function updateSellerProfile(_prevState: unknown, formData: FormData) {
  "use server";

  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/seller");
  const { success } = await safeRateLimit(sellerProfileRatelimit, userId);
  if (!success) return { ok: false, error: "Too many shop settings updates. Try again shortly." };

  const { seller } = await ensureSeller();

  const city = shortText(formData.get("city"), 100);
  const state = shortText(formData.get("state"), 50);
  if (containsSlur(`${city}\n${state}`)) return { ok: false, error: SHOP_TEXT_SLUR_MESSAGE };

  // Location (for pickup map)
  const publicMapOptIn = String(formData.get("publicMapOptIn") ?? "") === "on";
  const publicMapExactConsent =
    String(formData.get("publicMapExactConsent") ?? "") === "on";
  const locationResult = parseSellerLocationInput({
    lat: formData.get("lat"),
    lng: formData.get("lng"),
    radiusMeters: formData.get("radiusMeters"),
    publicMapOptIn,
    publicMapExactConsent,
    publicMapExactConsentVersion: formData.get("publicMapExactConsentVersion"),
    publicMapExactConsentLat: formData.get("publicMapExactConsentLat"),
    publicMapExactConsentLng: formData.get("publicMapExactConsentLng"),
  });
  if (!locationResult.ok) return locationResult;
  const location = locationResult.value;

  // Shipping/tax in dollars
  const flatRateResult = parseOptionalMoneyField(
    formData.get("shippingFlatRate"),
    "Flat shipping rate",
    MAX_SELLER_SHIPPING_MONEY_CENTS,
  );
  if (!flatRateResult.ok) return flatRateResult;
  const shippingFlatRateCents = flatRateResult.value;
  const freeShippingResult = parseOptionalMoneyField(
    formData.get("freeShippingOver"),
    "Free shipping over",
    MAX_SELLER_SHIPPING_MONEY_CENTS,
  );
  if (!freeShippingResult.ok) return freeShippingResult;
  const freeShippingOverCents = freeShippingResult.value;
  const allowLocalPickup = String(formData.get("allowLocalPickup") ?? "") === "on";
  const useCalculatedShipping = String(formData.get("useCalculatedShipping") ?? "") === "on";

  // Ship-from address
  const rawShipFromName = formData.get("shipFromName");
  const rawShipFromLine1 = formData.get("shipFromLine1");
  const rawShipFromLine2 = formData.get("shipFromLine2");
  const rawShipFromCity = formData.get("shipFromCity");
  const rawShipFromState = formData.get("shipFromState");
  const rawShipFromPostal = formData.get("shipFromPostal");
  const rawShipFromCountry = formData.get("shipFromCountry");
  const rawShipFromPhone = formData.get("shipFromPhone");
  const shipFromName = typeof rawShipFromName === "string" ? sanitizeAddressName(rawShipFromName, 100) || null : null;
  const shipFromLine1 = typeof rawShipFromLine1 === "string" ? sanitizeAddressField(rawShipFromLine1, 200) || null : null;
  const shipFromLine2 = typeof rawShipFromLine2 === "string" ? sanitizeOptionalAddressField(rawShipFromLine2, 200) : null;
  const shipFromCity = typeof rawShipFromCity === "string" ? sanitizeAddressField(rawShipFromCity, 100) || null : null;
  const shipFromState = typeof rawShipFromState === "string" ? sanitizeAddressField(rawShipFromState, 50) || null : null;
  const shipFromPostal = typeof rawShipFromPostal === "string" ? sanitizeAddressField(rawShipFromPostal, 20) || null : null;
  const shipFromPhone = typeof rawShipFromPhone === "string"
    ? sanitizeOptionalE164Phone(rawShipFromPhone)
    : null;
  if (shipFromPhone !== null && !isE164Phone(shipFromPhone)) {
    return {
      ok: false,
      error: "Enter the shipping phone in international format, for example +15125550123.",
    };
  }

  const shippingInputResult = validateSellerShippingInput(
    rawShipFromCountry,
    formData.getAll("preferredCarriers"),
  );
  if (!shippingInputResult.ok) return shippingInputResult;
  const { shipFromCountry, preferredCarriers } = shippingInputResult.value;

  // Default package — form accepts inches/lb but DB stores cm/g.
  // Conversions: 1 in = 2.54 cm; 1 lb = 453.592 g.
  const inToCm = (v: number | null) => (v == null ? null : Math.round(v * 2.54 * 10) / 10);
  const lbToG = (v: number | null) => (v == null ? null : Math.round(v * 453.592));
  const defaultPkgLengthCm = inToCm(toBoundedNonNegativeFloat(formData.get("defaultPkgLengthIn"), MAX_DEFAULT_PACKAGE_DIMENSION_IN));
  const defaultPkgWidthCm = inToCm(toBoundedNonNegativeFloat(formData.get("defaultPkgWidthIn"), MAX_DEFAULT_PACKAGE_DIMENSION_IN));
  const defaultPkgHeightCm = inToCm(toBoundedNonNegativeFloat(formData.get("defaultPkgHeightIn"), MAX_DEFAULT_PACKAGE_DIMENSION_IN));
  const defaultPkgWeightGrams = (() => {
    const raw = toBoundedNonNegativeFloat(formData.get("defaultPkgWeightLb"), MAX_DEFAULT_PACKAGE_WEIGHT_LB);
    if (raw == null) return null;
    return lbToG(raw);
  })();

  try {
    await withDbUserContext(seller.userId, (client) =>
      updateSellerOwnerShopSettings(client, {
        sellerProfileId: seller.id,
        userId: seller.userId,
        city,
        state,
        ...location,
        shippingFlatRateCents,
        freeShippingOverCents,
        allowLocalPickup,
        useCalculatedShipping,
        preferredCarriers,
        shipFromName,
        shipFromLine1,
        shipFromLine2,
        shipFromCity,
        shipFromState,
        shipFromPostal,
        shipFromCountry,
        shipFromPhone,
        defaultPkgLengthCm,
        defaultPkgWidthCm,
        defaultPkgHeightCm,
        defaultPkgWeightGrams,
      }),
    );
  } catch (error) {
    const publicError = sellerShopSettingsDatabaseErrorMessage(
      getPrismaRawSqlState(error),
    );
    if (publicError) return { ok: false, error: publicError };
    throw error;
  }

  // Assign metro geography when lat/lng is set — non-fatal
  if (location.lat != null && location.lng != null) {
    try {
      const { findOrCreateMetro } = await import("@/lib/geo-metro");
      const { metroId, cityMetroId } = await findOrCreateMetro(
        location.lat,
        location.lng,
        city && state ? { city, state } : null,
      );
      await updateSellerOwnerMetroAssignment(seller.userId, {
        sellerProfileId: seller.id,
        metroId,
        cityMetroId,
      });
      revalidateFooterMetrosCache();
    } catch (e) {
      logServerError(e, {
        source: "seller_profile_geo_metro_assignment",
        extra: { sellerId: seller.id },
      });
    }
  }

  revalidatePath(`/seller/${seller.id}`);
  revalidatePath("/dashboard/seller");
  return { ok: true };
}

export default async function SellerSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{
    stripe_return?: string | string[];
    onboarded?: string | string[];
    section?: string | string[];
  }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/seller");

  let seller: Awaited<ReturnType<typeof ensureSeller>>["seller"];
  let me: Awaited<ReturnType<typeof ensureUser>>;
  try {
    ({ seller } = await ensureSeller());
    me = await ensureUser();
  } catch (error) {
    const accountRedirect = accountAccessPageRedirectPath(error);
    if (accountRedirect) redirect(accountRedirect);
    throw error;
  }
  if (!me) redirect("/sign-in?redirect_url=/dashboard/seller");

  const [row, followerCount, draftCount, userRow, latestPayoutFailure] = await Promise.all([
    sellerOwnerShopSettingsState(seller.id, seller.userId),
    sellerOwnerFollowerCount(me.id),
    listingOwnerCounts(me.id).then((counts) => counts.draftCount),
    userOwnerNotificationPreferences(prisma, me.id),
    latestSellerPayoutFailure(me.id),
  ]);

  const stripeParams = await searchParams;
  const rawSection = Array.isArray(stripeParams.section) ? stripeParams.section[0] : stripeParams.section;
  const section: SellerSettingsSection = rawSection === "shipping"
    || rawSection === "notifications"
    || rawSection === "updates"
    ? rawSection
    : "operations";
  let currentRow = row;
  if ((stripeParams.stripe_return != null || stripeParams.onboarded != null) && currentRow?.stripeAccountId) {
    try {
      const { stripe } = await import("@/lib/stripe");
      const account = await stripe.accounts.retrieve(currentRow.stripeAccountId);
      const chargesEnabled = account.charges_enabled ?? false;
      const mirrorResult = await mirrorStripeChargesEnabled({
        accountId: currentRow.stripeAccountId,
        chargesEnabled,
        route: "/dashboard/seller",
      });
      if (mirrorResult.matched) {
        currentRow = { ...currentRow, chargesEnabled: mirrorResult.chargesEnabled };
      }
    } catch (error) {
      logServerError(error, {
        source: "seller_stripe_connect_status_refresh",
        extra: { sellerId: seller.id, stripeAccountId: currentRow.stripeAccountId },
      });
    }
  }

  const prefs = normalizeNotificationPreferences(userRow);
  // Matches delivery: an in-app notice is sent unless it was explicitly turned off.
  function isEnabled(type: NotificationPreferenceKey) {
    return prefs[type] !== false;
  }
  function getEmailPref(key: NotificationPreferenceKey): boolean {
    if (key in prefs) return prefs[key] as boolean;
    return true;
  }

  return (
    <main className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-8">
      <WorkspacePageHeader
        title="Shop settings"
        description="Payouts, shipping, notifications and shop updates."
      >
        <ScrollFadeRow className="overflow-x-auto pb-1">
          <SegmentedControl
            label="Shop settings section"
            size="sm"
            value={section}
            className="shrink-0"
            options={[
              { value: "operations", label: "Operations", href: "/dashboard/seller?section=operations" },
              { value: "shipping", label: "Shipping & pickup", href: "/dashboard/seller?section=shipping" },
              { value: "notifications", label: "Notifications", href: "/dashboard/seller?section=notifications" },
              { value: "updates", label: "Shop updates", href: "/dashboard/seller?section=updates" },
            ]}
          />
        </ScrollFadeRow>
      </WorkspacePageHeader>

      {section === "operations" && (
        <>
          {/* Payouts & Banking */}
          <section className="card-section p-6 space-y-3">
        <h2 className="font-display text-xl font-semibold">Payouts & Banking</h2>
        <p className="text-sm text-neutral-500">
          View your balance, payout history, and update your bank account in your Stripe dashboard.
        </p>
        {latestPayoutFailure && (
          <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3">
            <p className="text-sm font-medium text-red-800">Stripe payout failed</p>
            <p className="mt-1 text-sm text-red-700">
              {latestPayoutFailure.failureMessage ??
                "Stripe could not complete a payout. Review your Stripe account so the payout can be retried."}{" "}
              Last reported{" "}
              {latestPayoutFailure.createdAt.toLocaleDateString("en-US")}.
            </p>
          </div>
        )}
        {currentRow?.chargesEnabled && currentRow?.stripeAccountId ? (
          <div className="space-y-3">
            <p className="text-sm text-green-700 font-medium">✓ Stripe Connected</p>
            <StripeLoginButton hasStripeAccount={true} />
            {draftCount > 0 && (
              <div className="rounded-md bg-amber-50 border border-amber-200 px-4 py-3">
                <p className="text-sm text-amber-800 font-medium">
                  You have {draftCount} draft {draftCount === 1 ? "listing" : "listings"} ready to activate.
                </p>
                <a
                  href={`${publicSellerShopPath(seller.id, seller.displayName)}?status=DRAFT`}
                  className="group inline-flex items-center gap-1 text-sm text-amber-700 underline"
                >
                  Go to My Shop to publish
                  <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                </a>
              </div>
            )}
          </div>
        ) : currentRow?.stripeAccountId && !currentRow?.chargesEnabled ? (
          <div className="space-y-3">
            <p className="text-sm text-amber-700 font-medium">⚠ Stripe setup incomplete</p>
            <p className="text-sm text-neutral-500">
              You started Stripe setup but didn&apos;t finish. Complete it to receive payouts and publish listings.
            </p>
            <StripeConnectButton />
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-neutral-500">
              Connect Stripe to receive payouts from your sales.
            </p>
            <StripeConnectButton />
          </div>
        )}
          </section>

          {/* Vacation Mode */}
          <VacationModeForm
            sellerId={seller.id}
            vacationMode={currentRow?.vacationMode ?? false}
            vacationReturnDate={currentRow?.vacationReturnDate ?? null}
            vacationMessage={currentRow?.vacationMessage ?? null}
          />
        </>
      )}

      {section === "shipping" && (
        <ActionForm action={updateSellerProfile} preserveOnError warnOnUnsavedChanges className="card-section space-y-6 p-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="seller-city" className="block text-sm font-medium text-neutral-700 mb-1">City</label>
            <input
              id="seller-city"
              name="city"
              autoComplete="address-level2"
              defaultValue={currentRow?.city ?? ""}
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="seller-state" className="block text-sm font-medium text-neutral-700 mb-1">State</label>
            <input
              id="seller-state"
              name="state"
              autoComplete="address-level1"
              defaultValue={currentRow?.state ?? ""}
              className={inputClass}
            />
          </div>
        </div>

        {/* Location picker */}
        <div>
          <p className="block text-sm font-medium text-neutral-700 mb-2">Pickup location</p>
          <SellerLocationSection
            defaultLat={currentRow?.lat != null ? Number(currentRow.lat) : null}
            defaultLng={currentRow?.lng != null ? Number(currentRow.lng) : null}
            defaultRadiusMeters={currentRow?.radiusMeters ?? null}
            defaultPublicMapOptIn={currentRow?.publicMapOptIn ?? false}
            defaultPublicMapExactConsent={
              currentRow?.publicMapExactConsentAt != null
              && currentRow.publicMapExactConsentVersion === 1
              && currentRow.publicMapExactConsentCoordinateHash != null
            }
          />
          <p className="mt-2 text-xs text-neutral-500">
            Drag the pin or click the map to set your pickup spot.
          </p>
        </div>

        {/* Shipping Settings */}
        <div className="border-t border-neutral-100 pt-4 space-y-4">
          <h2 className="text-lg font-semibold font-display">Shipping</h2>

          <div>
            <label htmlFor="seller-flat-shipping-rate" className="block text-sm font-medium text-neutral-700 mb-1">Flat shipping rate ($)</label>
            <input
              id="seller-flat-shipping-rate"
              type="text"
              inputMode="decimal"
              pattern={"\\d+(\\.\\d{1,2})?|\\.\\d{1,2}"}
              name="shippingFlatRate"
              autoComplete="off"
              defaultValue={currentRow?.shippingFlatRateCents != null ? (currentRow.shippingFlatRateCents / 100).toFixed(2) : ""}
              className={inputClass}
              placeholder="e.g. 7.00"
            />
          </div>

          <div>
            <label htmlFor="seller-free-shipping-over" className="block text-sm font-medium text-neutral-700 mb-1">Free shipping over ($)</label>
            <input
              id="seller-free-shipping-over"
              type="text"
              inputMode="decimal"
              pattern={"\\d+(\\.\\d{1,2})?|\\.\\d{1,2}"}
              name="freeShippingOver"
              autoComplete="off"
              defaultValue={currentRow?.freeShippingOverCents != null ? (currentRow.freeShippingOverCents / 100).toFixed(2) : ""}
              className={inputClass}
              placeholder="e.g. 50.00"
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              id="allowLocalPickup"
              name="allowLocalPickup"
              type="checkbox"
              defaultChecked={currentRow?.allowLocalPickup ?? false}
              className={checkboxClass}
            />
            <label htmlFor="allowLocalPickup" className="text-sm">
              Allow local pickup
            </label>
          </div>

          <div className="flex items-center gap-2">
            <input
              id="useCalculatedShipping"
              name="useCalculatedShipping"
              type="checkbox"
              defaultChecked={currentRow?.useCalculatedShipping ?? false}
              className={checkboxClass}
            />
            <label htmlFor="useCalculatedShipping" className="text-sm">
              Use live calculated shipping instead of the flat rate
            </label>
          </div>
          <p className="text-xs text-neutral-500">
            If no flat rate is set, Grainline keeps live calculated shipping as the safe default.
            The free-shipping threshold applies only when a flat rate is configured. A saved flat
            rate is also used if the carrier quote provider is temporarily unavailable.
          </p>

          {/* Preferred Carriers */}
          <fieldset className="space-y-2">
            <legend className="block text-sm font-medium">Preferred carriers</legend>
            <p className="text-xs text-neutral-500">Only show rates from selected carriers. Leave all unchecked to show all available carriers.</p>
            {["UPS", "USPS", "FedEx", "DHL"].map((c) => (
              <label key={c} className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  name="preferredCarriers"
                  value={c}
                  defaultChecked={currentRow?.preferredCarriers?.includes(c)}
                  className={checkboxClass}
                />
                {c}
              </label>
            ))}
          </fieldset>
        </div>

        <div className="border-t border-neutral-100 pt-4 space-y-3">
          <h2 className="text-lg font-semibold font-display">Ship from address</h2>
          <SellerShipFromAddressFields
            defaults={{
              shipFromName: currentRow?.shipFromName,
              shipFromLine1: currentRow?.shipFromLine1,
              shipFromLine2: currentRow?.shipFromLine2,
              shipFromCity: currentRow?.shipFromCity,
              shipFromState: currentRow?.shipFromState,
              shipFromPostal: currentRow?.shipFromPostal,
              shipFromCountry: currentRow?.shipFromCountry,
              shipFromPhone: currentRow?.shipFromPhone,
            }}
          />
        </div>

        {/* Default package size — inputs in inches/lb; converted to cm/g
            server-side because Shippo + the DB store metric. */}
        <div className="border-t border-neutral-100 pt-4 space-y-3">
          <h2 className="text-lg font-semibold font-display">Default package size</h2>
          <p className="text-xs text-neutral-500">
            Used for live carrier quotes when a listing doesn&apos;t specify its own packaged dimensions and weight.
          </p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <label className="space-y-1">
              <span className="block text-xs font-medium text-neutral-600">Length (in)</span>
              <input
                aria-label="Default package length in inches"
                name="defaultPkgLengthIn"
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                max={MAX_DEFAULT_PACKAGE_DIMENSION_IN}
                placeholder="Length (in)"
                autoComplete="off"
                defaultValue={
                  currentRow?.defaultPkgLengthCm != null
                    ? Math.round((currentRow.defaultPkgLengthCm / 2.54) * 10) / 10
                    : ""
                }
                className={inputClass}
              />
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-medium text-neutral-600">Width (in)</span>
              <input
                aria-label="Default package width in inches"
                name="defaultPkgWidthIn"
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                max={MAX_DEFAULT_PACKAGE_DIMENSION_IN}
                placeholder="Width (in)"
                autoComplete="off"
                defaultValue={
                  currentRow?.defaultPkgWidthCm != null
                    ? Math.round((currentRow.defaultPkgWidthCm / 2.54) * 10) / 10
                    : ""
                }
                className={inputClass}
              />
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-medium text-neutral-600">Height (in)</span>
              <input
                aria-label="Default package height in inches"
                name="defaultPkgHeightIn"
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                max={MAX_DEFAULT_PACKAGE_DIMENSION_IN}
                placeholder="Height (in)"
                autoComplete="off"
                defaultValue={
                  currentRow?.defaultPkgHeightCm != null
                    ? Math.round((currentRow.defaultPkgHeightCm / 2.54) * 10) / 10
                    : ""
                }
                className={inputClass}
              />
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-medium text-neutral-600">Weight (lb)</span>
              <input
                aria-label="Default package weight in pounds"
                name="defaultPkgWeightLb"
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                max={MAX_DEFAULT_PACKAGE_WEIGHT_LB}
                placeholder="Weight (lb)"
                autoComplete="off"
                defaultValue={
                  currentRow?.defaultPkgWeightGrams != null
                    ? Math.round((currentRow.defaultPkgWeightGrams / 453.592) * 10) / 10
                    : ""
                }
                className={inputClass}
              />
            </label>
          </div>
        </div>

        <SubmitButton className="btn btn-primary" pendingLabel="Saving…">
          Save settings
        </SubmitButton>
        </ActionForm>
      )}

      {/* Shop Notifications */}
      {section === "notifications" && (
        <section className="card-section p-6 space-y-4">
        <div>
          <h2 className="text-lg font-semibold font-display">Shop Notifications</h2>
          <p className="text-sm text-neutral-500 mt-1">
            Notifications about your shop and listings. Message and comment-reply
            notifications are in <Link href="/account/settings?section=notifications" className="underline underline-offset-2">Account settings</Link>.
          </p>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-neutral-700 mb-2">In-app</h3>
          {([
            { type: "NEW_REVIEW", label: "New reviews", desc: "When a buyer leaves a review" },
            { type: "NEW_FOLLOWER", label: "New followers", desc: "When someone follows your shop" },
            { type: "CUSTOM_ORDER_REQUEST", label: "Custom order requests", desc: "When a buyer requests a custom piece" },
            { type: "NEW_FAVORITE", label: "Someone saves your listing", desc: "When a buyer hearts one of your pieces" },
            { type: "CASE_OPENED", label: "Cases opened", desc: "When a buyer opens a case on one of your orders" },
            { type: "REFUND_ISSUED", label: "Refunds issued", desc: "When a refund is issued on an order" },
            { type: "PAYMENT_DISPUTE", label: "Payment disputes", desc: "When Stripe opens or updates a dispute" },
            { type: "NEW_BLOG_COMMENT", label: "Blog comments", desc: "When someone comments on your blog post" },
            { type: "LISTING_APPROVED", label: "Listing approved", desc: "When a listing passes review and goes live" },
            { type: "LISTING_REJECTED", label: "Listing rejected", desc: "When a listing needs changes before it can go live" },
            { type: "VERIFICATION_APPROVED", label: "Verification approved", desc: "When a Guild application is approved" },
            { type: "VERIFICATION_REJECTED", label: "Verification rejected", desc: "When a Guild application or badge is rejected or revoked" },
            { type: "LOW_STOCK", label: "Low stock", desc: "When an in-stock listing is running low" },
            { type: "LISTING_FLAGGED_BY_USER", label: "Listing reports", desc: "When a report about one of your listings is received" },
            { type: "ACCOUNT_WARNING", label: "Account warnings", desc: "Important account notices from Grainline" },
            { type: "PAYOUT_FAILED", label: "Payout failures", desc: "When Stripe reports a failed payout" },
          ] satisfies Array<{ type: NotificationPreferenceKey; label: string; desc: string }>).map((r) => (
            <div key={r.type} className="flex items-center justify-between py-3 border-b border-neutral-100 last:border-0">
              <div>
                <p className="text-sm font-medium text-neutral-800">{r.label}</p>
                <p className="text-xs text-neutral-500 mt-0.5">{r.desc}</p>
              </div>
              {isAlwaysOnInAppPreferenceKey(r.type) && isEnabled(r.type) ? (
                <span className="shrink-0 text-xs text-neutral-500">Always on</span>
              ) : (
                <NotificationToggle type={r.type} enabled={isEnabled(r.type)} label={r.label} />
              )}
            </div>
          ))}
        </div>

        <div className="border-t border-neutral-100 pt-4">
          <h3 className="text-sm font-semibold text-neutral-700 mb-2">Email</h3>
          {([
            { type: "EMAIL_CUSTOM_ORDER", label: "Custom order updates", desc: "Email for custom order requests and ready-to-purchase custom listings" },
            { type: "EMAIL_NEW_REVIEW", label: "New reviews", desc: "Email when a buyer leaves a review" },
            { type: "EMAIL_VERIFICATION_APPROVED", label: "Verification approved", desc: "Email when a Guild application is approved" },
            { type: "EMAIL_VERIFICATION_REJECTED", label: "Verification rejected", desc: "Email when a Guild application or badge is rejected or revoked" },
          ] satisfies Array<{ type: NotificationPreferenceKey; label: string; desc: string }>).map((r) => (
            <div key={r.type} className="flex items-center justify-between py-3 border-b border-neutral-100 last:border-0">
              <div>
                <p className="text-sm font-medium text-neutral-800">{r.label}</p>
                <p className="text-xs text-neutral-500 mt-0.5">{r.desc}</p>
              </div>
              <NotificationToggle type={r.type} enabled={getEmailPref(r.type)} label={r.label} />
            </div>
          ))}
          <p className="pt-3 text-xs text-neutral-500">
            We always try to send new-order, case, and refund emails. You can&apos;t turn them off.
          </p>
        </div>
        </section>
      )}

      {/* Shop Updates / Broadcasts */}
      {section === "updates" && (
        <section id="shop-updates" className="card-section p-6 space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Shop Updates</h2>
          <p className="text-sm text-neutral-500 mt-1">
            Send a message to all your followers: new projects, restocks, events, or anything you want to share.
          </p>
        </div>
        {/* The broadcast API rejects inactive shops; say so before the maker writes a message. */}
        <BroadcastComposer
          followerCount={followerCount}
          disabledReason={
            !currentRow?.chargesEnabled
              ? "Connect Stripe payouts under Operations to send shop updates to your followers."
              : currentRow.vacationMode
                ? "Shop updates are paused while vacation mode is on. Turn it off under Operations to send one."
                : null
          }
        />
        </section>
      )}
    </main>
  );
}

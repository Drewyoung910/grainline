// src/app/dashboard/seller/page.tsx
import LocalDate from "@/components/LocalDate";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { ensureSeller, existingSellerForEdit } from "@/lib/ensureSeller";
import { revalidatePath } from "next/cache";
import SellerLocationSection from "@/components/SellerLocationSection";
import VacationModeForm from "./VacationModeForm";
import ShippingRemovalNotice from "@/components/ShippingRemovalNotice";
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
import { readShopLocationText } from "@/lib/sellerProfileText";
import { codePointLength } from "@/lib/textLength";
import { containsSlur, SHOP_TEXT_SLUR_MESSAGE } from "@/lib/profanity";
import {
  isE164Phone,
  sanitizeAddressField,
  sanitizeAddressName,
  sanitizeOptionalAddressField,
  sanitizeOptionalE164Phone,
} from "@/lib/addressFields";
import { accountAccessPageRedirectPath, ensureUser } from "@/lib/ensureUser";
import { hasSupportedStripeLink } from "@/lib/stripeConnectV2State";
import { safeRateLimit, sellerProfileRatelimit, stripeConnectRatelimit } from "@/lib/ratelimit";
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
import {
  MAX_LISTING_PACKAGE_DIMENSION_IN,
  MAX_LISTING_PACKAGE_WEIGHT_LB,
  MIN_SHOP_PACKAGE_VALUE,
  parseShopPackageInput,
  storedPackageDimensionCmToIn,
  storedPackageWeightGramsToLb,
} from "@/lib/listingPackageInput";
import { getPrismaRawSqlState } from "@/lib/prismaRawSqlError";
import { withDbUserContext } from "@/lib/dbUserContext";
import { listingPackageAdvice, sellerDeliveryReady } from "@/lib/sellerDeliveryReadiness";
import { listingOwnerCounts } from "@/lib/listingOwnerAccess";
import WorkspacePageHeader from "@/components/WorkspacePageHeader";
import Link from "next/link";

const MAX_SELLER_SHIPPING_MONEY_CENTS = 500_000; // $5,000
type SellerSettingsSection = "operations" | "shipping" | "notifications" | "updates";

const inputClass =
  "w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm";
const checkboxClass =
  "h-4 w-4 rounded border-neutral-300 text-neutral-900 accent-[#2C1F1A] focus:ring-neutral-300";

async function updateSellerProfile(_prevState: unknown, formData: FormData) {
  "use server";

  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/seller");
  const { success } = await safeRateLimit(sellerProfileRatelimit, userId);
  if (!success) return { ok: false, error: "Too many shop settings updates. Try again shortly." };

  const seller = await existingSellerForEdit(userId, formData.get("expectedSellerId"));
  if (!seller) {
    return { ok: false, error: "Your shop changed. Reload this page before saving." };
  }
  const place = readShopLocationText(formData);
  if (!place.ok) return place;
  const { city, state } = place;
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
    "Free shipping threshold",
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
  // An expanded fraction must not push a unit number past the stored limit.
  for (const [label, raw, limit] of [
    ["Sender name", rawShipFromName, 100],
    ["Ship-from address line 1", rawShipFromLine1, 200],
    ["Ship-from address line 2", rawShipFromLine2, 200],
    ["Ship-from city", rawShipFromCity, 100],
    ["Ship-from state", rawShipFromState, 50],
    ["Ship-from postal code", rawShipFromPostal, 20],
  ] as const) {
    if (typeof raw === "string" && codePointLength(raw.trim().normalize("NFKC")) > limit) {
      return { ok: false, error: `${label} must fit within ${limit} characters. Some characters expand when saved.` };
    }
  }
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

  const parcel = parseShopPackageInput({
    lengthIn: formData.get("defaultPkgLengthIn"),
    widthIn: formData.get("defaultPkgWidthIn"),
    heightIn: formData.get("defaultPkgHeightIn"),
    weightLb: formData.get("defaultPkgWeightLb"),
  });
  if (!parcel.ok) return parcel;

  try {
    await withDbUserContext(seller.userId, async (client) => {
      await updateSellerOwnerShopSettings(client, {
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
        defaultPkgLengthCm: parcel.value.packagedLengthCm,
        defaultPkgWidthCm: parcel.value.packagedWidthCm,
        defaultPkgHeightCm: parcel.value.packagedHeightCm,
        defaultPkgWeightGrams: parcel.value.packagedWeightGrams,
      });
      if (location.lat == null && location.lng == null) {
        await updateSellerOwnerMetroAssignment(client, {
          sellerProfileId: seller.id,
          metroId: null,
          cityMetroId: null,
          expectedLocation: null,
        });
      }
    });
  } catch (error) {
    const publicError = sellerShopSettingsDatabaseErrorMessage(
      getPrismaRawSqlState(error),
    );
    if (publicError) return { ok: false, error: publicError };
    throw error;
  }

  // Assign metro geography when coordinates are present. Lookup failures stay
  // non-fatal because the saved pickup coordinates remain authoritative.
  if (location.lat != null && location.lng != null) {
    try {
      const expectedLocation = { lat: location.lat, lng: location.lng, city, state };
      const { findOrCreateMetro } = await import("@/lib/geo-metro");
      const { metroId, cityMetroId } = await findOrCreateMetro(
        location.lat,
        location.lng,
        city && state ? { city, state } : null,
      );
      await withDbUserContext(seller.userId, (client) =>
        updateSellerOwnerMetroAssignment(client, {
          sellerProfileId: seller.id,
          metroId,
          cityMetroId,
          expectedLocation,
        }),
      );
      revalidateFooterMetrosCache();
    } catch (e) {
      logServerError(e, {
        source: "seller_profile_geo_metro_assignment",
        extra: { sellerId: seller.id },
      });
    }
  } else {
    // The clear happened atomically with the rest of the shop settings above.
    revalidateFooterMetrosCache();
  }

  revalidatePath(`/seller/${seller.id}`);
  revalidatePath("/dashboard/seller");
  if (formData.get("from") === "setup") {
    revalidatePath("/dashboard/onboarding");
    redirect("/dashboard/onboarding");
  }
  return { ok: true };
}

export default async function SellerSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{
    stripe_return?: string | string[];
    onboarded?: string | string[];
    section?: string | string[];
    from?: string | string[];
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

  const [row, { draftCount, activeCount }, userRow, latestPayoutFailure] = await Promise.all([
    sellerOwnerShopSettingsState(seller.id, seller.userId),
    listingOwnerCounts(me.id),
    userOwnerNotificationPreferences(prisma, me.id),
    latestSellerPayoutFailure(me.id),
  ]);

  const stripeParams = await searchParams;
  const fromSetup = stripeParams.from === "setup";
  const fromListing = stripeParams.from === "listing";
  const sourceSuffix = fromSetup ? "&from=setup" : fromListing ? "&from=listing" : "";
  const rawSection = Array.isArray(stripeParams.section) ? stripeParams.section[0] : stripeParams.section;
  if (rawSection === "updates") redirect("/dashboard/updates");
  const section: SellerSettingsSection = rawSection === "shipping"
    || rawSection === "notifications"
    || rawSection === "updates"
    ? rawSection
    : "operations";
  let currentRow = row;
  const supportedLink = hasSupportedStripeLink(row);
  let refreshUnavailable = false;
  if (section === "operations" && supportedLink && currentRow?.stripeAccountId
    && (stripeParams.stripe_return != null || stripeParams.onboarded != null)
    && (await safeRateLimit(stripeConnectRatelimit, `onboarding:${seller.userId}`)).success) {
    try {
      const { stripe } = await import("@/lib/stripe");
      const account = await stripe.accounts.retrieve(currentRow.stripeAccountId);
      const mirrorResult = await mirrorStripeChargesEnabled({
        accountId: currentRow.stripeAccountId,
        account,
        expectedSellerId: seller.id,
        route: "/dashboard/seller",
      });
      if (!mirrorResult.matched || mirrorResult.sellerId !== seller.id) throw new Error("Stripe account link changed");
      currentRow = { ...currentRow, chargesEnabled: mirrorResult.chargesEnabled };
    } catch (error) {
      refreshUnavailable = true;
      logServerError(error, {
        source: "seller_stripe_connect_status_refresh",
        extra: { sellerId: seller.id },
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
        description="Payouts, shipping and notification preferences."
      >
        <ScrollFadeRow directChildren className="flex overflow-x-auto pb-1">
          <SegmentedControl
            label="Shop settings section"
            size="sm"
            value={section}
            className="shrink-0"
            options={[
              { value: "operations", label: "Payouts & vacation", href: `/dashboard/seller?section=operations${sourceSuffix}` },
              { value: "shipping", label: "Shipping & pickup", href: `/dashboard/seller?section=shipping${sourceSuffix}` },
              { value: "notifications", label: "Notifications", href: `/dashboard/seller?section=notifications${sourceSuffix}` },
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
              <LocalDate date={latestPayoutFailure.createdAt} dateOnly />.
            </p>
          </div>
        )}
        {refreshUnavailable ? (
          <p role="status" className="text-sm text-amber-800">
            We couldn’t confirm your Stripe connection. Refresh this page in a few minutes.
          </p>
        ) : currentRow?.stripeAccountId && !supportedLink ? (
          <p className="text-sm text-amber-800">Contact support to reconnect your Stripe account.</p>
        ) : currentRow?.chargesEnabled && supportedLink ? (
          <div className="space-y-3">
            <p className="text-sm text-green-700 font-medium">✓ Stripe Connected</p>
            <StripeLoginButton hasStripeAccount={true} sellerId={seller.id} />
            {draftCount > 0 && (
              <div className="rounded-md bg-amber-50 border border-amber-200 px-4 py-3">
                <p className="text-sm text-amber-800 font-medium">
                  You have {draftCount} draft {draftCount === 1 ? "listing" : "listings"} to review before publishing.
                </p>
                <a
                  href="/dashboard/listings?status=draft"
                  className="group inline-flex items-center gap-1 text-sm text-amber-700 hover:underline"
                >
                  Review your drafts
                  <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                </a>
              </div>
            )}
          </div>
        ) : currentRow?.stripeAccountId && !currentRow?.chargesEnabled ? (
          <div className="space-y-3">
            <p className="text-sm text-amber-700 font-medium">Stripe payments not enabled</p>
            <p className="text-sm text-neutral-500">
              Check your Stripe account for any steps needed to accept payments.
            </p>
            <StripeConnectButton sellerId={seller.id} />
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-neutral-500">
              Connect Stripe to receive payouts from your sales.
            </p>
            <StripeConnectButton sellerId={seller.id} />
          </div>
        )}
          </section>

          {/* Vacation Mode */}
          <VacationModeForm
            key={seller.id}
            sellerId={seller.id}
            vacationMode={currentRow?.vacationMode ?? false}
            vacationReturnDate={currentRow?.vacationReturnDate ?? null}
            vacationMessage={currentRow?.vacationMessage ?? null}
          />
        </>
      )}

      {section === "shipping" && (
        <ActionForm action={updateSellerProfile} key={seller.id} preserveOnError warnOnUnsavedChanges
          successToast={fromListing ? "Settings saved. Return to your listing tab." : undefined}
          className="card-section overflow-clip! space-y-6 p-6">
          {fromSetup && (
            <>
              <input type="hidden" name="from" value="setup" />
              <Link href="/dashboard/onboarding" className="text-sm underline underline-offset-4">Return to setup without saving</Link>
            </>
          )}
          <input type="hidden" name="expectedSellerId" value={seller.id} />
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
            <label htmlFor="seller-free-shipping-over" className="block text-sm font-medium text-neutral-700 mb-1">Free shipping threshold ($)</label>
            <input
              id="seller-free-shipping-over"
              type="text"
              inputMode="decimal"
              pattern={"\\d+(\\.\\d{1,2})?|\\.\\d{1,2}"}
              name="freeShippingOver"
              aria-describedby="seller-free-shipping-help"
              autoComplete="off"
              defaultValue={currentRow?.freeShippingOverCents != null ? (currentRow.freeShippingOverCents / 100).toFixed(2) : ""}
              className={inputClass}
              placeholder="e.g. 50.00"
            />
            <p id="seller-free-shipping-help" className="mt-1 text-xs text-neutral-500">
              Your flat rate drops to $0 when the item subtotal from your shop reaches this amount.
              With live rates on, the threshold applies only to the backup flat rate.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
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
            Without a flat rate, checkout can request live rates only with a ship-from address and packed measurements.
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
          <h2 id="ship-from" tabIndex={-1} className="scroll-mt-28 text-lg font-semibold font-display">Ship from address</h2>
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
            Enter measurements for one packed item. Each blank measurement on a listing uses its shop default. Leave a field empty to clear that default.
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
                min={MIN_SHOP_PACKAGE_VALUE}
                max={MAX_LISTING_PACKAGE_DIMENSION_IN}
                placeholder="Length (in)"
                autoComplete="off"
                defaultValue={storedPackageDimensionCmToIn(currentRow?.defaultPkgLengthCm) ?? ""}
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
                min={MIN_SHOP_PACKAGE_VALUE}
                max={MAX_LISTING_PACKAGE_DIMENSION_IN}
                placeholder="Width (in)"
                autoComplete="off"
                defaultValue={storedPackageDimensionCmToIn(currentRow?.defaultPkgWidthCm) ?? ""}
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
                min={MIN_SHOP_PACKAGE_VALUE}
                max={MAX_LISTING_PACKAGE_DIMENSION_IN}
                placeholder="Height (in)"
                autoComplete="off"
                defaultValue={storedPackageDimensionCmToIn(currentRow?.defaultPkgHeightCm) ?? ""}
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
                min={MIN_SHOP_PACKAGE_VALUE}
                max={MAX_LISTING_PACKAGE_WEIGHT_LB}
                placeholder="Weight (lb)"
                autoComplete="off"
                defaultValue={storedPackageWeightGramsToLb(currentRow?.defaultPkgWeightGrams) ?? ""}
                className={inputClass}
              />
            </label>
          </div>
        </div>

        {currentRow && !sellerDeliveryReady(currentRow) ? (
          <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            {listingPackageAdvice(currentRow).complete
              ? "Your saved settings leave checkout with no delivery option. Complete your ship-from address for live rates, set a flat rate, or allow local pickup."
              : "Your saved settings leave checkout with no delivery option. Allow local pickup, set a flat rate, or add a ship-from address and packed measurements for live rates."}
          </p>
        ) : currentRow && activeCount > 0 ? <ShippingRemovalNotice /> : null}
        {fromListing && (
          <p className="text-sm text-neutral-600">
            After saving, switch back to your listing tab. Save any listing edits there before refreshing the delivery check.
          </p>
        )}
        <SubmitButton className="btn btn-primary" pendingLabel="Saving…">
          {fromSetup ? "Save and return to setup" : "Save settings"}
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
            { type: "VERIFICATION_APPROVED", label: "Guild approvals and reinstatements", desc: "When your application is approved or your Guild Member badge is reinstated" },
            { type: "VERIFICATION_REJECTED", label: "Guild warnings, rejections and revocations", desc: "When your Guild Master badge is at risk, your application is rejected or your badge is revoked" },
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
                <NotificationToggle key={userId} viewerId={userId} type={r.type} enabled={isEnabled(r.type)} label={r.label} />
              )}
            </div>
          ))}
        </div>

        <div className="border-t border-neutral-100 pt-4">
          <h3 className="text-sm font-semibold text-neutral-700 mb-2">Email</h3>
          {([
            { type: "EMAIL_CUSTOM_ORDER", label: "Custom order updates", desc: "Email for custom order requests and ready-to-purchase custom listings" },
            { type: "EMAIL_NEW_REVIEW", label: "New reviews", desc: "Email when a buyer leaves a review" },
            { type: "EMAIL_VERIFICATION_APPROVED", label: "Email about Guild approvals and reinstatements", desc: "When your application is approved or your Guild Member badge is reinstated" },
            { type: "EMAIL_VERIFICATION_REJECTED", label: "Email about Guild warnings, rejections and revocations", desc: "When your Guild Master badge is at risk, your application is rejected or your badge is revoked" },
          ] satisfies Array<{ type: NotificationPreferenceKey; label: string; desc: string }>).map((r) => (
            <div key={r.type} className="flex items-center justify-between py-3 border-b border-neutral-100 last:border-0">
              <div>
                <p className="text-sm font-medium text-neutral-800">{r.label}</p>
                <p className="text-xs text-neutral-500 mt-0.5">{r.desc}</p>
              </div>
              <NotificationToggle key={userId} viewerId={userId} type={r.type} enabled={getEmailPref(r.type)} label={r.label} />
            </div>
          ))}
          <p className="pt-3 text-xs text-neutral-500">
            We always try to send new-order, case, and refund emails. You can&apos;t turn them off.
          </p>
        </div>
        </section>
      )}

    </main>
  );
}

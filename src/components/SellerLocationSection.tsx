"use client";
import { useState, useEffect } from "react";
import LocationPicker from "./LocationPicker";
import {
  exactMapConsentBinding,
  exactMapConsentBindingMatches,
  SELLER_EXACT_MAP_CONSENT_TEXT,
} from "@/lib/sellerExactMapConsent";
import {
  sellerLocationPoint,
  type SellerLocationPoint,
} from "@/lib/sellerShopSettingsInput";

type Props = {
  defaultLat?: number | null;
  defaultLng?: number | null;
  defaultRadiusMeters?: number | null;
  defaultPublicMapOptIn?: boolean;
  defaultPublicMapExactConsent?: boolean;
};

export default function SellerLocationSection({
  defaultLat,
  defaultLng,
  defaultRadiusMeters,
  defaultPublicMapOptIn,
  defaultPublicMapExactConsent,
}: Props) {
  const initialPoint = sellerLocationPoint(defaultLat, defaultLng);
  const [hasRadius, setHasRadius] = useState(
    initialPoint !== null && (defaultRadiusMeters ?? 0) > 0,
  );
  const initialMapOptIn = Boolean(
    initialPoint && !hasRadius && (defaultPublicMapOptIn ?? false),
  );
  const initialExactConsent = Boolean(
    initialMapOptIn && (defaultPublicMapExactConsent ?? false),
  );

  // Fully controlled checkbox state — no mixed controlled/uncontrolled
  const [mapOptIn, setMapOptIn] = useState(initialMapOptIn);
  const [exactConsent, setExactConsent] = useState(initialExactConsent);
  const [pin, setPin] = useState<SellerLocationPoint | null>(initialPoint);
  const [exactBinding, setExactBinding] = useState(() =>
    initialPoint
      ? exactMapConsentBinding(
        initialExactConsent,
        initialPoint.lat,
        initialPoint.lng,
      )
      : null,
  );

  // When radius is set, force-uncheck the makers map checkbox
  useEffect(() => {
    if (hasRadius) {
      setMapOptIn(false);
      setExactConsent(false);
      setExactBinding(null);
    }
  }, [hasRadius]);

  useEffect(() => {
    if (!mapOptIn) {
      setExactConsent(false);
      setExactBinding(null);
    }
  }, [mapOptIn]);

  return (
    <div className="space-y-3">
      <LocationPicker
        publicMapOptIn={mapOptIn}
        defaultLat={defaultLat}
        defaultLng={defaultLng}
        defaultRadiusMeters={defaultRadiusMeters}
        onMilesChange={(nextMiles) => {
          setHasRadius(nextMiles > 0);
          if (nextMiles > 0) {
            setMapOptIn(false);
            setExactConsent(false);
            setExactBinding(null);
          }
        }}
        onLocationClear={() => {
          setPin(null);
          setHasRadius(false);
          setMapOptIn(false);
          setExactConsent(false);
          setExactBinding(null);
        }}
        onLocationChange={(lat, lng) => {
          setPin({ lat, lng });
          if (!exactMapConsentBindingMatches(exactBinding, lat, lng)) {
            setExactConsent(false);
            setExactBinding(null);
          }
        }}
      />

      {hasRadius && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
          <strong>Note:</strong> Sellers with a radius set cannot appear on the public makers map. Your approximate area is still shown on your shop page and listing pages. To enable makers map visibility, set your radius to 0.
        </div>
      )}

      <div className="flex items-center gap-2 mt-3">
        <input
          id="publicMapOptIn"
          name="publicMapOptIn"
          type="checkbox"
          // A completed form action resets checkboxes. Without this, a pin the
          // maker turned off comes back on with the next save.
          ref={(box) => { if (box) box.defaultChecked = mapOptIn; }}
          checked={mapOptIn}
          onChange={(event) => {
            const checked = event.target.checked;
            setMapOptIn(checked);
            if (!checked) {
              setExactConsent(false);
              setExactBinding(null);
            }
          }}
          disabled={hasRadius || pin === null}
          className="h-5 w-5 rounded border-neutral-300 accent-[#2C1F1A] disabled:opacity-40 disabled:cursor-not-allowed"
        />
        <label
          htmlFor="publicMapOptIn"
          className={`text-sm ${hasRadius || pin === null ? "text-neutral-500 cursor-not-allowed" : ""}`}
        >
          Show an approximate pin on the public makers map
          {hasRadius ? (
            <span className="ml-1 text-xs text-amber-600">(off while a radius is set)</span>
          ) : pin === null ? (
            <span className="ml-1 text-xs text-amber-600">(set a location first)</span>
          ) : null}
        </label>
      </div>

      <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
        <div className="flex items-start gap-2">
          <input
            id="publicMapExactConsent"
            name="publicMapExactConsent"
            type="checkbox"
            ref={(box) => { if (box) box.defaultChecked = exactConsent; }}
            checked={exactConsent}
            onChange={(event) => {
              const checked = event.target.checked;
              setExactConsent(checked);
              setExactBinding(pin
                ? exactMapConsentBinding(checked, pin.lat, pin.lng)
                : null);
            }}
            disabled={hasRadius || !mapOptIn || pin === null}
            className="mt-0.5 h-5 w-5 rounded border-neutral-300 accent-[#2C1F1A] disabled:cursor-not-allowed disabled:opacity-40"
          />
          <label
            htmlFor="publicMapExactConsent"
            className={`text-sm ${hasRadius || !mapOptIn || pin === null ? "cursor-not-allowed text-neutral-500" : "text-amber-950"}`}
          >
            Publish this exact pin publicly
            <span className="mt-1 block text-xs leading-5">
              {SELLER_EXACT_MAP_CONSENT_TEXT}
            </span>
          </label>
        </div>
      </div>
      <input
        type="hidden"
        name="publicMapExactConsentVersion"
        value={exactBinding?.version ?? ""}
      />
      <input
        type="hidden"
        name="publicMapExactConsentLat"
        value={exactBinding?.lat ?? ""}
      />
      <input
        type="hidden"
        name="publicMapExactConsentLng"
        value={exactBinding?.lng ?? ""}
      />
    </div>
  );
}

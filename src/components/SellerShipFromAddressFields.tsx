"use client";

import { useState } from "react";
const inputClass =
  "w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm";

export default function SellerShipFromAddressFields({
  defaults,
}: {
  defaults: {
    shipFromName?: string | null;
    shipFromLine1?: string | null;
    shipFromLine2?: string | null;
    shipFromCity?: string | null;
    shipFromState?: string | null;
    shipFromPostal?: string | null;
    shipFromCountry?: string | null;
    shipFromPhone?: string | null;
  };
}) {
  const [line1, setLine1] = useState(defaults.shipFromLine1 ?? "");
  const [line2, setLine2] = useState(defaults.shipFromLine2 ?? "");
  const [city, setCity] = useState(defaults.shipFromCity ?? "");
  const [state, setState] = useState(defaults.shipFromState ?? "");
  const [postal, setPostal] = useState(defaults.shipFromPostal ?? "");

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="ship-from-name" className="block text-xs font-medium text-neutral-600">
            Sender name
          </label>
          <input
            id="ship-from-name"
            name="shipFromName"
            autoComplete="name"
            defaultValue={defaults.shipFromName ?? ""}
            className={inputClass}
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <label htmlFor="ship-from-line-1" className="block text-xs font-medium text-neutral-600">
            Address line 1 <span aria-hidden="true">*</span>
          </label>
          <input
            id="ship-from-line-1"
            name="shipFromLine1"
            autoComplete="address-line1"
            value={line1}
            onChange={(event) => setLine1(event.target.value)}
            className={inputClass}
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <label htmlFor="ship-from-line-2" className="block text-xs font-medium text-neutral-600">
            Address line 2
          </label>
          <input
            id="ship-from-line-2"
            name="shipFromLine2"
            autoComplete="address-line2"
            value={line2}
            onChange={(event) => setLine2(event.target.value)}
            className={inputClass}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="ship-from-city" className="block text-xs font-medium text-neutral-600">
            City <span aria-hidden="true">*</span>
          </label>
          <input
            id="ship-from-city"
            name="shipFromCity"
            autoComplete="address-level2"
            value={city}
            onChange={(event) => setCity(event.target.value)}
            className={inputClass}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="ship-from-state" className="block text-xs font-medium text-neutral-600">
            State <span aria-hidden="true">*</span>{" "}
            <span className="font-normal text-neutral-500">(e.g. TX)</span>
          </label>
          <input
            id="ship-from-state"
            name="shipFromState"
            autoComplete="address-level1"
            value={state}
            onChange={(event) => setState(event.target.value.toUpperCase().slice(0, 2))}
            className={inputClass}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="ship-from-postal" className="block text-xs font-medium text-neutral-600">
            Postal code <span aria-hidden="true">*</span>
          </label>
          <input
            id="ship-from-postal"
            name="shipFromPostal"
            autoComplete="postal-code"
            value={postal}
            onChange={(event) => setPostal(event.target.value)}
            className={inputClass}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="ship-from-country" className="block text-xs font-medium text-neutral-600">
            Country
          </label>
          <input type="hidden" name="shipFromCountry" value="US" />
          <input
            id="ship-from-country"
            autoComplete="country-name"
            value="United States"
            readOnly
            className={inputClass}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="ship-from-phone" className="block text-xs font-medium text-neutral-600">
            Shipping phone
          </label>
          <input
            id="ship-from-phone"
            name="shipFromPhone"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            defaultValue={defaults.shipFromPhone ?? ""}
            className={inputClass}
            aria-describedby="ship-from-phone-help"
          />
          <p id="ship-from-phone-help" className="mt-1 text-xs text-neutral-500">
            Required to buy carrier labels. Use international format, for example +15125550123.
          </p>
        </div>
      </div>
    </div>
  );
}

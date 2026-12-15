"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { ChevronDown } from "@/components/icons";
import { STATE_CODES, US_STATES } from "@/lib/usStates";
import { addressFieldFits, addressLimits, usPostalCode } from "@/lib/checkoutAddress";
import { checkoutSignal, checkoutViewerHeaders } from "@/lib/checkoutRequest";
import { localAccountSignal } from "@/lib/localAccountState";
import type { ShippingAddress } from "@/types/checkout";

export type { ShippingAddress };

type Props = {
  onConfirm: (address: ShippingAddress) => void;
  onBack?: () => void;
  isSignedIn: boolean;
  viewerId: string | null;
  /** The address already chosen for this checkout. "Change" reopens it as
   * entered instead of replacing it with the saved account address. */
  initialAddress?: ShippingAddress | null;
};

type FieldErrors = Partial<Record<keyof ShippingAddress, string>>;

// Saved numbers can arrive as +15125550199. Show US numbers the way people
// write them; anything else is left exactly as entered.
export function formatUsPhoneForInput(value: string): string {
  const digits = value.replace(/\D/gu, "");
  const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (national.length !== 10 || !/^[\d\s()+.-]+$/u.test(value.trim())) return value;
  return `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`;
}

export default function ShippingAddressForm({ onConfirm, onBack, isSignedIn, viewerId, initialAddress = null }: Props) {
  const [accountSignal] = useState(localAccountSignal);
  const [name, setName] = useState(initialAddress?.name ?? "");
  const [line1, setLine1] = useState(initialAddress?.line1 ?? "");
  const [line2, setLine2] = useState(initialAddress?.line2 ?? "");
  const [city, setCity] = useState(initialAddress?.city ?? "");
  const [state, setState] = useState(initialAddress?.state ?? "");
  const [postalCode, setPostalCode] = useState(initialAddress?.postalCode ?? "");
  const [phone, setPhone] = useState(formatUsPhoneForInput(initialAddress?.phone ?? ""));
  // This may be a gift or a resumed checkout. Reusing an address for
  // delivery does not imply saving it to the buyer’s account.
  const [saveAddress, setSaveAddress] = useState(false);
  // A failed read is not the same as "no saved address". Say so, offer a
  // retry, and don't default to overwriting an address we couldn't see.
  const [accountChanged, setAccountChanged] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const [invalidAttempts, setInvalidAttempts] = useState(0);
  // After the first submission keep the descriptions current as fields
  // change, but move focus only when the buyer explicitly submits again.
  const errors: FieldErrors = invalidAttempts ? validate() : {};
  useEffect(() => {
    if (!invalidAttempts) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [invalidAttempts]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loading, setLoading] = useState(isSignedIn && !initialAddress);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  // If the buyer goes Back while the address is saving, the form unmounts;
  // a late answer must not push checkout forward again.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // `replace` (the Try again button) copies the saved address over every
  // field, blank ones included, so a retry never mixes it with a draft typed
  // while the first read was failing.
  const loadSavedAddress = useCallback(async (signal: AbortSignal, replace = false): Promise<boolean> => {
    if (accountSignal.aborted) return false;
    try {
      const res = await fetch("/api/account/shipping-address", {
        headers: checkoutViewerHeaders(viewerId),
        cache: "no-store",
        redirect: "error",
        signal: checkoutSignal("standard", signal),
      });
      if (res.status === 409) {
        if (!signal.aborted && !accountSignal.aborted) setAccountChanged(true);
        return false;
      }
      if (res.status !== 200 || res.redirected) throw new Error("Address unavailable");
      const data = await res.json();
      if (signal.aborted || accountSignal.aborted) return false;
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid address");
      const fields: Array<[unknown, (value: string) => void]> = [
        [data.name, setName],
        [data.line1, setLine1],
        [data.line2, setLine2],
        [data.city, setCity],
        [data.state, setState],
        [data.postalCode, setPostalCode],
        [typeof data.phone === "string" ? formatUsPhoneForInput(data.phone) : data.phone, setPhone],
      ];
      if (fields.some(([value]) => value !== null && typeof value !== "string")) {
        throw new Error("Incomplete address response");
      }
      setLoadFailed(false);
      // With no saved address there is nothing to replace the draft with.
      const hasSaved = fields.some(([value]) => typeof value === "string" && value);
      for (const [value, set] of fields) {
        if (typeof value === "string" && value) set(value);
        else if (replace && hasSaved) set("");
      }
      return true;
    } catch {
      if (!signal.aborted && !accountSignal.aborted) {
        setLoadFailed(true);
        setSaveAddress(false);
      }
      return false;
    } finally {
      if (!signal.aborted && !accountSignal.aborted) setLoading(false);
    }
  }, [accountSignal, viewerId]);

  useEffect(() => {
    if (!isSignedIn || initialAddress) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    void loadSavedAddress(controller.signal, retry > 0);
    return () => controller.abort();
    // Read on mount or explicit retry. A supplied address wins.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSignedIn, loadSavedAddress, retry]);

  function validate(): FieldErrors {
    const e: FieldErrors = {};
    const fields = { name, line1, line2, city, phone };
    for (const key of Object.keys(fields) as Array<keyof typeof fields>) {
      if (!addressFieldFits(fields[key].trim(), addressLimits[key])) {
        e[key] = "Use " + addressLimits[key] + " characters or fewer.";
      }
    }
    if (!name.trim()) e.name = "Full name is required";
    if (!line1.trim()) e.line1 = "Address is required";
    if (!city.trim()) e.city = "City is required";
    if (!state || !STATE_CODES.has(state as typeof US_STATES[number]["code"])) e.state = "Select a state";
    if (!usPostalCode.test(postalCode)) e.postalCode = "Enter a valid ZIP code";
    return e;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (savingRef.current || accountChanged || accountSignal.aborted) return;
    const fieldErrors = validate();
    setSaveError(null);
    if (Object.keys(fieldErrors).length > 0) {
      setInvalidAttempts(previous => previous + 1);
      return;
    }

    const address: ShippingAddress = {
      name: name.trim(),
      line1: line1.trim(),
      line2: line2.trim(),
      city: city.trim(),
      state,
      postalCode,
      phone: phone.trim(),
    };

    if (isSignedIn && saveAddress) {
      savingRef.current = true;
      setSaving(true);
      try {
        const res = await fetch("/api/account/shipping-address", {
          method: "PUT",
          redirect: "error",
          signal: checkoutSignal("standard", accountSignal),
          headers: { ...checkoutViewerHeaders(viewerId), "Content-Type": "application/json" },
          body: JSON.stringify(address),
        });
        if (res.status === 409) {
          if (mountedRef.current && !accountSignal.aborted) setAccountChanged(true);
          return;
        }
        if (res.status !== 200 || res.redirected || (await res.json())?.ok !== true) {
          throw new Error("Unconfirmed address save");
        }
      } catch {
        if (mountedRef.current && !accountSignal.aborted) {
          setSaveError("We couldn't confirm the save. Check your saved address later. Try again or uncheck save to continue.");
        }
        return;
      } finally {
        savingRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
    }

    if (!mountedRef.current || accountSignal.aborted) return;
    onConfirm(address);
  }

  if (accountChanged) {
    return (
      <div role="alert" className="space-y-3 text-sm">
        <p>Your account changed. Reload this page before continuing.</p>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Reload page</button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-10 bg-neutral-200 rounded-md" />
        <div className="h-10 bg-neutral-200 rounded-md" />
        <div className="h-10 bg-neutral-200 rounded-md" />
      </div>
    );
  }

  return (
    <form ref={formRef} noValidate onSubmit={handleSubmit} className="space-y-4">
      {loadFailed && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>We couldn&apos;t load your saved address. Enter one below or try again. A saved address will replace what you enter.</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={saving}
            onClick={() => {
              if (savingRef.current || accountChanged || accountSignal.aborted) return;
              setSaveAddress(false);
              setSaveError(null);
              setLoadFailed(false);
              setLoading(true);
              // Cancel on unmount just like the initial read. Loading an
              // address does not grant permission to save future edits.
              setRetry(previous => previous + 1);
            }}
          >
            Try again
          </button>
        </div>
      )}
      <fieldset disabled={saving} className="min-w-0 space-y-4">
      {/* Full name */}
      <div>
        <label htmlFor="sa-name" className="block text-sm font-medium text-neutral-700 mb-1">Full name</label>
        <input
          id="sa-name"
          type="text"
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={Boolean(errors.name)}
          aria-describedby={errors.name ? "sa-name-error" : undefined}
          className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
        />
        {errors.name && <p id="sa-name-error" role="alert" className="text-sm text-red-600 mt-1">{errors.name}</p>}
      </div>

      {/* Address line 1 */}
      <div>
        <label htmlFor="sa-line1" className="block text-sm font-medium text-neutral-700 mb-1">Address</label>
        <input
          id="sa-line1"
          type="text"
          autoComplete="address-line1"
          value={line1}
          onChange={(e) => setLine1(e.target.value)}
          aria-invalid={Boolean(errors.line1)}
          aria-describedby={errors.line1 ? "sa-line1-error" : undefined}
          className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
        />
        {errors.line1 && <p id="sa-line1-error" role="alert" className="text-sm text-red-600 mt-1">{errors.line1}</p>}
      </div>

      {/* Address line 2 */}
      <div>
        <label htmlFor="sa-line2" className="block text-sm font-medium text-neutral-700 mb-1">Address line 2</label>
        <input
          id="sa-line2"
          type="text"
          autoComplete="address-line2"
          value={line2}
          onChange={(e) => setLine2(e.target.value)}
          aria-invalid={Boolean(errors.line2)}
          aria-describedby={errors.line2 ? "sa-line2-error" : undefined}
          placeholder="Apt, suite, etc."
          className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
        />
        {errors.line2 && <p id="sa-line2-error" role="alert" className="text-sm text-red-600 mt-1">{errors.line2}</p>}
      </div>

      {/* City + State + ZIP row */}
      <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3">
        <div>
          <label htmlFor="sa-city" className="block text-sm font-medium text-neutral-700 mb-1">City</label>
          <input
            id="sa-city"
            type="text"
          autoComplete="address-level2"
          value={city}
          onChange={(e) => setCity(e.target.value)}
          aria-invalid={Boolean(errors.city)}
          aria-describedby={errors.city ? "sa-city-error" : undefined}
          className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
        />
          {errors.city && <p id="sa-city-error" role="alert" className="text-sm text-red-600 mt-1">{errors.city}</p>}
        </div>
        <div>
          <label htmlFor="sa-state" className="block text-sm font-medium text-neutral-700 mb-1">State</label>
          <span className="relative block">
          <select
            id="sa-state"
            autoComplete="address-level1"
            value={state}
            onChange={(e) => setState(e.target.value)}
            aria-invalid={Boolean(errors.state)}
            aria-describedby={errors.state ? "sa-state-error" : undefined}
            className="w-full appearance-none rounded-md border border-neutral-200 bg-white py-2 pl-3 pr-9 text-sm"
          >
            <option value="">Select...</option>
            {US_STATES.map((s) => (
              <option key={s.code} value={s.code}>{s.name}</option>
            ))}
          </select>
            <ChevronDown size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500" />
          </span>
          {errors.state && <p id="sa-state-error" role="alert" className="text-sm text-red-600 mt-1">{errors.state}</p>}
        </div>
        <div className="col-span-2 sm:col-span-1">
          <label htmlFor="sa-zip" className="block text-sm font-medium text-neutral-700 mb-1">ZIP code</label>
          <input
            id="sa-zip"
            type="text"
            autoComplete="postal-code"
            inputMode="text"
            maxLength={10}
            value={postalCode}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, "").slice(0, 9);
              setPostalCode(digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits);
            }}
            aria-invalid={Boolean(errors.postalCode)}
            aria-describedby={errors.postalCode ? "sa-zip-error" : undefined}
            className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
          />
          {errors.postalCode && <p id="sa-zip-error" role="alert" className="text-sm text-red-600 mt-1">{errors.postalCode}</p>}
        </div>
      </div>

      {/* Phone */}
      <div>
        <label htmlFor="sa-phone" className="block text-sm font-medium text-neutral-700 mb-1">Phone <span className="font-normal text-neutral-500">(optional, for delivery questions)</span></label>
        <input
          id="sa-phone"
          type="tel"
          autoComplete="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          aria-invalid={Boolean(errors.phone)}
          aria-describedby={errors.phone ? "sa-phone-error" : undefined}
          placeholder="555-123-4567"
          className="w-full rounded-md border border-neutral-200 bg-white px-3 py-2 text-sm"
        />
        {errors.phone && <p id="sa-phone-error" role="alert" className="text-sm text-red-600 mt-1">{errors.phone}</p>}
      </div>

      {/* Save checkbox */}
      {isSignedIn && (
        <label className="flex items-center gap-2 text-sm text-neutral-600 mt-4 cursor-pointer">
          <input
            type="checkbox"
            checked={saveAddress}
            onChange={(e) => {
              setSaveAddress(e.target.checked);
              if (!e.target.checked) setSaveError(null);
            }}
            className="h-4 w-4 rounded border-neutral-300 text-neutral-900 accent-[#2C1F1A] focus:ring-neutral-300"
          />
          Save this address for future orders
        </label>
      )}
      </fieldset>
      {saveError && (
        <p id="sa-save-error" role="alert" className="text-sm text-red-600">
          {saveError}
        </p>
      )}

      {/* Buttons */}
      <div className="flex items-center justify-between gap-3 pt-2">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className="-ml-2 inline-flex min-h-11 shrink-0 items-center whitespace-nowrap px-2 text-sm text-neutral-600 hover:text-neutral-900"
          >
            ← Back
          </button>
        ) : null}
        <button
          type="submit"
          disabled={saving}
          className={`btn btn-primary w-full ${onBack ? "sm:w-auto" : ""}`}
        >
          {saving ? "Saving..." : "Continue to shipping"}
        </button>
      </div>
    </form>
  );
}

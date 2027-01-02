"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { ChevronDown } from "@/components/icons";
import { STATE_CODES, US_STATES } from "@/lib/usStates";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";
import { checkoutSignal } from "@/lib/checkoutRequest";
import { addressLengthErrors, validCheckoutDestination } from "@/lib/checkoutAddress";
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
  oneTimeAddress?: boolean;
  onChooseOneTime?: () => void;
};

type FieldErrors = Partial<Record<keyof ShippingAddress, string>>;

// Saved numbers can arrive as +15125550199. Show US numbers the way people
// write them; anything else is left exactly as entered.
export function formatUsPhoneForInput(value: string): string {
  const digits = value.replace(/\D/gu, "");
  const hasUsPrefix = digits.length === 11 && digits.startsWith("1");
  if (value.includes("+") && !hasUsPrefix) return value;
  const national = hasUsPrefix ? digits.slice(1) : digits;
  if (national.length !== 10 || !/^[\d\s()+.-]+$/u.test(value.trim())) return value;
  return `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`;
}

function accountIssue(status: number) {
  return status === 401 || status === 403 || status === 409 ? status : null;
}

function readSavedAddress(viewerId: string | null, signal?: AbortSignal) {
  return fetch("/api/account/shipping-address", {
    headers: { [RENDERED_ACCOUNT_HEADER]: viewerId ?? "" },
    redirect: "error", cache: "no-store", signal,
  });
}

export default function ShippingAddressForm({
  onConfirm, onBack, isSignedIn, viewerId, initialAddress = null, oneTimeAddress = false, onChooseOneTime,
}: Props) {
  // Retain only the one-time choice when an unsubmitted form is reopened.
  // An address already confirmed for this checkout still wins.
  const [reopenOneTime] = useState(oneTimeAddress && !initialAddress);
  const [name, setName] = useState(initialAddress?.name ?? "");
  const [line1, setLine1] = useState(initialAddress?.line1 ?? "");
  const [line2, setLine2] = useState(initialAddress?.line2 ?? "");
  const [city, setCity] = useState(initialAddress?.city ?? "");
  const [state, setState] = useState(initialAddress?.state ?? "");
  const [postalCode, setPostalCode] = useState(initialAddress?.postalCode ?? "");
  const [phone, setPhone] = useState(formatUsPhoneForInput(initialAddress?.phone ?? ""));
  // A checkout draft can be a one-off destination or a recovered payment
  // address. Ask before saving it to the account on Back or Change.
  const [saveAddress, setSaveAddress] = useState(!initialAddress && !reopenOneTime);
  // A failed read is not the same as "no saved address". Say so, offer a
  // retry, and don't default to overwriting an address we couldn't see.
  const [accountError, setAccountError] = useState<number | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [addressChoice, setAddressChoice] = useState<"clear" | "replace" | "empty" | null>(initialAddress || reopenOneTime ? "replace" : null);
  const selectionRef = useRef<AbortController | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loading, setLoading] = useState(isSignedIn && !initialAddress);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  // If the buyer goes Back while the address is saving, the form unmounts;
  // a late answer must not push checkout forward again.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      selectionRef.current?.abort();
    };
  }, []);

  // An explicit selection or retry copies the saved address over every
  // field, blank ones included, so a retry never mixes it with a draft typed
  // while the first read was failing.
  const loadSavedAddress = useCallback(async (signal: AbortSignal, replace = false): Promise<boolean> => {
    try {
      const res = await readSavedAddress(viewerId, checkoutSignal("standard", signal) ?? signal);
      if (!res.ok) {
        if (!signal.aborted) {
          setAccountError(accountIssue(res.status));
          setLoadFailed(true);
          setSaveAddress(false);
        }
        return false;
      }
      const data = await res.json();
      if (signal.aborted) return false;
      if ((replace || reopenOneTime) && data?.accountConfirmed !== true) {
        // A previous server version may not have checked the rendered account.
        setAccountError(409);
        setSaveAddress(false);
        return false;
      }
      // Check the account on reopen without prefilling the profile.
      if (reopenOneTime && !replace) return false;
      setLoadFailed(false);
      const fields: Array<[unknown, (value: string) => void]> = [
        [data.name, setName],
        [data.line1, setLine1],
        [data.line2, setLine2],
        [data.city, setCity],
        [data.state, setState],
        [data.postalCode, setPostalCode],
        [typeof data.phone === "string" ? formatUsPhoneForInput(data.phone) : data.phone, setPhone],
      ];
      // With no saved address there is nothing to replace the draft with.
      const hasSaved = fields.some(([value]) => typeof value === "string" && value);
      if (replace && fields.every(([value]) => value == null || value === "")) {
        setAddressChoice("empty");
        return false;
      }
      if (replace) {
        // Never overwrite a complete checkout draft with a partial record.
        if (!validCheckoutDestination(data)) {
          setLoadFailed(true);
          setSaveAddress(false);
          return false;
        }
        setErrors({});
        setSaveError(null);
      }
      if (hasSaved) setAddressChoice("clear");
      for (const [value, set] of fields) {
        if (typeof value === "string" && value) set(value);
        else if (replace) set("");
      }
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return false;
      if (!signal.aborted) {
        setLoadFailed(true);
        setSaveAddress(false);
      }
      return false;
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [viewerId, reopenOneTime]);

  useEffect(() => {
    if (!isSignedIn || initialAddress) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    void loadSavedAddress(controller.signal);
    return () => controller.abort();
    // Only the first mount reads the saved address; a supplied address wins.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSignedIn, loadSavedAddress]);

  function validate(address: ShippingAddress): FieldErrors {
    const e: FieldErrors = addressLengthErrors(address);
    if (!address.name) e.name = "Full name is required";
    if (!address.line1) e.line1 = "Address is required";
    if (!address.city) e.city = "City is required";
    if (!state || !STATE_CODES.has(state as typeof US_STATES[number]["code"])) e.state = "Select a state";
    if (!/^\d{5}(-\d{4})?$/.test(postalCode)) e.postalCode = "Enter a valid ZIP code";
    return e;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (savingRef.current || accountError) return;
    const address: ShippingAddress = {
      name: name.trim(),
      line1: line1.trim(),
      line2: line2.trim(),
      city: city.trim(),
      state,
      postalCode,
      phone: phone.trim(),
    };
    const fieldErrors = validate(address);
    setErrors(fieldErrors);
    setSaveError(null);
    if (Object.keys(fieldErrors).length > 0) return;

    if (isSignedIn && saveAddress) {
      savingRef.current = true;
      setSaving(true);
      const unconfirmed = "We couldn't confirm this address was saved. Try again or uncheck save to continue.";
      try {
        const res = await fetch("/api/account/shipping-address", {
          method: "PUT",
          redirect: "error",
          signal: checkoutSignal("standard"),
          headers: { "Content-Type": "application/json", [RENDERED_ACCOUNT_HEADER]: viewerId ?? "" },
          body: JSON.stringify(address),
        });
        if (!mountedRef.current) return;
        if (!res.ok) {
          const issue = accountIssue(res.status);
          if (issue) { setAccountError(issue); return; }
          setSaveError("We couldn't save this address. Try again or uncheck save to continue.");
          return;
        }
        const result = await res.json().catch(() => null);
        if (result?.ok !== true) {
          if (mountedRef.current) setSaveError(unconfirmed);
          return;
        }
      } catch (err) {
        if (!mountedRef.current) return;
        console.error("Failed to save shipping address:", err);
        setSaveError(unconfirmed);
        return;
      } finally {
        savingRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
    }

    if (!mountedRef.current) return;
    onConfirm(address);
  }

  // Only restore the edits already in this form. Do not import a different
  // saved address, replay the write or advance past review on a retry.
  async function recheckAccount() {
    if (!viewerId || !accountError || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    const failed = "We couldn’t confirm your account. Try again in a moment.";
    try {
      const res = await readSavedAddress(viewerId, checkoutSignal("standard"));
      const result = res.ok ? await res.json() : null;
      if (!mountedRef.current) return;
      if (result?.accountConfirmed !== true) {
        setAccountError(accountIssue(res.status) ?? accountError);
        setSaveError(failed);
        return;
      }
      setSaveAddress(false);
      setLoadFailed(false);
      setAccountError(null);
    } catch {
      if (mountedRef.current) setSaveError(failed);
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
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

  const hasDraft = Boolean(name || line1 || line2 || city || state || postalCode || phone);
  if (accountError) {
    return (
      <div className="space-y-4">
        <p role="alert" className="text-sm text-neutral-800">
          {accountError === 401
            ? "Sign in again with the same account to continue."
            : "We couldn’t confirm your account. Check again or reload the page."}
        </p>
        {accountError === 401 && (
          <a href="/sign-in" target="_blank" rel="noopener noreferrer" className="inline-block text-sm underline">
            Sign in (new tab)
          </a>
        )}
        {hasDraft && (
          <p className="text-sm text-neutral-600">
            Your address is hidden. Check your account again to return to your edits. Reloading clears them.
          </p>
        )}
        {saveError && <p role="alert" className="text-sm text-red-700">{saveError}</p>}
        <div className="flex flex-wrap items-center gap-3">
          {onBack && <button type="button" onClick={onBack} className="btn btn-secondary">Back</button>}
          {hasDraft && viewerId && (
            <button type="button" disabled={saving} onClick={recheckAccount} className="btn btn-primary">
              {saving ? "Checking…" : "Check account again"}
            </button>
          )}
          <button type="button" onClick={() => window.location.reload()} className={hasDraft ? "btn btn-secondary" : "btn btn-primary"}>
            Reload page
          </button>
        </div>
      </div>
    );
  }

  async function chooseSaved() {
    if (savingRef.current) return;
    savingRef.current = true;
    const controller = new AbortController();
    selectionRef.current = controller;
    setLoadFailed(false);
    setLoading(true);
    try {
      const loaded = await loadSavedAddress(controller.signal, true);
      // Restore the fresh-checkout default only after an initial empty retry.
      if (loaded && mountedRef.current) setSaveAddress(!addressChoice && !hasDraft);
    } finally {
      savingRef.current = false;
      selectionRef.current = null;
    }
  }

  function clearForOneOrder() {
    if (savingRef.current) return;
    for (const set of [setName, setLine1, setLine2, setCity, setState, setPostalCode, setPhone]) set("");
    setSaveAddress(false);
    setErrors({});
    setSaveError(null);
    setAddressChoice("replace");
    onChooseOneTime?.();
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      {loadFailed && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>We couldn&apos;t load your saved address. {hasDraft
            ? "You can keep this address or replace it with your saved one."
            : "Enter one below or try again."}</span>
          <button
            type="button"
            disabled={saving}
            className="btn btn-secondary btn-sm"
            onClick={chooseSaved}
          >
            {hasDraft ? "Replace with saved address" : "Try again"}
          </button>
        </div>
      )}
      {!loadFailed && isSignedIn && viewerId && addressChoice && !saving && (
        addressChoice === "empty" ? (
          <p role="status" className="text-sm text-neutral-600">No saved address found. Your entries are unchanged.</p>
        ) : (
          // Keep opposite actions in separate positions. A second tap on Clear
          // must not put the saved address back into a one-time checkout.
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary btn-sm disabled:opacity-50"
              disabled={addressChoice !== "clear"} onClick={clearForOneOrder}>
              Clear fields for a one-time address
            </button>
            <button type="button" className="btn btn-secondary btn-sm disabled:opacity-50"
              disabled={addressChoice !== "replace"} onClick={chooseSaved}>
              Replace with saved address
            </button>
          </div>
        )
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
          placeholder="Apt, suite, etc."
          aria-invalid={Boolean(errors.line2)}
          aria-describedby={errors.line2 ? "sa-line2-error" : undefined}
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
          placeholder="555-123-4567"
          aria-invalid={Boolean(errors.phone)}
          aria-describedby={errors.phone ? "sa-phone-error" : undefined}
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

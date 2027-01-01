"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import ActionForm, { SubmitButton } from "@/components/ActionForm";
import ProfileAvatarUploader from "@/components/ProfileAvatarUploader";
import { ChevronRight, Store } from "@/components/icons";
import { safeStripeRedirectUrl } from "@/lib/stripeRedirect";
import { US_STATES, normalizeUsState } from "@/lib/usStates";
import { saveStep1, saveStep2, advanceStep, completeOnboarding } from "./actions";

interface Props {
  /** Scopes the unsaved-avatar draft to this shop, so another account's
   * draft image is never restored here. */
  sellerId: string;
  initialStep: number;
  displayName: string;
  bio: string | null;
  tagline: string | null;
  avatarImageUrl: string | null;
  yearsInBusiness: number | null;
  city: string | null;
  state: string | null;
  returnPolicy: string | null;
  shippingPolicy: string | null;
  acceptsCustomOrders: boolean;
  /** Stripe account ID exists (but may not be fully set up) */
  hasStripeAccount: boolean;
  /** The linked Stripe account can accept charges */
  chargesEnabled: boolean;
  refreshUnavailable?: boolean;
  stripeReturn?: boolean;
  listingCount: number;
  latestListing: { id: string; title: string; status: string } | null;
  /** Owner delivery configuration. Individual packages and carrier rates can still be unavailable. */
  deliveryReady: boolean;
  reviewPackages: boolean;
  needsLiveRateOrigin: boolean;
}

// Keep drafts editable before hydration. Outside a dialog the form's
// native submit cannot navigate with named fields in the URL.
const subscribe = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

const TOTAL_STEPS = 5;
const SHOP_REVIEW = "Your saved shop details changed. Review the updated fields and save again.";

export default function OnboardingWizard({
  sellerId,
  initialStep,
  displayName,
  bio,
  tagline,
  avatarImageUrl,
  yearsInBusiness,
  city,
  state,
  returnPolicy,
  shippingPolicy,
  acceptsCustomOrders,
  hasStripeAccount,
  chargesEnabled,
  refreshUnavailable = false,
  stripeReturn = false,
  listingCount,
  deliveryReady,
  reviewPackages,
  needsLiveRateOrigin,
  latestListing,
}: Props) {
  const router = useRouter();
  const ready = useSyncExternalStore(subscribe, clientReady, serverReady);
  const [step, setStep] = useState(initialStep);
  const [loading, setLoading] = useState(false);
  const [connectingStripe, setConnectingStripe] = useState(false);
  const checkReturn = stripeReturn && hasStripeAccount && !chargesEnabled;
  const [returnStatus, setReturnStatus] = useState<"checking" | "failed" | "done">("checking");
  const statusUnavailable = refreshUnavailable || (checkReturn && returnStatus === "failed");
  const checkingStripe = checkReturn && returnStatus === "checking";
  const [actionError, setActionError] = useState<string | null>(null);

  // The uncontrolled form can outlive a refresh. Compare each field with
  // what was saved at mount, not whatever happens to be saved on Back.
  const stateCode = normalizeUsState(state);
  const savedShop: Record<string, string> = {
    city: city ?? "", state: stateCode || state || "",
    yearsInBusiness: String(yearsInBusiness ?? ""),
    returnPolicy: (returnPolicy ?? "").replace(/\r\n?/g, "\n"),
    shippingPolicy: (shippingPolicy ?? "").replace(/\r\n?/g, "\n"),
    acceptsCustomOrders: acceptsCustomOrders ? "on" : "",
  };
  const shopForm = useRef<HTMLFormElement | null>(null);
  type ShopBase = { saved: typeof savedShop; conflicts: Set<string> };
  const shopBases = useRef(new WeakMap<HTMLFormElement, ShopBase>());
  const [shopDraft, setShopDraft] = useState<{
    sellerId: string; base: Record<string, string | null>; fields: typeof savedShop; revision: number;
  } | null>(null);
  const draft = shopDraft?.sellerId === sellerId ? shopDraft : null;
  const reviewAlert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (actionError === SHOP_REVIEW) reviewAlert.current?.focus();
  }, [actionError, draft?.revision]);

  const edits: Record<string, string> = {};
  const conflicts: Record<string, string> = {};
  if (draft) {
    for (const [key, saved] of Object.entries(savedShop)) {
      const value = draft.fields[key];
      if (value === draft.base[key] || value === saved) continue;
      if (saved === draft.base[key]) edits[key] = value;
      else conflicts[key] = value;
    }
  }
  function rememberShop({ saved: base, conflicts: shown }: ShopBase, data: FormData) {
    const original: Record<string, string | null> = { ...base };
    const fields: typeof savedShop = {};
    // Keep only the six editable shop fields. A second Back does not discard
    // a conflicting edit unless the maker has changed that field again.
    for (const name of Object.keys(savedShop)) {
      fields[name] = String(data.get(name) ?? "");
      // A second refresh can undo a change while its conflict is on screen.
      // Keep that edit available to copy, never as a replacement for newer data.
      if (draft && shown.has(name) && fields[name] === base[name]) {
        fields[name] = draft.fields[name];
        original[name] = null;
      }
      if (fields[name] === savedShop[name]) original[name] = fields[name];
      else if (fields[name] !== base[name] && savedShop[name] !== base[name]) original[name] = null;
    }
    setShopDraft({ sellerId, base: original, fields, revision: (draft?.revision ?? 0) + 1 });
  }

  function shopValue(key: string, saved: string | number | null) {
    return edits[key] ?? saved ?? "";
  }

  const profileForm = useRef<HTMLFormElement>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  useEffect(() => {
    const form = profileForm.current;
    if (!form) return;
    const busy = new Set<string>();
    function onBusy(event: Event) {
      const detail = (event as CustomEvent<{ id: string; busy: boolean }>).detail;
      if (!detail?.id) return;
      if (detail.busy) busy.add(detail.id);
      else busy.delete(detail.id);
      setPhotoBusy(busy.size > 0);
    }
    form.addEventListener("grainline:upload-busy", onBusy);
    return () => form.removeEventListener("grainline:upload-busy", onBusy);
  }, [step]);

  // A same-shop refresh updates these saved fields without remounting the wizard.
  const completed = {
    step1: profileStepFilled(bio, tagline, avatarImageUrl),
    step2: shopStepFilled(city, state),
  };

  // Step 1 of 4 fills a quarter of the bar.
  const progressPct = Math.round((step / (TOTAL_STEPS - 1)) * 100);
  const hasListing = listingCount > 0;
  const latestIsDraft = latestListing?.status === "DRAFT";
  const packageHref = listingCount > 1
    ? "/dashboard/listings?setup=packages"
    : latestListing?.status === "DRAFT"
      ? `/dashboard/listings/${latestListing.id}/edit?setup=draft-package#package`
      : latestListing?.status === "ACTIVE" ? "/dashboard/listings?status=active&setup=packages" : null;
  const packageGuidance = "Defaults in Shop settings apply only to blank package fields. To change a saved measurement, edit the listing.";
  const stripeReady = hasStripeAccount && chargesEnabled;
  const canComplete = stripeReady && listingCount > 0 && deliveryReady;
  const latestListingTitle = latestListing?.title?.trim() || "Your latest listing";

  useEffect(() => {
    // The page already checked the account. Allow one follow-up for a
    // hosted return, without spending Connect attempts on ordinary visits.
    if (!checkReturn) return;
    const controller = new AbortController();
    async function refreshStripeStatus() {
      setReturnStatus("checking");
      try {
        const res = await fetch("/api/stripe/connect/status", {
          cache: "no-store",
          headers: { "X-Setup-Shop": sellerId },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error("Status unavailable");
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (data?.hasStripeAccount !== true || typeof data.chargesEnabled !== "boolean") {
          throw new Error("Status unavailable");
        }
        setReturnStatus("done");
        if (data.chargesEnabled || refreshUnavailable) {
          // A browser reply can outlive a link change. Re-read the current
          // owner's state instead of caching a positive result in the wizard.
          router.replace("/dashboard/onboarding", { scroll: false });
        }
      } catch {
        if (!controller.signal.aborted) {
          setReturnStatus("failed");
        }
      }
    }
    void refreshStripeStatus();
    return () => {
      controller.abort();
    };
  }, [checkReturn, refreshUnavailable, router, sellerId]);

  async function advance(targetStep: number) {
    if (loading) return;
    setLoading(true);
    setActionError(null);
    try {
      const result = await advanceStep(targetStep, sellerId);
      if (!result.ok) {
        setActionError(result.error);
        return;
      }
      if (targetStep === 3) setShopDraft(null);
      setStep(targetStep);
    } catch {
      setActionError("We couldn’t confirm your progress. Refresh before trying again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleStep1Submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!ready || loading || photoBusy) return;
    await saveStep1Form(e.currentTarget);
  }

  async function saveStep1Form(form: HTMLFormElement) {
    const formData = new FormData(form);
    setLoading(true);
    setActionError(null);
    try {
      const result = await saveStep1(formData, sellerId);
      if (!result.ok) {
        setActionError(result.error);
        return;
      }
      try {
        // The uploader keeps its unsaved draft under this shop's key; clear it
        // once saved so a later visit can't restore an image removed since.
        window.sessionStorage.removeItem(`grainline:onboarding:avatarImageUrl:${sellerId}`);
        window.sessionStorage.removeItem("grainline:onboarding:avatarImageUrl");
      } catch {
        // Draft cleanup is best effort.
      }
      setStep(2);
    } catch {
      setActionError("We couldn’t confirm your profile changes. Refresh before trying again.");
    } finally {
      setLoading(false);
    }
  }

  // Skip moves on without saving: half-finished edits on this step stay
  // unsaved, and its checkmark reflects only what was saved before.
  async function handleStep1Skip() {
    if (photoBusy) return;
    await advance(2);
  }

  async function handleStep2Submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!ready || loading) return;
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    const openShipping = submitter instanceof HTMLButtonElement &&
      submitter.name === "next" && submitter.value === "shipping";
    await saveStep2Form(e.currentTarget, openShipping);
  }

  async function saveStep2Form(form: HTMLFormElement, openShipping: boolean) {
    const formData = new FormData(form);
    // A refresh can update saved props without replacing the browser's inputs.
    // Remount with the merged values and let the maker check them before saving.
    const base = shopBases.current.get(form);
    if (base && Object.entries(savedShop).some(([name, saved]) =>
      saved !== base.saved[name] && saved !== (formData.get(name) ?? "")
    )) {
      rememberShop(base, formData);
      setActionError(SHOP_REVIEW);
      return;
    }
    setLoading(true);
    setActionError(null);
    try {
      const result = await saveStep2(formData, sellerId);
      if (!result.ok) {
        setActionError(result.error);
        return;
      }
      setShopDraft(null);
      if (openShipping) router.push("/dashboard/seller?section=shipping&from=setup");
      else setStep(3);
    } catch {
      setActionError("We couldn't confirm your shop changes. Reload this page to check them before trying again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleStep2Skip() {
    await advance(3);
  }

  async function handleConnectStripe() {
    setConnectingStripe(true);
    setActionError(null);
    try {
      const res = await fetch("/api/stripe/connect/create", {
        method: "POST",
        headers: { "content-type": "application/json", "X-Setup-Shop": sellerId },
        body: JSON.stringify({ returnUrl: "/dashboard/onboarding?stripe_return=1" }),
      });
      const data = await res.json();
      const redirectUrl = safeStripeRedirectUrl(data.url);
      if (res.ok && redirectUrl) {
        window.location.href = redirectUrl;
        return;
      }
      setActionError(typeof data.error === "string" ? data.error : "We couldn't start Stripe setup. Please try again.");
      setConnectingStripe(false);
    } catch {
      setActionError("We couldn't start Stripe setup. Please try again.");
      setConnectingStripe(false);
    }
  }

  const inputClass =
    "w-full rounded-md border border-neutral-200 px-3 py-2 text-sm";
  // The site's pill buttons.
  const btnPrimary = "btn btn-primary flex-1 min-h-[44px]";
  const btnSecondary = "btn btn-secondary flex-1 min-h-[44px]";

  return (
    <div className="min-h-[100svh] bg-[#F7F5F0] flex flex-col items-center justify-start py-12 px-4">
      <div className="w-full max-w-xl">
        {/* Action errors */}
        {actionError && (
          <div role="alert" ref={reviewAlert} tabIndex={actionError === SHOP_REVIEW ? -1 : undefined}
            className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {actionError}
          </div>
        )}

        {/* Progress bar — visible on steps 1–4 */}
        {step > 0 && step < TOTAL_STEPS && (
          <div className="mb-6">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs text-neutral-500">Step {step} of {TOTAL_STEPS - 1}</span>
            </div>
            <div className="h-1.5 bg-[#EAE4D9] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#2C1F1A] transition-[width] duration-500"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {/* ── Step 0: Welcome ─────────────────────────────────── */}
        {step === 0 && (
          <div className="card-section p-8 text-center">
            <div className="flex justify-center mb-4 text-neutral-600"><Store size={48} /></div>
            <h1 className="text-2xl font-semibold font-display mb-2">
              Welcome to Grainline, {displayName}!
            </h1>
            <p className="text-neutral-600 mb-5">
              Let&apos;s get your shop set up. It takes about 5 minutes.
            </p>
            <ol className="mx-auto mb-8 max-w-xs space-y-2 text-left text-sm text-neutral-700">
              {["Name your shop and add a photo", "Say where you work and your policies", "Connect payouts with Stripe", "List your first piece"].map((label, index) => (
                <li key={label} className="flex items-center gap-3">
                  <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#EFEAE0] text-xs font-semibold text-[#2C1F1A]">{index + 1}</span>
                  {label}
                </li>
              ))}
            </ol>
            <button
              onClick={() => advance(1)}
              disabled={loading}
              className="btn btn-primary group inline-flex items-center justify-center gap-1 px-8 min-h-[44px]"
            >
              {loading ? "Loading…" : (
                <>
                  Get Started
                  <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                </>
              )}
            </button>
          </div>
        )}

        {/* ── Step 1: Your Profile ─────────────────────────────── */}
        {step === 1 && (
          <div className="card-section p-8">
            <h2 className="text-xl font-semibold font-display mb-1">Your Profile</h2>
            <p className="text-sm text-neutral-500 mb-6">
              This is how buyers will know you. Tell them about your craft.
            </p>
            <form ref={profileForm} method="dialog" onSubmit={handleStep1Submit} className="space-y-5">
              <div>
                <label className="block text-sm font-medium mb-1" htmlFor="displayName">
                  Shop name
                </label>
                <input
                  id="displayName"
                  name="displayName"
                  disabled={loading}
                  type="text"
                  autoComplete="off"
                  defaultValue={displayName}
                  maxLength={100}
                  required
                  className={inputClass}
                  placeholder="e.g. Hollis Woodworks"
                />
                <p className="mt-1 text-xs text-neutral-500">Buyers see this on your shop and every listing. Your own name works too.</p>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1" htmlFor="tagline">
                  Tagline{" "}
                  <span className="text-neutral-500 font-normal">(optional)</span>
                </label>
                <input
                  id="tagline"
                  name="tagline"
                  disabled={loading}
                  type="text"
                  autoComplete="off"
                  defaultValue={tagline ?? ""}
                  maxLength={100}
                  className={inputClass}
                  placeholder="e.g. Handcrafted from reclaimed oak"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1" htmlFor="bio">
                  Bio{" "}
                  <span className="text-neutral-500 font-normal">(optional)</span>
                </label>
                <textarea
                  id="bio"
                  name="bio"
                  disabled={loading}
                  autoComplete="off"
                  defaultValue={bio ?? ""}
                  maxLength={500}
                  rows={4}
                  className={inputClass}
                  placeholder="Tell buyers about yourself and your craft…"
                />
              </div>

              <fieldset disabled={loading} className="min-w-0">
                <legend className="block text-sm font-medium mb-2">
                  Profile Photo{" "}
                  <span className="text-neutral-500 font-normal">(optional)</span>
                </legend>
                <ProfileAvatarUploader key={avatarImageUrl ?? "none"} initialUrl={avatarImageUrl} storageKey={`grainline:onboarding:avatarImageUrl:${sellerId}`} />
              </fieldset>
              {photoBusy && (
                <p role="status" className="text-sm text-neutral-600">Finish editing or uploading your photo to continue.</p>
              )}

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleStep1Skip}
                  disabled={loading || photoBusy}
                  className={btnSecondary}
                >
                  Skip for now
                </button>
                <button type="submit" disabled={!ready || loading || photoBusy} className={`group inline-flex items-center gap-1 ${btnPrimary}`}>
                  {loading ? "Saving…" : (
                    <>
                      Save & Continue
                      <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* ── Step 2: Your Shop ────────────────────────────────── */}
        {step === 2 && (
          <div className="card-section p-8">
            <button
              type="button"
              onClick={() => {
                const form = shopForm.current;
                const base = form && shopBases.current.get(form);
                if (form && base) rememberShop(base, new FormData(form));
                setActionError(null);
                setStep(1);
              }}
              disabled={loading}
              className="text-sm text-neutral-500 hover:text-neutral-700 mb-4 block"
            >
              ← Back
            </button>
            <h2 className="text-xl font-semibold font-display mb-1">Your Shop</h2>
            <p className="text-sm text-neutral-500 mb-6">
              Help buyers know what to expect when shopping with you.
            </p>
            {Object.keys(conflicts).length > 0 && (
              <div role="alert" className="mb-4 text-sm">
                Some details changed elsewhere. Check these fields before saving.
                You can copy your earlier edits from here.
                {Object.entries(conflicts).map(([name, text]) => (
                  <p key={name} className="whitespace-pre-wrap wrap-anywhere">
                    <strong>{name.replace(/[A-Z]/g, letter => " " + letter.toLowerCase())}</strong>{" "}
                    {text || "(cleared)"}
                  </p>
                ))}
              </div>
            )}
            <form key={draft?.revision ?? 0} ref={node => {
              shopForm.current = node;
              if (node && !shopBases.current.has(node)) {
                shopBases.current.set(node, { saved: savedShop, conflicts: new Set(Object.keys(conflicts)) });
              }
            }} method="dialog" onSubmit={handleStep2Submit} className="space-y-5">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium mb-1" htmlFor="city">
                    City{" "}
                    <span className="text-neutral-500 font-normal">(optional)</span>
                  </label>
                  <input
                    id="city"
                    name="city"
                    disabled={loading}
                    type="text"
                    autoComplete="address-level2"
                    defaultValue={shopValue("city", city)}
                    className={inputClass}
                    placeholder="Austin"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1" htmlFor="state">
                    State{" "}
                    <span className="text-neutral-500 font-normal">(optional)</span>
                  </label>
                  <select
                    id="state"
                    name="state"
                    disabled={loading}
                    autoComplete="address-level1"
                    defaultValue={shopValue("state", stateCode || state)}
                    className={inputClass}
                  >
                    <option value="">Choose</option>
                    {/* Shop settings also accepts free text for this public field. */}
                    {state && !stateCode && <option value={state}>{state} (current)</option>}
                    {US_STATES.map((option) => (
                      <option key={option.code} value={option.code}>{option.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1" htmlFor="yearsInBusiness">
                  Years in Business{" "}
                  <span className="text-neutral-500 font-normal">(optional)</span>
                </label>
                <input
                  id="yearsInBusiness"
                  name="yearsInBusiness"
                  disabled={loading}
                  type="number"
                  inputMode="numeric"
                  autoComplete="off"
                  min="0"
                  max="100"
                  defaultValue={shopValue("yearsInBusiness", yearsInBusiness)}
                  className={inputClass}
                  placeholder="e.g. 5"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1" htmlFor="returnPolicy">
                  Return policy
                </label>
                <textarea
                  id="returnPolicy"
                  name="returnPolicy"
                  disabled={loading}
                  autoComplete="off"
                  defaultValue={shopValue("returnPolicy", returnPolicy)}
                  maxLength={2000}
                  rows={3}
                  className={inputClass}
                  aria-describedby="returnPolicy-hint"
                />
                <p id="returnPolicy-hint" className="mt-1 text-xs text-neutral-600">
                  State whether you accept returns and under what conditions. For damage or a
                  significant difference from the listing, direct buyers to Grainline’s Case process.
                </p>
              </div>

              {/* Checkout needs a real delivery option, not just a policy note.
                  The options live in Shop settings, which also handles map and
                  address consent, so this links there instead of duplicating it. */}
              <div className={`rounded-xl px-4 py-3 text-sm ${deliveryReady ? "bg-green-50 text-green-900" : "bg-[#EFEAE0] text-neutral-800"}`}>
                <p className="font-medium">
                  {deliveryReady ? "Delivery method selected." : "How will buyers get their order?"}
                </p>
                <p className="mt-0.5 text-neutral-600">
                  {deliveryReady
                    ? reviewPackages
                      ? <>
                          For live rates, {needsLiveRateOrigin && "complete your ship-from address and "}
                          check the packed weight and dimensions on each listing.
                        </>
                      : "You can change shipping and pickup in Shop settings."
                    : "Choose a flat rate or local pickup. For live rates, add a ship-from address in Shop settings and check the packed weight and dimensions on each listing."}
                  {(!deliveryReady || reviewPackages) && (hasListing
                    ? ` ${packageGuidance}`
                    : " You can set package defaults in Shop settings.")}
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1" htmlFor="shippingPolicy">
                  Shipping Policy{" "}
                  <span className="text-neutral-500 font-normal">(optional)</span>
                </label>
                <textarea
                  id="shippingPolicy"
                  name="shippingPolicy"
                  disabled={loading}
                  autoComplete="off"
                  defaultValue={shopValue("shippingPolicy", shippingPolicy)}
                  maxLength={2000}
                  rows={3}
                  className={inputClass}
                  placeholder="e.g. Ships within 3 business days via UPS Ground."
                />
              </div>

              <div className="flex items-center gap-3">
                <input
                  id="acceptsCustomOrders"
                  name="acceptsCustomOrders"
                  disabled={loading}
                  type="checkbox"
                  defaultChecked={edits.acceptsCustomOrders === undefined ? acceptsCustomOrders : edits.acceptsCustomOrders === "on"}
                  className="h-5 w-5 rounded border-neutral-300 accent-[#2C1F1A]"
                />
                <label htmlFor="acceptsCustomOrders" className="text-sm font-medium">
                  I accept custom orders
                </label>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleStep2Skip}
                  disabled={loading}
                  className={btnSecondary}
                >
                  Skip for now
                </button>
                <button type="submit" disabled={!ready || loading} className={`group inline-flex items-center gap-1 ${btnPrimary}`}>
                  {loading ? "Saving…" : (
                    <>
                      Save & Continue
                      <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                    </>
                  )}
                </button>
              </div>
              {(!deliveryReady || needsLiveRateOrigin) && (
                <button
                  type="submit"
                  name="next"
                  value="shipping"
                  disabled={!ready || loading}
                  className="text-sm font-medium underline underline-offset-4"
                >
                  {needsLiveRateOrigin ? "Save and review delivery options" : "Save and set delivery options"}
                </button>
              )}
            </form>
          </div>
        )}

        {/* ── Step 3: Get Paid ─────────────────────────────────── */}
        {step === 3 && (
          <div className="card-section p-8">
            <button
              type="button"
              onClick={() => setStep(2)}
              disabled={loading}
              className="text-sm text-neutral-500 hover:text-neutral-700 mb-4 block"
            >
              ← Back
            </button>
            <h2 className="text-xl font-semibold font-display mb-1">Get Paid</h2>
            <p className="text-sm text-neutral-500 mb-6">
              Grainline uses Stripe to send you money when you make a sale. Stripe asks for your legal
              name, date of birth, address, part or all of your Social Security number, and the bank
              account for payouts. It takes a few minutes.
            </p>

            {stripeReady ? (
              // Fully connected and charges enabled
              <div className="flex items-center gap-3 rounded-md bg-green-50 border border-green-200 px-4 py-4 mb-6">
                <span className="text-green-600 text-lg">✓</span>
                <div>
                  <p className="font-medium text-green-800">Stripe Connected</p>
                  <p className="text-sm text-green-700">
                    Your shop can accept payments through Stripe.
                  </p>
                </div>
              </div>
            ) : hasStripeAccount ? (
              // Account exists but setup not complete
              <div className="space-y-3 mb-6">
                <div className="flex items-center gap-3 rounded-md bg-amber-50 border border-amber-200 px-4 py-3 mb-3">
                  <span className="text-amber-600 text-lg">⚠</span>
                  <div>
                    <p className="font-medium text-amber-800">{statusUnavailable ? "Stripe status unavailable" : "Stripe Setup Incomplete"}</p>
                    <p className="text-sm text-amber-700">
                      {statusUnavailable
                        ? "We couldn’t confirm your payment status. Refresh this page in a few minutes."
                        : "Your Stripe account is linked but isn’t ready to accept payments yet."}
                    </p>
                  </div>
                </div>
                <button
                  onClick={handleConnectStripe}
                  disabled={connectingStripe || loading || checkingStripe}
                  className="btn btn-primary group inline-flex w-full items-center justify-center gap-1 min-h-[44px]"
                >
                  {connectingStripe ? "Connecting…" : (
                    <>
                      Continue Stripe Setup
                      <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                    </>
                  )}
                </button>
              </div>
            ) : (
              // No Stripe account yet
              <div className="space-y-3 mb-6">
                <button
                  onClick={handleConnectStripe}
                  disabled={connectingStripe || loading || checkingStripe}
                  className="btn btn-primary group inline-flex w-full items-center justify-center gap-1 min-h-[44px]"
                >
                  {connectingStripe ? "Connecting…" : (
                    <>
                      Connect Stripe
                      <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                    </>
                  )}
                </button>
                <p className="text-xs text-neutral-500">
                  You can draft your first listing now, but Stripe must be fully connected before
                  onboarding can finish or any listing can publish.
                </p>
              </div>
            )}

            {checkingStripe && (
              <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-600">
                Checking your Stripe setup...
              </div>
            )}


            <button
              onClick={() => advance(4)}
              disabled={loading}
              className="btn btn-secondary group inline-flex w-full items-center justify-center gap-1 min-h-[44px]"
            >
              {loading
                ? "Loading…"
                : stripeReady
                ? (
                  <>
                    Continue
                    <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                  </>
                )
                : "Skip for now"}
            </button>
          </div>
        )}

        {/* ── Step 4: Your First Listing ───────────────────────── */}
        {step === 4 && (
          <div className="card-section p-8">
            <button
              type="button"
              onClick={() => setStep(3)}
              disabled={loading}
              className="text-sm text-neutral-500 hover:text-neutral-700 mb-4 block"
            >
              ← Back
            </button>
            <h2 className="text-xl font-semibold font-display mb-1">Your First Listing</h2>
            <p className="text-sm text-neutral-500 mb-6">
              Show buyers what you make. You can always add more later.
            </p>

            {hasListing ? (
              <>
                <div className="flex items-center gap-3 rounded-md bg-green-50 border border-green-200 px-4 py-4 mb-6">
                  <span className="text-green-600 text-lg">✓</span>
                  <div>
                    <p className="font-medium text-green-800">You&apos;ve saved a listing.</p>
                    <p className="text-sm text-green-700">
                      {listingCount} listing{listingCount !== 1 ? "s" : ""} saved, including drafts.
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => advance(5)}
                  disabled={loading}
                  className="btn btn-secondary group inline-flex w-full items-center justify-center gap-1 min-h-[44px]"
                >
                  {loading ? "Loading…" : (
                    <>
                      Continue
                      <ChevronRight size={14} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                    </>
                  )}
                </button>
              </>
            ) : (
              <>
                <Link
                  href="/dashboard/listings/new"
                  onClick={() => {
                    void advanceStep(5, sellerId);
                  }}
                  className="btn btn-primary group mb-3 inline-flex w-full items-center justify-center gap-1 min-h-[44px]"
                >
                  Create a Listing
                  <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                </Link>
                <button
                  type="button"
                  onClick={() => advance(5)}
                  disabled={loading}
                  className="btn btn-secondary w-full min-h-[44px]"
                >
                  {loading ? "Loading…" : "Skip for now"}
                </button>
              </>
            )}
          </div>
        )}

        {/* ── Step 5: All set! ─────────────────────────────────── */}
        {step === 5 && (
          <div className="card-section p-8 text-center">
            <div className="flex justify-center mb-4 text-neutral-600"><Store size={48} /></div>
            <h2 className="text-2xl font-semibold font-display mb-2">
              {canComplete ? "Ready to finish setup" : "Finish your shop setup"}
            </h2>
            <p className="text-neutral-600 mb-6">
              {canComplete
                ? "Check your listings in Workshop to see which pieces are live. Drafts stay private until you publish them."
                : "Check the items below to finish setup. You can still manage existing orders in the Workshop."}
            </p>

            <div className="text-left rounded-lg border border-neutral-200 divide-y divide-neutral-100 mb-8 overflow-hidden">
              <div className="flex items-center gap-3 px-4 py-3">
                <span className={completed.step1 ? "text-green-600 font-medium" : "text-neutral-300 font-medium"}>
                  {completed.step1 ? "✓" : "○"}
                </span>
                <span className="text-sm flex-1">Profile: display name, bio &amp; tagline</span>
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="btn btn-secondary btn-sm"
                >
                  Edit
                </button>
              </div>
              <div className="flex items-center gap-3 px-4 py-3">
                <span className={completed.step2 ? "text-green-600 font-medium" : "text-neutral-300 font-medium"}>
                  {completed.step2 ? "✓" : "○"}
                </span>
                <span className="text-sm flex-1">Shop: location &amp; policies</span>
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="btn btn-secondary btn-sm"
                >
                  Edit
                </button>
              </div>
              <div className="flex items-center gap-3 px-4 py-3">
                <span
                  className={
                    stripeReady
                      ? "text-green-600 font-medium"
                      : "text-neutral-300 font-medium"
                  }
                >
                  {stripeReady ? "✓" : "○"}
                </span>
                <span className="text-sm flex-1">Stripe payments enabled</span>
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="btn btn-secondary btn-sm"
                >
                  {stripeReady ? "View" : "Finish"}
                </button>
              </div>
              <div className="flex items-center gap-3 px-4 py-3">
                <span className={deliveryReady ? "text-green-600 font-medium" : "text-neutral-300 font-medium"}>
                  {deliveryReady ? "✓" : "○"}
                </span>
                <span className="text-sm flex-1">
                  {deliveryReady
                    ? "Delivery method selected"
                    : "Choose a flat rate or pickup, or check your ship-from address and package details."}
                  {needsLiveRateOrigin && ". Complete your ship-from address for live rates."}
                  {reviewPackages && hasListing && packageHref && (
                    <>
                      <span className="mt-1 block">{packageGuidance}</span>
                      <Link href={packageHref} prefetch={false} className="mt-1 block font-medium underline underline-offset-4">
                        {listingCount === 1 && latestIsDraft ? "Check draft package" : "Check listing packages"}
                      </Link>
                    </>
                  )}
                </span>
                <Link href="/dashboard/seller?section=shipping&from=setup" className="btn btn-secondary btn-sm shrink-0">
                  {deliveryReady ? "View" : "Set up"}
                </Link>
              </div>
              <div className="flex items-center gap-3 px-4 py-3">
                <span
                  className={
                    hasListing
                      ? "text-green-600 font-medium"
                      : "text-neutral-300 font-medium"
                  }
                >
                  {hasListing ? "✓" : "○"}
                </span>
                <span className="text-sm flex-1">
                  {latestListing
                    ? `${latestIsDraft ? "Latest draft" : "Latest listing"}: ${latestListingTitle}`
                    : hasListing ? "Listing saved" : "Create your first listing"}
                </span>
                {latestListing ? (
                  <Link
                    href={`/dashboard/listings/${latestListing.id}/edit`}
                    className="btn btn-secondary btn-sm"
                  >
                    {latestIsDraft ? "Open draft" : "Edit"}
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => setStep(4)}
                    className="btn btn-secondary btn-sm"
                  >
                    Create
                  </button>
                )}
              </div>
            </div>

            {!stripeReady && (
              <>
                <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  {statusUnavailable
                    ? "We couldn’t check your Stripe connection. Refresh this page to try again."
                    : "Finish Stripe setup before completing onboarding."}
                </div>
                <button
                  type="button"
                  onClick={handleConnectStripe}
                  disabled={connectingStripe || loading || checkingStripe}
                  className="btn btn-primary group mb-3 inline-flex w-full items-center justify-center gap-1 min-h-[44px]"
                >
                  {connectingStripe ? "Connecting…" : (
                    <>
                      Connect Stripe Payouts
                      <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                    </>
                  )}
                </button>
              </>
            )}

            <ActionForm
              action={() => completeOnboarding(sellerId)}
              successToast={null}
              connectionErrorMessage={{
                offline: "You’re offline. Reconnect and refresh before trying again.",
                unconfirmed: "We couldn’t confirm setup. Refresh before trying again.",
              }}
            >
              <SubmitButton
                disabled={loading || !canComplete}
                pendingLabel="Loading…"
                className="group inline-flex items-center justify-center gap-1 btn btn-primary w-full"
              >
                Finish setup
                <ChevronRight size={16} className="shrink-0 transition-transform duration-300 group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </SubmitButton>
            </ActionForm>
            {!canComplete && (
              <Link href="/dashboard" className="btn btn-secondary w-full mt-3">
                Go to Workshop
              </Link>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function profileStepFilled(bio: string | null, tagline: string | null, avatarImageUrl: string | null): boolean {
  return Boolean(bio?.trim() || tagline?.trim() || avatarImageUrl?.trim());
}

function shopStepFilled(city: string | null, state: string | null): boolean {
  return Boolean(city?.trim() && state?.trim());
}

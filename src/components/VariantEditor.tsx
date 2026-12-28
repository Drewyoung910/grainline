"use client";

import { useState, useCallback, useEffect, useId, useRef } from "react";
import { notifyFormDraftChange } from "@/lib/formDraftChange";
import {
  isVariantPriceDraftInvalid,
  optionPriceCents,
  serializeVariantGroups,
  variantGroupHasInput,
  variantOptionHasInput,
  VARIANT_PRICE_INPUT_PATTERN,
  type VariantGroupData,
  type VariantOptionData,
} from "@/lib/variantEditorState";
export type { VariantGroupData, VariantOptionData } from "@/lib/variantEditorState";

const MAX_GROUPS = 3;
const MAX_OPTIONS = 10;

// Keep this prompt state with the group when an earlier group is removed.
type EditorGroup = VariantGroupData & { deferOptionError?: boolean };

function variantLabel(kind: "group" | "option", index: number, name: string) {
  return `${kind} ${index + 1}${name.trim() ? ` (${name.trim()})` : ""}`;
}

export default function VariantEditor({
  initialGroups = [],
  listingType = "MADE_TO_ORDER",
}: {
  initialGroups?: VariantGroupData[];
  listingType?: "MADE_TO_ORDER" | "IN_STOCK";
}) {
  const [groups, setGroups] = useState<EditorGroup[]>(initialGroups);
  const [focusedPriceKey, setFocusedPriceKey] = useState<string | null>(null);
  const baseId = useId();
  const isMadeToOrder = listingType === "MADE_TO_ORDER";

  // Adding or removing groups and options happens through buttons, not form
  // fields, so tell the form its draft changed (it warns before leaving and
  // keeps the edit if a save fails).
  const rootRef = useRef<HTMLDivElement>(null);
  const draftChanged = useCallback(() => notifyFormDraftChange(rootRef.current), []);

  // New rows can appear before the trigger. Removed rows can leave the
  // same Remove button focused, but now attached to a different option.
  const nextFocus = useRef<{ trigger: HTMLButtonElement; id: string } | null>(null);
  function focusAfterEdit(event: React.MouseEvent<HTMLButtonElement>, id: string) {
    nextFocus.current = event.detail === 0 ? { trigger: event.currentTarget, id } : null;
  }
  useEffect(() => {
    const pending = nextFocus.current;
    nextFocus.current = null;
    if (!pending || (document.activeElement !== pending.trigger && document.activeElement !== document.body)) return;
    rootRef.current?.querySelector<HTMLElement>(`[id="${pending.id}"]`)?.focus();
  }, [groups]);

  const addGroup = useCallback(() => {
    if (groups.length >= MAX_GROUPS) return;
    setGroups((prev) => [
      ...prev,
      { name: "", deferOptionError: true, options: [{ label: "", priceAdjustCents: 0, inStock: true }] },
    ]);
    draftChanged();
  }, [groups.length, draftChanged]);

  const removeGroup = useCallback((gi: number) => {
    setGroups((prev) => prev.filter((_, i) => i !== gi));
    draftChanged();
  }, [draftChanged]);

  const updateGroupName = useCallback((gi: number, name: string) => {
    setGroups((prev) =>
      prev.map((g, i) => (i === gi ? { ...g, name } : g))
    );
  }, []);

  const addOption = useCallback((gi: number) => {
    setGroups((prev) =>
      prev.map((g, i) =>
        i === gi && g.options.length < MAX_OPTIONS
          ? { ...g, options: [...g.options, { label: "", priceAdjustCents: 0, inStock: true }] }
          : g
      )
    );
    draftChanged();
  }, [draftChanged]);

  const removeOption = useCallback((gi: number, oi: number) => {
    setGroups((prev) =>
      prev.map((g, i) =>
        i === gi ? { ...g, options: g.options.filter((_, j) => j !== oi) } : g
      )
    );
    draftChanged();
  }, [draftChanged]);

  const updateOption = useCallback(
    (gi: number, oi: number, field: keyof VariantOptionData, value: string | number | boolean) => {
      setGroups((prev) =>
        prev.map((g, i) =>
          i === gi
            ? {
                ...g,
                deferOptionError: false,
                options: g.options.map((o, j) =>
                  j === oi ? { ...o, [field]: value } : o
                ),
              }
            : g
        )
      );
    },
    []
  );

  const priceKey = (gi: number, oi: number) => `${gi}:${oi}`;
  function priceDisplayValue(gi: number, oi: number, opt: VariantOptionData) {
    const key = priceKey(gi, oi);
    const draft = opt.priceDraft;
    // Keep the displayed string byte-for-byte stable when focus arrives.
    // Changing "20.00" to "20" during the focus event clears the browser's
    // select-all state, so keyboard replacement prepends the old digits.
    if (focusedPriceKey === key) {
      return draft ?? (opt.priceAdjustCents === 0 ? "" : (opt.priceAdjustCents / 100).toFixed(2));
    }
    if (draft !== undefined && draft.trim() === "") return "";
    if (isVariantPriceDraftInvalid(opt)) return draft ?? "";
    const cents = optionPriceCents(opt);
    return cents === 0 ? "" : (cents / 100).toFixed(2);
  }

  return (
    <div ref={rootRef} className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-medium text-neutral-700">Variants</h3>
          <p className="text-xs text-neutral-500 mt-0.5">
            Add options like size, wood type, or finish. Up to {MAX_GROUPS} groups.
          </p>
        </div>
        {groups.length < MAX_GROUPS && (
          <button
            id={`${baseId}-add-group`}
            type="button"
            onClick={(event) => {
              focusAfterEdit(event, `variant-group-${groups.length}-name`);
              addGroup();
            }}
            className="rounded-md border border-neutral-200 px-3 py-1.5 text-xs font-medium hover:bg-neutral-50 transition-colors"
          >
            + Add variant group
          </button>
        )}
      </div>

      {groups.map((group, gi) => (
        <div
          key={gi}
          className="space-y-3 border-t border-neutral-100 pt-4"
        >
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <label htmlFor={`variant-group-${gi}-name`} className="block text-xs font-medium text-neutral-500 mb-1">
                Group name
              </label>
              {(() => {
                const nameMissing = !group.name.trim() && variantGroupHasInput(group);
                return (
                  <>
                    <input
                      id={`variant-group-${gi}-name`}
                      type="text"
                      value={group.name}
                      onChange={(e) => updateGroupName(gi, e.target.value)}
                      placeholder="e.g. Size, Wood Type, Finish"
                      maxLength={50}
                      required={nameMissing}
                      pattern={nameMissing ? ".*\\S.*" : undefined}
                      title={nameMissing ? "Name this group, or remove it." : undefined}
                      aria-invalid={nameMissing || undefined}
                      aria-describedby={nameMissing ? `variant-group-${gi}-name-error` : undefined}
                      className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm"
                    />
                    {nameMissing && (
                      <p id={`variant-group-${gi}-name-error`} className="mt-1 text-xs text-red-600">
                        Name this group (for example &ldquo;Size&rdquo;) or remove it.
                      </p>
                    )}
                  </>
                );
              })()}
            </div>
            <button
              type="button"
              aria-label={`Remove ${variantLabel("group", gi, group.name)}`}
              onClick={(event) => {
                focusAfterEdit(event, groups.length === 1
                  ? `${baseId}-add-group` : `variant-group-${Math.min(gi, groups.length - 2)}-name`);
                removeGroup(gi);
              }}
              className="mt-[22px] rounded-md border border-red-200 px-2.5 py-2 text-xs text-red-600 hover:bg-red-50 transition-colors"
              title="Remove group"
            >
              Remove
            </button>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-neutral-500">
              Options ({group.options.length}/{MAX_OPTIONS})
            </label>
            {group.options.map((opt, oi) => {
              const key = priceKey(gi, oi);
              const optionLabel = `${variantLabel("option", oi, opt.label)} in ${variantLabel("group", gi, group.name)}`;
              const needsOption = oi === 0 && Boolean(group.name.trim()) && !group.options.some(variantOptionHasInput);
              const labelMissing = !opt.label.trim() && (needsOption || variantOptionHasInput(opt));
              const hintOnly = needsOption && group.deferOptionError;
              const labelInvalid = labelMissing && !hintOnly;
              const revealOptionError = hintOnly ? () => {
                setGroups((prev) => prev.map((g, i) => i === gi ? { ...g, deferOptionError: false } : g));
              } : undefined;
              const labelError = needsOption
                ? "Add at least one option or remove this group."
                : group.options.length === 1
                  ? "Name this option or remove the group."
                  : "Name this option or remove it.";
              const labelErrorId = `${baseId}-group-${gi}-option-${oi}-label-error`;
              const priceValue = priceDisplayValue(gi, oi, opt);
              const priceInvalid = focusedPriceKey !== key && isVariantPriceDraftInvalid(opt);
              const priceErrorId = `${baseId}-group-${gi}-option-${oi}-price-error`;
              return (
                <div key={oi}>
                  <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                    <label htmlFor={`${baseId}-group-${gi}-option-${oi}-label`} className="sr-only">
                      {group.name ? `${group.name} option ${oi + 1}` : `Option ${oi + 1} name`}
                    </label>
                    <input
                      id={`${baseId}-group-${gi}-option-${oi}-label`}
                      type="text"
                      value={opt.label}
                      onChange={(e) => updateOption(gi, oi, "label", e.target.value)}
                      onBlur={revealOptionError}
                      onInvalid={revealOptionError}
                      required={labelMissing}
                      pattern={labelMissing ? ".*\\S.*" : undefined}
                      title={labelInvalid ? labelError : undefined}
                      aria-invalid={labelInvalid || undefined}
                      aria-describedby={labelMissing ? labelErrorId : undefined}
                      placeholder="Option name"
                      maxLength={50}
                      className="w-full min-w-0 border border-neutral-200 bg-white rounded-md px-3 py-1.5 text-sm sm:flex-1"
                    />
                    <div className="relative w-28 shrink-0">
                      <label htmlFor={`${baseId}-group-${gi}-option-${oi}-price`} className="sr-only">
                        {group.name ? `${group.name} option ${oi + 1} price adjustment` : `Option ${oi + 1} price adjustment`}
                      </label>
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-neutral-500">$</span>
                      <input
                        id={`${baseId}-group-${gi}-option-${oi}-price`}
                        type="text"
                        inputMode="decimal"
                        pattern={VARIANT_PRICE_INPUT_PATTERN}
                        title="Enter an amount like 25, -5.50 or 1,250.00"
                        aria-invalid={priceInvalid || undefined}
                        aria-describedby={priceInvalid ? priceErrorId : undefined}
                        value={priceValue}
                        // Preserve selection on focus. Only reveal a zero draft that formatted to blank.
                        onFocus={() => { if (!priceValue && opt.priceDraft) setFocusedPriceKey(key); }}
                        onInvalid={() => {
                          if (focusedPriceKey === key && isVariantPriceDraftInvalid(opt)) setFocusedPriceKey(null);
                        }}
                        onChange={(e) => {
                          setFocusedPriceKey(key);
                          updateOption(gi, oi, "priceDraft", e.target.value);
                        }}
                        onBlur={(e) => {
                          const typed = { ...opt, priceDraft: e.target.value };
                          if (!isVariantPriceDraftInvalid(typed)) {
                            updateOption(gi, oi, "priceAdjustCents", optionPriceCents(typed));
                          }
                          setFocusedPriceKey((current) => current === key ? null : current);
                        }}
                        placeholder="+0.00"
                        className="w-full border border-neutral-200 bg-white rounded-md pl-6 pr-2 py-1.5 text-sm"
                      />
                    </div>
                    {!isMadeToOrder && (
                      <label className="flex items-center gap-1.5 text-xs text-neutral-600 shrink-0 cursor-pointer">
                        <input
                          type="checkbox"
                          aria-label={`In stock for ${optionLabel}`}
                          // A completed form action resets checkboxes even on a refused save.
                          // Keep that reset in sync with the draft sent in variantGroupsJson.
                          ref={(box) => { if (box) box.defaultChecked = opt.inStock; }}
                          checked={opt.inStock}
                          onChange={(e) => updateOption(gi, oi, "inStock", e.target.checked)}
                          className="accent-[#2C1F1A]"
                        />
                        In stock
                      </label>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove ${optionLabel}`}
                      onClick={(event) => {
                        const next = Math.min(oi, group.options.length - 2);
                        focusAfterEdit(event, `${baseId}-group-${gi}-option-${next}-label`);
                        removeOption(gi, oi);
                      }}
                      disabled={group.options.length <= 1}
                      className="rounded p-1 text-neutral-500 hover:text-red-500 hover:bg-red-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                      title="Remove option"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </div>
                  {hintOnly && (
                    <p id={labelErrorId} className="mt-1 text-xs text-neutral-500">
                      Add at least one option for this group.
                    </p>
                  )}
                  {labelInvalid && (
                    <p id={labelErrorId} role={needsOption ? "alert" : undefined} className="mt-1 text-xs text-red-600">
                      {labelError}
                    </p>
                  )}
                  {priceInvalid && (
                    <p id={priceErrorId} role="alert" className="mt-1 text-xs text-red-600">
                      Enter an amount like 25, -5.50 or 1,250.00.
                    </p>
                  )}
                </div>
              );
            })}
            {group.options.length < MAX_OPTIONS && (
              <button
                type="button"
                aria-label={`Add option to ${variantLabel("group", gi, group.name)}`}
                onClick={(event) => {
                  focusAfterEdit(event, `${baseId}-group-${gi}-option-${group.options.length}-label`);
                  addOption(gi);
                }}
                className="text-xs text-neutral-500 hover:text-neutral-700 transition-colors"
              >
                + Add option
              </button>
            )}
          </div>
        </div>
      ))}

      {/* Serialize to hidden input for form submission */}
      <input
        type="hidden"
        name="variantGroupsJson"
        value={JSON.stringify(serializeVariantGroups(groups, isMadeToOrder))}
      />
    </div>
  );
}

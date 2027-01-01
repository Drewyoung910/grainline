"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { useActionFormPending } from "@/components/ActionForm";
import { LOCAL_ACCOUNT_STATE_CLEARED_EVENT } from "@/lib/localAccountState";

type Size = { lengthIn: number; widthIn: number; heightIn: number };

function fillSize(form: HTMLFormElement, size: Size) {
  const fields = [];
  for (const [name, value] of [
    ["pkgLengthIn", size.lengthIn], ["pkgWidthIn", size.widthIn], ["pkgHeightIn", size.heightIn],
  ] as const) {
    const field = form.elements.namedItem(name);
    // A half-typed number can have an empty value while the user sees text.
    if (!(field instanceof HTMLInputElement) || field.form !== form || field.name !== name
      || field.type !== "number" || field.readOnly || field.matches(":disabled")
      || field.value !== "" || field.validity.badInput) return false;
    fields.push({ field, value });
  }
  for (const { field, value } of fields) field.value = String(value);
  for (const { field } of fields) field.dispatchEvent(new Event("input", { bubbles: true }));
  fields[0].field.focus();
  return true;
}

export default function ReusePackageSize({ viewerId, size, recent = [] }: {
  viewerId: string; size?: Size; recent?: readonly Size[];
}) {
  const { userId, isLoaded, sessionId } = useAuth();
  const { pending } = useFormStatus();
  const saving = useActionFormPending();
  const [blocked, setBlocked] = useState(false);
  const [cleared, setCleared] = useState(false);
  useEffect(() => {
    const clear = () => setCleared(true);
    window.addEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clear);
    return () => window.removeEventListener(LOCAL_ACCOUNT_STATE_CLEARED_EVENT, clear);
  }, []);
  if (cleared || !isLoaded || !sessionId || userId !== viewerId) return null;
  return (
    <div className="rounded-lg border border-neutral-200 p-4 text-sm">
      <p>{size ? "Original listing’s saved parcel" : "Parcel sizes from recent listings"} (length × width × height)</p>
      {size && <p className="font-medium">{size.lengthIn} × {size.widthIn} × {size.heightIn} in</p>}
      <p className="mt-1 text-neutral-600">Fill only the three empty dimensions. Check the fit and enter this item’s weight separately.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {(size ? [size] : recent).map(parcel => (
          <button
            key={JSON.stringify(parcel)}
            type="button"
            className="min-h-11 rounded-md border border-neutral-300 px-3 font-medium disabled:opacity-50"
            disabled={pending || saving}
            onClick={({ currentTarget }) => {
              const { form } = currentTarget;
              if (form && currentTarget.isConnected && !currentTarget.disabled) setBlocked(!fillSize(form, parcel));
            }}
          >
            {size ? "Use saved size" : `Use ${parcel.lengthIn} × ${parcel.widthIn} × ${parcel.heightIn} in`}
          </button>
        ))}
      </div>
      {blocked && <p role="status" className="mt-2">Nothing changed. Clear length, width and height to use this size.</p>}
    </div>
  );
}

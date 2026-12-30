"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { checkoutShippingOrigin } from "@/lib/shippingQuoteState";

// Only flag the definite loss of all options. A complete origin can still
// support calculated rates even with the checkbox off and no flat rate.
function losingDelivery(form: HTMLFormElement) {
  const pickup = form.querySelector<HTMLInputElement>('[name="allowLocalPickup"]');
  const flat = form.querySelector<HTMLInputElement>('[name="shippingFlatRate"]');
  if (!pickup || pickup.checked || !flat || flat.value.trim()) return false;
  const value = (name: string) =>
    form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)?.value ?? null;
  return !checkoutShippingOrigin({
    shipFromLine1: value("shipFromLine1"),
    shipFromCity: value("shipFromCity"),
    shipFromState: value("shipFromState"),
    shipFromPostal: value("shipFromPostal"),
    shipFromCountry: value("shipFromCountry"),
  });
}

export default function ShippingRemovalNotice() {
  const notice = useRef<HTMLDivElement>(null);
  const [warn, setWarn] = useState(false);
  const [beside, setBeside] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const form = notice.current?.closest("form");
    if (!form) return;
    const refresh = () => setWarn(losingDelivery(form));
    // A native reset can clear the state select until React commits the
    // next controlled address edit. Read the fields after that commit.
    let pending: ReturnType<typeof setTimeout>;
    const afterEdit = (event: Event) => {
      const field = event.target as HTMLInputElement | HTMLSelectElement;
      const related = /^(allowLocalPickup|shippingFlatRate|shipFrom(Line1|City|State|Postal))$/.test(field.name);
      clearTimeout(pending);
      pending = setTimeout(() => {
        setBeside(related ? field.parentElement : null);
        refresh();
      }, 0);
    };
    form.addEventListener("input", afterEdit);
    form.addEventListener("change", afterEdit);
    form.addEventListener("reset", afterEdit);
    form.ownerDocument.addEventListener("actionform:ok", refresh);
    form.ownerDocument.addEventListener("actionform:error", refresh);
    refresh();
    return () => {
      clearTimeout(pending);
      form.removeEventListener("input", afterEdit);
      form.removeEventListener("change", afterEdit);
      form.removeEventListener("reset", afterEdit);
      form.ownerDocument.removeEventListener("actionform:ok", refresh);
      form.ownerDocument.removeEventListener("actionform:error", refresh);
    };
  }, []);

  return (
    <div ref={notice} role="status" className="empty:hidden">
      {warn && beside && createPortal(
        <span aria-hidden="true" className="block basis-full text-sm font-medium text-amber-900">
          Saving would leave active listings without a delivery option.
        </span>,
        beside,
      )}
      {warn && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Saving these changes would leave your active listings without a delivery option at checkout.
          Allow local pickup, set a flat rate (including $0), or complete your ship-from address.
          Live rates also need packed measurements.
        </p>
      )}
    </div>
  );
}

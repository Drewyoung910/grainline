"use client";

import { useActionState, useRef } from "react";
import type { PostagePanel } from "@/lib/postageStaff";
import { formatCurrencyCents } from "@/lib/money";
import { confirmPostage } from "./postageActions";

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function Confirmation({ orderId, parcel, version }: { orderId: string; parcel?: string; version: string }) {
  const credit = useRef<HTMLInputElement>(null);
  const repayment = useRef<HTMLInputElement>(null);
  const [message, submit, pending] = useActionState(async (previous: string, form: FormData) => {
    if (!parcel) return confirmPostage(orderId, { action: "close", version }, previous, form);

    // Unnamed inputs keep raw provider references out of serialized form data.
    const billingId = credit.current?.value.trim();
    const transferId = repayment.current?.value.trim();
    const reference = /^[A-Za-z0-9._:-]{1,255}$/;
    if (!billingId || !transferId || !reference.test(billingId) || !reference.test(transferId)) {
      return "Check both references and try again.";
    }
    if (!globalThis.crypto?.subtle) return "A secure connection is required to verify receipts.";
    const creditDigest = await digest(billingId);
    const repaymentDigest = await digest(transferId);
    return confirmPostage(orderId, { action: "acknowledge", parcel, version, creditDigest, repaymentDigest }, previous, form);
  }, "");
  return (
    <form action={submit} className="mt-3 flex flex-wrap items-center gap-3">
      {parcel && (
        <fieldset disabled={pending} className="w-full min-w-0">
          <legend>Copy the references from the two posted receipts for this package.</legend>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <label>Carrier billing credit ID
              <input ref={credit} autoComplete="off" autoCapitalize="none" spellCheck={false} required
                className="mt-1 block w-full rounded-lg border border-stone-300 p-2" />
            </label>
            <label>Maker repayment transfer ID
              <input ref={repayment} autoComplete="off" autoCapitalize="none" spellCheck={false} required
                className="mt-1 block w-full rounded-lg border border-stone-300 p-2" />
            </label>
          </div>
        </fieldset>
      )}
      <label className="flex items-center gap-2">
        <input name="confirmed" type="checkbox" value="yes" required disabled={pending} />
        {parcel ? "I checked the credit and maker repayment." : "I checked all receipts and the order notes."}
      </label>
      <button className="rounded-full bg-stone-900 px-4 py-2 font-medium text-white disabled:opacity-60"
        disabled={pending} type="submit">
        {pending ? "Saving…" : parcel ? "Acknowledge receipt" : "Close postage review"}
      </button>
      <span role="status">{message}</span>
    </form>
  );
}

const status = {
  pending: "Waiting for both a carrier credit and a maker repayment.",
  matched: "Carrier credit and maker repayment match the label cost.",
  acknowledged: "Receipt acknowledged.",
  mismatch: "This receipt no longer matches the order or label. Verify the original payment and package before proceeding.",
  challenged: "Evidence changed. Investigate the discrepancy before proceeding.",
};

export default function PostageReview({ orderId, panel }: { orderId: string; panel: PostagePanel }) {
  const offset = (panel.page - 1) * 100;
  const end = offset + panel.entries.length;
  const hasNext = end < panel.total;
  return (
    <section id="postage" aria-labelledby="postage-heading" className="scroll-mt-24 rounded-xl border border-stone-200 bg-white p-5 text-sm">
      <h2 id="postage-heading" className="text-lg font-semibold">Voided postage</h2>
      <p className="mt-1 text-stone-600">Test data only. These actions cannot send money or authorize a refund.</p>
      {panel.total > 100 && (
        <nav aria-label="Postage receipts" className="mt-3 flex flex-wrap items-center gap-4">
          <span>Receipts {offset + 1}–{end} of {panel.total}</span>
          {panel.page > 1 && <a className="underline" href={`?receipts=${panel.page - 1}#postage`}>Previous receipts</a>}
          {hasNext && <a className="underline" href={`?receipts=${panel.page + 1}#postage`}>Next receipts</a>}
        </nav>
      )}
      <ul className="my-3 divide-y divide-stone-200 border-y border-stone-200">
        {panel.entries.map((row, index) => (
          <li className="py-4" key={row.parcel}>
            <div className="flex justify-between gap-3 font-semibold">
              <span>{row.ordinal ? "Package " + row.ordinal : "Archived receipt " + (offset + index + 1)}</span>
              <span className="tabular-nums">{row.cents === null ? "Cost unavailable" : formatCurrencyCents(row.cents)}</span>
            </div>
            <p className="mt-1">{status[row.state]}</p>
            {row.issues && (
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {row.issues.reversedCents > 0 && (
                  <li>Maker repayment reversed by {formatCurrencyCents(row.issues.reversedCents)}.
                    Check the original transfer and any corrections before sending money.</li>
                )}
                {row.issues.comparedCents != null && (
                  <li>Previously compared correction of {formatCurrencyCents(row.issues.comparedCents)}.{" "}
                    {row.issues.comparedCents < row.issues.reversedCents
                      ? "The reversal has since increased. Check the latest payment records."
                      : "Verify current settlement before taking any action."}</li>
                )}
                {row.issues.creditChanged && <li>Carrier credit changed. Check the current billing statement.</li>}
                {row.issues.pairChanged && <li>Conflicting receipt references. Verify which records belong to this package.</li>}
              </ul>
            )}
            {row.state === "matched" && row.version && (
              <Confirmation key={row.version} orderId={orderId} parcel={row.parcel} version={row.version} />
            )}
          </li>
        ))}
      </ul>
      {hasNext
        ? <a className="font-medium underline" href={`?receipts=${panel.page + 1}#postage`}>Continue to next receipts</a>
        : panel.closeVersion
        ? <Confirmation key={panel.closeVersion} orderId={orderId} version={panel.closeVersion} />
        : <p className="font-medium">Review remains open. Check outstanding receipts and other order holds.</p>}
    </section>
  );
}

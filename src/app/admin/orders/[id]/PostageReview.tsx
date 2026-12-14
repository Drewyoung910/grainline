"use client";

import { useActionState } from "react";
import type { PostagePanel } from "@/lib/postageStaff";
import { formatCurrencyCents } from "@/lib/money";
import { confirmPostage } from "./postageActions";

function Confirmation({ orderId, parcel, version }: { orderId: string; parcel?: string; version: string }) {
  const input = parcel ? { action: "acknowledge", parcel, version } : { action: "close", version };
  const [message, submit, pending] = useActionState(confirmPostage.bind(null, orderId, input), "");
  return (
    <form action={submit} className="mt-3 flex flex-wrap items-center gap-3">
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
  challenged: "Evidence changed. Investigate the discrepancy before proceeding.",
};

export default function PostageReview({ orderId, panel }: { orderId: string; panel: PostagePanel }) {
  return (
    <section aria-labelledby="postage-heading" className="rounded-xl border border-stone-200 bg-white p-5 text-sm">
      <h2 id="postage-heading" className="text-lg font-semibold">Voided postage</h2>
      <p className="mt-1 text-stone-600">Test data only. These actions cannot send money or authorize a refund.</p>
      <ul className="my-3 divide-y divide-stone-200 border-y border-stone-200">
        {panel.entries.map((row, index) => (
          <li className="py-4" key={row.parcel}>
            <div className="flex justify-between gap-3 font-semibold">
              <span>{row.ordinal ? "Package " + row.ordinal : "Archived receipt " + (index + 1)}</span>
              <span className="tabular-nums">{row.cents === null ? "Cost unavailable" : formatCurrencyCents(row.cents)}</span>
            </div>
            <p className="mt-1">{status[row.state]}</p>
            {row.state === "matched" && row.version && (
              <Confirmation key={row.version} orderId={orderId} parcel={row.parcel} version={row.version} />
            )}
          </li>
        ))}
      </ul>
      {panel.closeVersion
        ? <Confirmation key={panel.closeVersion} orderId={orderId} version={panel.closeVersion} />
        : <p className="font-medium">Review remains open. Check outstanding receipts and other order holds.</p>}
    </section>
  );
}

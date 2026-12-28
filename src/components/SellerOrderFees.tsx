import Link from "next/link";
import type { SellerMakerFee } from "@/lib/makerFeeAuthority";
import { formatCurrencyCents } from "@/lib/money";

/** What the maker keeps from one order, and where the rest went. */
export default function SellerOrderFees({ fee, balancePaidCents, beforeFeesCents, taxCents, currency }: {
  fee: SellerMakerFee; balancePaidCents: number; beforeFeesCents: number; taxCents: number; currency: string;
}) {
  if (fee.status === "SKIPPED") return null;
  const waiting = fee.status === "PENDING" || fee.status === "MANUAL_REVIEW";
  const taken = fee.status === "TAKEN" && fee.cardFeeCents !== null && fee.taxFeeCents !== null;
  const rows: Array<[string, number]> = [["Grainline fee (5% of items)", fee.platformFeeCents]];
  if (taken) {
    rows.push(["Card processing", fee.cardFeeCents!]);
    if (fee.taxFeeCents! > 0) rows.push(["Sales tax calculation", fee.taxFeeCents!]);
  }
  if (balancePaidCents > 0) rows.push(["Toward what you owe", balancePaidCents]);
  const received = beforeFeesCents - rows.reduce((sum, [, cents]) => sum + cents, 0);

  return (
    <div className="mt-3 space-y-1 border-t border-neutral-100 pt-3">
      {taxCents > 0 && (
        <div className="flex items-center justify-between gap-4">
          <span className="text-neutral-600">Sales tax we hold for the state</span>
          <span className="font-medium">-{formatCurrencyCents(taxCents, currency)}</span>
        </div>
      )}
      {rows.map(([label, cents]) => (
        <div key={label} className="flex items-center justify-between gap-4">
          <span className="text-neutral-600">{label}</span>
          <span className="font-medium">-{formatCurrencyCents(cents, currency)}</span>
        </div>
      ))}
      <div className="flex items-center justify-between gap-4 pt-1">
        <span className="text-neutral-800">{waiting ? "Your share before card costs" : "Your share"}</span>
        <span className="text-base font-semibold">{formatCurrencyCents(received, currency)}</span>
      </div>
      {waiting && (
        <p className="text-xs text-neutral-500">
          {fee.status === "PENDING" ? "Stripe\u2019s card and tax costs will appear here soon."
            : "We\u2019re still checking Stripe\u2019s card and tax costs for this order."}
        </p>
      )}
      {fee.status === "OWED" && (
        <p className="text-xs text-neutral-600">
          We couldn&rsquo;t take Stripe&rsquo;s card and tax costs
          {fee.cardFeeCents !== null && ` (${formatCurrencyCents(fee.cardFeeCents + (fee.taxFeeCents ?? 0), currency)})`} from this
          order. They were added to <Link href="/dashboard/balance" prefetch={false} className="underline">what you owe</Link>.
        </p>
      )}
      {balancePaidCents > 0 && (
        <p className="text-xs text-neutral-600">
          Part of this sale paid down <Link href="/dashboard/balance" prefetch={false} className="underline">what you owe</Link>.
          Please still ship it on time.
        </p>
      )}
      <p className="text-xs text-neutral-500">Shipping labels bought here are deducted separately.</p>
    </div>
  );
}

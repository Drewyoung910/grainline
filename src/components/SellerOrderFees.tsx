import type { SellerMakerFee } from "@/lib/makerFeeAuthority";
import { formatCurrencyCents } from "@/lib/money";

/** What the maker keeps from one order, and where the rest went. */
export default function SellerOrderFees({ fee, beforeFeesCents, taxCents, currency }: {
  fee: SellerMakerFee; beforeFeesCents: number; taxCents: number; currency: string;
}) {
  if (fee.status === "SKIPPED") return null;
  const taken = fee.status === "TAKEN" && fee.cardFeeCents !== null && fee.taxFeeCents !== null;
  const rows: Array<[string, number]> = [["Grainline fee (5% of items)", fee.platformFeeCents]];
  if (taken) {
    rows.push(["Card processing", fee.cardFeeCents!]);
    if (fee.taxFeeCents! > 0) rows.push(["Sales tax calculation", fee.taxFeeCents!]);
  }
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
        <span className="text-neutral-800">{fee.status === "PENDING" ? "Your share before card costs" : "Your share"}</span>
        <span className="text-base font-semibold">{formatCurrencyCents(received, currency)}</span>
      </div>
      {fee.status === "PENDING" && (
        <p className="text-xs text-neutral-500">Stripe&apos;s card and tax costs will appear here soon.</p>
      )}
      <p className="text-xs text-neutral-500">Shipping labels bought here are deducted separately.</p>
    </div>
  );
}

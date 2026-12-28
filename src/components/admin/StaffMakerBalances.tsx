import Link from "next/link";
import CancelBalanceButton from "@/components/admin/CancelBalanceButton";
import LocalDate from "@/components/LocalDate";
import type { StaffMakerBalance } from "@/lib/makerBalanceState";
import { formatCurrencyCents } from "@/lib/money";
import { publicSellerPath } from "@/lib/publicPaths";

export default function StaffMakerBalances({ makers, canCancel }: {
  makers: readonly StaffMakerBalance[]; canCancel: boolean;
}) {
  if (makers.length === 0) return <p className="card-section p-6 text-sm text-neutral-600">No maker owes anything.</p>;
  return (
    <ul className="space-y-3">
      {makers.map(maker => {
        const owedLabel = formatCurrencyCents(maker.owedCents, maker.currency);
        return (
          // A new amount closes the form, so staff can't cancel a figure they never saw.
          <li key={`${maker.sellerProfileId}:${maker.owedCents}`}
            className="card-section flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 space-y-1 text-sm">
              <Link href={publicSellerPath(maker.sellerProfileId, maker.displayName)} prefetch={false}
                className="font-medium hover:underline wrap-anywhere">
                {maker.displayName}
              </Link>
              <p className="text-xl font-semibold">{owedLabel}</p>
              <p className="text-neutral-500">
                Owed since <LocalDate date={maker.owedSince} dateOnly />
                {" · "}
                {maker.lastPaidAt ? <>Last payment <LocalDate date={maker.lastPaidAt} dateOnly /></> : "No payments yet"}
              </p>
            </div>
            {canCancel && <CancelBalanceButton sellerProfileId={maker.sellerProfileId} makerName={maker.displayName}
              owedCents={maker.owedCents} owedLabel={owedLabel} />}
          </li>
        );
      })}
    </ul>
  );
}

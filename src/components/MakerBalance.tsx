import Link from "next/link";
import PayBalanceButton from "@/components/PayBalanceButton";
import LocalDate from "@/components/LocalDate";
import { makerBalanceCursorParam, makerBalanceLabel, type MakerBalance as Balance } from "@/lib/makerBalanceState";
import { MIN_BALANCE_PAYMENT_CENTS } from "@/lib/makerBalancePayment";
import { formatCurrencyCents } from "@/lib/money";

export default function MakerBalance({ balance, older, returned }: {
  balance: Balance; older: boolean; returned: boolean;
}) {
  const owes = balance.owedCents > 0;
  const owedLabel = formatCurrencyCents(balance.owedCents, balance.currency);
  return (
    <div className="space-y-6">
      {returned && owes && (
        <p role="status" className="card-section p-4 text-sm text-neutral-700">
          Thanks. Your payment can take a minute to show here.{" "}
          <Link href="/dashboard/balance" prefetch={false} className="underline">Check again</Link>
        </p>
      )}
      <section className="card-section p-5">
        <p className="text-sm text-neutral-600">You owe</p>
        <p className="mt-1 text-3xl font-semibold">{owedLabel}</p>
        <p className="mt-3 text-sm text-neutral-700">
          {owes
            ? "Your next sale pays this first. You keep the rest, plus any shipping the buyer paid. Please still ship on time."
            : "Nothing to pay. If a refund or chargeback ever costs more than the order covers, it shows up here."}
        </p>
        {!returned && balance.owedCents >= MIN_BALANCE_PAYMENT_CENTS && <PayBalanceButton amountLabel={owedLabel} />}
      </section>

      {balance.entries.length > 0 && (
        <section className="card-section p-5" aria-labelledby="balance-history">
          <h2 id="balance-history" className="font-display text-2xl">History</h2>
          <ul className="mt-2 divide-y divide-neutral-100">
            {balance.entries.map(entry => (
              <li key={entry.id} className="flex items-start justify-between gap-4 py-3 text-sm">
                <div className="min-w-0">
                  <p className="text-neutral-900">{makerBalanceLabel(entry)}</p>
                  <p className="text-neutral-500">
                    <LocalDate date={entry.createdAt} dateOnly />
                    {entry.orderId && (
                      <>
                        {" · "}
                        <Link href={`/dashboard/sales/${encodeURIComponent(entry.orderId)}`} prefetch={false} className="underline">
                          Order #{entry.orderId.slice(-8)}
                        </Link>
                      </>
                    )}
                  </p>
                  {entry.note && <p className="mt-1 text-neutral-700 wrap-anywhere">{entry.note}</p>}
                </div>
                <span className={`shrink-0 font-medium ${entry.amountCents < 0 ? "text-green-700" : ""}`}>
                  {entry.amountCents < 0 ? "−" : "+"}{formatCurrencyCents(Math.abs(entry.amountCents), balance.currency)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(older || balance.next) && (
        <nav aria-label="Balance history" className="flex flex-wrap gap-3">
          {older && <Link href="/dashboard/balance" prefetch={false} className="btn btn-secondary btn-sm">Newest</Link>}
          {balance.next && (
            <Link href={`/dashboard/balance?before=${encodeURIComponent(makerBalanceCursorParam(balance.next))}`}
              prefetch={false} className="btn btn-secondary btn-sm">
              Older
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}

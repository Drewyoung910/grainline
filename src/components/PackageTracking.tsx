import { carrierTrackingUrl } from "@/lib/carrierTracking";
import type { OrderPackage } from "@/lib/orderLabelAuthority";
import type { ParticipantOrderItem } from "@/lib/orderParticipantDetailState";

export function packageName(item: ParticipantOrderItem | undefined, unit?: number) {
  if (!item) return "Item";
  const options = item.selectedVariants?.map(variant => variant.optionLabel).join(", ");
  return [item.snapshot.title, options, unit && item.quantity > 1 ? `${unit} of ${item.quantity}` : null].filter(Boolean).join(" · ");
}

export function packageProgress(packages: readonly OrderPackage[]) {
  const prepared = packages.filter(p => p.carrier && (!p.voided || p.replacement)).length;
  return {
    summary: `${prepared} of ${packages.length} ${packages.length === 1 ? "package" : "packages"} prepared`,
    partial: prepared > 0 && prepared < packages.length,
    replacementBox: packages.find(parcel => parcel.voided && !parcel.replacement),
    hasVoidedLabel: packages.some(parcel => parcel.voided),
  };
}

export default function PackageTracking({ packages, summary, items, orderId, allowLabelDownload = false, showPending = false }: {
  packages: OrderPackage[]; summary: string; items: readonly ParticipantOrderItem[]; orderId: string;
  allowLabelDownload?: boolean; showPending?: boolean;
}) {
  const byId = new Map(items.map(item => [item.id, item]));
  // Keep the original package numbers. Collapse adjacent unprepared units
  // of one order item so a large quantity doesn't repeat the same row.
  const rows: { parcel: OrderPackage; start: number; end: number }[] = [];
  packages.forEach((parcel, index) => {
    if (!parcel.carrier && !showPending) return;
    const last = rows.at(-1);
    if (!parcel.carrier && last && !last.parcel.carrier && last.parcel.itemId === parcel.itemId) {
      last.end = index + 1;
    } else {
      rows.push({ parcel, start: index + 1, end: index + 1 });
    }
  });
  return (
    <section id="package-tracking" className="mt-4 scroll-mt-24 space-y-2 border-t border-neutral-200 pt-3">
      <h3 className="font-medium">Tracking · {summary}</h3>
      {packages.length > 1 && <p className="text-xs text-neutral-600">Packages may arrive on different days.</p>}
      <ol className="divide-y divide-neutral-200">
        {rows.map(({ parcel, start, end }) => {
          const heading = start === end ? `Package ${start}` : `Packages ${start}–${end}`;
          const url = (!parcel.voided || parcel.replacement) && parcel.tracking && carrierTrackingUrl(parcel.carrier, parcel.tracking);
          return (
            <li key={parcel.id} className="space-y-1 py-2 [overflow-wrap:anywhere]">
              <p>{heading} · {packageName(byId.get(parcel.itemId), start === end ? parcel.unit : undefined)}</p>
              {!parcel.carrier ? <p>Awaiting shipment</p>
                : parcel.voided && !parcel.replacement ? <p>Label voided or reconciled. Tracking unavailable.</p>
                : <p>
                  {parcel.replacement && "Replacement · "}{parcel.carrier} · {url ? (
                    <a className="underline" href={url} target="_blank" rel="noopener noreferrer">
                      {parcel.tracking}<span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  ) : parcel.tracking || "Tracking unavailable"}
                </p>}
              {allowLabelDownload && parcel.carrier && !parcel.voided && parcel.cents !== null && (
                <a className="inline-block py-1 underline" href={`/api/orders/${orderId}/label?package=${parcel.id}`}
                  target="_blank" rel="noopener noreferrer">Download label {start}</a>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

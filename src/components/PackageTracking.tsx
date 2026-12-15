import { carrierTrackingUrl } from "@/lib/carrierTracking";
import type { OrderPackage } from "@/lib/orderLabelAuthority";
import type { BuyerOrderDetail, ParticipantOrderItem } from "@/lib/orderParticipantDetailState";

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

type ShippingDetails = Pick<BuyerOrderDetail,
  "shipToLine1" | "shipToLine2" | "shipToCity" | "shipToState" | "shipToPostalCode"
  | "shipToCountry" | "trackingNumber" | "trackingCarrier" | "buyerDataPurgedAt"
>;

// Both participant pages render the same destination on the server.
// The package list owns tracking whenever the order has per-unit labels.
export function ShippingDestination({ order, hasPackages }: { order: ShippingDetails; hasPackages: boolean }) {
  if (order.buyerDataPurgedAt) return null;
  const lines = [order.shipToLine1, order.shipToLine2,
    [order.shipToCity, order.shipToState, order.shipToPostalCode].filter(Boolean).join(", "),
    order.shipToCountry].filter(Boolean);
  const tracking = hasPackages ? null : order.trackingNumber;
  const url = tracking && carrierTrackingUrl(order.trackingCarrier, tracking);
  return (
    <>
      {lines.length > 0 && (
        <>
          <div className="font-medium text-neutral-800 mb-1">Ship to</div>
          <div className="text-neutral-700">{lines.map((line, index) => <div key={index}>{line}</div>)}</div>
        </>
      )}
      {tracking && (
        <div className="mt-2 text-neutral-700">
          <span className="font-medium">Tracking:</span>{" "}
          {order.trackingCarrier && <span>{order.trackingCarrier} · </span>}
          {url ? (
            <a href={url} target="_blank" rel="noopener noreferrer" className="underline hover:text-neutral-900">
              {tracking}
            </a>
          ) : <span>{tracking}</span>}
        </div>
      )}
    </>
  );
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

import { carrierTrackingUrl } from "@/lib/carrierTracking";
import type { OrderPackage } from "@/lib/orderLabelAuthority";
import type { ParticipantOrderItem } from "@/lib/orderParticipantDetailState";

export function packageName(item: ParticipantOrderItem | undefined, unit: number) {
  if (!item) return "Item";
  const options = item.selectedVariants?.map(variant => variant.optionLabel).join(", ");
  return [item.snapshot.title, options, item.quantity > 1 ? `${unit} of ${item.quantity}` : null].filter(Boolean).join(" · ");
}

export default function PackageTracking({ packages, items, orderId, allowLabelDownload = false }: {
  packages: OrderPackage[]; items: readonly ParticipantOrderItem[]; orderId: string; allowLabelDownload?: boolean;
}) {
  const byId = new Map(items.map(item => [item.id, item]));
  const complete = packages.filter(parcel => parcel.carrier);
  return (
    <section className="mt-4 space-y-2 border-t border-neutral-200 pt-3">
      <h3 className="font-medium">Tracking · {complete.filter(p => !p.voided || p.replacement).length} of {packages.length} {packages.length === 1 ? "package" : "packages"} prepared</h3>
      {packages.length > 1 && <p className="text-xs text-neutral-600">Packages may arrive on different days.</p>}
      <ol className="divide-y divide-neutral-200">
        {complete.map((parcel, index) => {
          const url = (!parcel.voided || parcel.replacement) && parcel.tracking && carrierTrackingUrl(parcel.carrier, parcel.tracking);
          return (
            <li key={parcel.id} className="space-y-1 py-2 [overflow-wrap:anywhere]">
              <p>Package {index + 1} · {packageName(byId.get(parcel.itemId), parcel.unit)}</p>
              {parcel.voided && !parcel.replacement ? <p>Label voided or reconciled</p> : <p>{parcel.replacement && "Replacement · "}{parcel.carrier} · {url ? (
                <a className="underline" href={url} target="_blank" rel="noopener noreferrer">{parcel.tracking}</a>
              ) : parcel.tracking || "Tracking unavailable"}</p>}
              {allowLabelDownload && !parcel.voided && parcel.cents !== null && (
                <a className="inline-block py-1 underline" href={`/api/orders/${orderId}/label?package=${parcel.id}`}
                  target="_blank" rel="noopener noreferrer">Download label {index + 1}</a>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

import type { StaffOrderDetail } from "@/lib/orderStaffReadState";

export default function StaffPackageTracking({ order }: { order: StaffOrderDetail }) {
  const items = new Map(order.items.map(item => [item.id, item]));
  return (
    <ol className="divide-y divide-neutral-200 [overflow-wrap:anywhere]">
      {order.packages.map(({ itemId, unit, carrier, tracking, voided, replacement }, index) => {
        const item = items.get(itemId);
        const options = item?.selectedVariants?.map(v => v.optionLabel).join(", ");
        return (
          <li key={`${itemId}/${unit}`} className="py-1">
            <div>Package {index + 1} · {item?.snapshot.title}{options && ` · ${options}`}</div>
            <div>{replacement && "Replacement · "}{voided && !replacement ? "Label voided or reconciled" : carrier ? [carrier, tracking || "Tracking unavailable"].join(" · ") : "Awaiting shipment"}</div>
          </li>
        );
      })}
    </ol>
  );
}

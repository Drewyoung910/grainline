import type { ShippingAddress } from "@/types/checkout";

type DeliveryAddress = Pick<ShippingAddress, "name" | "line1" | "city" | "state" | "postalCode"> & {
  line2?: string | null;
};

export function PickupSummary() {
  return (
    <p className="min-w-0 text-sm text-neutral-600">
      <span className="font-medium text-neutral-900">Local pickup.</span>{" "}
      Confirm the pickup location with this maker before paying. This order won&apos;t be shipped.
    </p>
  );
}

export default function CheckoutAddressSummary({ address, label = "Delivering to" }: {
  address: DeliveryAddress;
  label?: "Delivering to" | "Checkout address";
}) {
  const { name, line1, line2, city, state, postalCode } = address;
  return (
    <p className="min-w-0 text-sm text-neutral-600 [overflow-wrap:anywhere]">
      <span className="font-medium text-neutral-900">{label}:</span>{" "}
      {[name, line1, line2?.trim(), city, `${state} ${postalCode}`].filter(Boolean).join(", ")}
    </p>
  );
}

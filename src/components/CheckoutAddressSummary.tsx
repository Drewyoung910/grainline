import type { ShippingAddress } from "@/types/checkout";

type DeliveryAddress = Pick<ShippingAddress, "name" | "line1" | "city" | "state" | "postalCode"> & {
  line2?: string | null;
};

export default function CheckoutAddressSummary({ address }: { address: DeliveryAddress }) {
  const { name, line1, line2, city, state, postalCode } = address;
  return (
    <p className="min-w-0 text-sm text-neutral-600 [overflow-wrap:anywhere]">
      <span className="font-medium text-neutral-900">Delivering to:</span>{" "}
      {[name, line1, line2?.trim(), city, `${state} ${postalCode}`].filter(Boolean).join(", ")}
    </p>
  );
}

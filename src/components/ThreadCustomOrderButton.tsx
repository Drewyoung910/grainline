"use client";
import CustomOrderRequestForm from "@/components/CustomOrderRequestForm";
import { CustomWork } from "@/components/icons";

type Props = {
  sellerUserId: string;
  sellerName: string;
  compact?: boolean;
};

export default function ThreadCustomOrderButton({ sellerUserId, sellerName, compact = false }: Props) {
  return (
    <CustomOrderRequestForm
      sellerUserId={sellerUserId}
      sellerName={sellerName}
      triggerLabel={compact ? <CustomWork size={19} /> : <><CustomWork size={15} />Request custom order</>}
      triggerAriaLabel={compact ? "Request custom order" : undefined}
      triggerClassName={compact
        ? "inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-neutral-700 transition-colors hover:bg-[#F3EFE7]"
        : "btn btn-sm btn-secondary"}
    />
  );
}

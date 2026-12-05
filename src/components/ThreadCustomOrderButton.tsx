"use client";
import CustomOrderRequestForm from "@/components/CustomOrderRequestForm";

type Props = {
  sellerUserId: string;
  sellerName: string;
};

export default function ThreadCustomOrderButton({ sellerUserId, sellerName }: Props) {
  return (
    <CustomOrderRequestForm
      sellerUserId={sellerUserId}
      sellerName={sellerName}
      triggerLabel="Request custom order"
      triggerClassName="btn btn-sm btn-secondary"
    />
  );
}

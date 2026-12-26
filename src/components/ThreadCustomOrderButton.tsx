"use client";
import CustomOrderRequestForm from "@/components/CustomOrderRequestForm";
import { CustomWork } from "@/components/icons";
import { useSearchParams } from "next/navigation";
import { messageInboxReturnPath } from "@/lib/messageInboxNavigation";

type Props = {
  viewerId: string;
  sellerUserId: string;
  sellerName: string;
};

export default function ThreadCustomOrderButton({ viewerId, sellerUserId, sellerName }: Props) {
  const params = useSearchParams();
  const inboxReturnPath = messageInboxReturnPath(params.get("returnTo") ?? `/messages?${params.toString()}`);
  return (
    <CustomOrderRequestForm
      viewerId={viewerId}
      sellerUserId={sellerUserId}
      sellerName={sellerName}
      inboxReturnPath={inboxReturnPath}
      triggerLabel={<><CustomWork size={19} className="sm:size-[15px]" /><span className="hidden sm:inline">Request custom order</span></>}
      triggerAriaLabel="Request custom order"
      triggerClassName="inline-flex items-center justify-center rounded-full max-sm:min-h-11 max-sm:min-w-11 max-sm:text-neutral-700 max-sm:transition-colors max-sm:hover:bg-[#F3EFE7] sm:btn sm:btn-sm sm:btn-secondary"
    />
  );
}

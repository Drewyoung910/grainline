"use client";
import CustomOrderRequestForm from "@/components/CustomOrderRequestForm";
import { CustomWork } from "@/components/icons";
import { useSearchParams } from "next/navigation";
import { messageInboxReturnPath } from "@/lib/messageInboxNavigation";

type Props = {
  viewerId: string;
  sellerUserId: string;
  sellerName: string;
  compact?: boolean;
};

export default function ThreadCustomOrderButton({ viewerId, sellerUserId, sellerName, compact = false }: Props) {
  const params = useSearchParams();
  const inboxReturnPath = messageInboxReturnPath(params.get("returnTo") ?? `/messages?${params.toString()}`);
  return (
    <CustomOrderRequestForm
      viewerId={viewerId}
      sellerUserId={sellerUserId}
      sellerName={sellerName}
      inboxReturnPath={inboxReturnPath}
      triggerLabel={compact ? <CustomWork size={19} /> : <><CustomWork size={15} />Request custom order</>}
      triggerAriaLabel={compact ? "Request custom order" : undefined}
      triggerClassName={compact
        ? "inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-neutral-700 transition-colors hover:bg-[#F3EFE7]"
        : "btn btn-sm btn-secondary"}
    />
  );
}

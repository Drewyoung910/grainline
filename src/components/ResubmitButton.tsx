"use client";
import { useState, useTransition } from "react";
import { useToast } from "@/components/Toast";
import { publishListingAction } from "@/app/seller/[id]/shop/actions";

export default function ResubmitButton({
  listingId,
  label = "Resubmit",
}: {
  listingId: string;
  label?: string;
}) {
  const [isPending, startTransition] = useTransition();
  const { toast } = useToast();
  const [message, setMessage] = useState<string | null>(null);

  return (
    <>
      <button
        disabled={isPending}
        onClick={() => {
          setMessage(null);
          startTransition(async () => {
            try {
              const result = await publishListingAction(listingId);
              if ("error" in result) {
                setMessage(result.error);
              } else if (result.warning) {
                // Publishing can remove this button from the refreshed list.
                toast(result.warning, "error");
              } else if (result.status === "ACTIVE") {
                setMessage("Published.");
              } else {
                setMessage("Resubmitted for review.");
              }
            } catch {
              setMessage("We couldn't confirm that change. Reload the page to check the listing before trying again.");
            }
          });
        }}
        className="btn btn-warning btn-sm"
      >
        {isPending ? "..." : label}
      </button>
      {message && <span className="text-[10px] text-neutral-500">{message}</span>}
    </>
  );
}

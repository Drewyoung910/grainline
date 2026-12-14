"use client";
import { useState, useTransition } from "react";
import { publishListingAction } from "@/app/seller/[id]/shop/actions";

export default function ResubmitButton({
  listingId,
  revision,
  label = "Resubmit",
}: {
  listingId: string;
  revision: number;
  label?: string;
}) {
  const [isPending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  return (
    <>
      <button
        disabled={isPending}
        onClick={() => {
          setMessage(null);
          startTransition(async () => {
            try {
              const result = await publishListingAction(listingId, revision);
              if ("error" in result) {
                setMessage(result.error);
              } else if (result.warning) {
                setMessage(result.warning);
              } else if (result.status === "ACTIVE") {
                setMessage("Published.");
              } else {
                setMessage("Resubmitted for review.");
              }
            } catch {
              setMessage("We couldn’t confirm the change. Reload to check the listing status.");
            }
          });
        }}
        className="btn btn-warning btn-sm"
      >
        {isPending ? "..." : label}
      </button>
      {message && <span role="status" className="text-xs text-neutral-600">{message}</span>}
    </>
  );
}

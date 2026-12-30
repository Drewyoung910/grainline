"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";

type FinalCommissionStatus = "FULFILLED" | "CLOSED";

export default function MarkStatusButtons({ requestId }: { requestId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [loading, setLoading] = React.useState<string | null>(null);
  const submitting = React.useRef(false);
  const [outcome, setOutcome] = React.useState<string | null>(null);

  const unconfirmed = "We couldn’t confirm the change. Check the current status before trying again.";
  const CONFIRM: Record<FinalCommissionStatus, string> = {
    FULFILLED: "Mark this request fulfilled? It closes for good. This does not place an order or transfer money. This can't be undone.",
    CLOSED: "Close this request? Makers will no longer be able to express interest. This can't be undone.",
  };

  async function updateStatus(status: FinalCommissionStatus) {
    if (submitting.current || outcome) return;
    // Both are final and notify makers, so make an accidental tap harmless.
    if (!window.confirm(CONFIRM[status])) return;
    submitting.current = true;
    setLoading(status);
    try {
      const res = await fetch(`/api/commission/${requestId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => null) as {
        id?: unknown;
        status?: unknown;
        error?: unknown;
      } | null;
      if (!res.redirected && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 409) {
        toast(
          typeof data?.error === "string" && data.error
            ? data.error
            : "Could not update commission request.",
          "error",
        );
        submitting.current = false;
        setLoading(null);
        return;
      }
      if (
        res.status === 409
        && !res.redirected
        && data?.error === "Commission request is no longer open"
        && Object.keys(data).length === 1
      ) {
        setOutcome("This request is no longer open.");
      } else if (
        res.status === 200
        && !res.redirected
        && data?.id === requestId
        && data.status === status
        && Object.keys(data).length === 2
      ) {
        const message = status === "FULFILLED"
          ? "Request marked fulfilled."
          : "Request closed.";
        setOutcome(message);
        toast(message, "success");
      } else {
        setOutcome(unconfirmed);
      }
    } catch {
      setOutcome(unconfirmed);
    }
    // The transition is irreversible and a response can be lost after commit.
    // Keep both actions disabled until the buyer gets a fresh server view.
    router.refresh();
  }

  if (outcome) {
    return (
      <p role="status" className="text-sm">
        {outcome}{" "}
        <button
          type="button"
          className="underline underline-offset-2"
          onClick={() => window.location.reload()}
        >
          Reload this request
        </button>
      </p>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => updateStatus("FULFILLED")}
        disabled={!!loading}
        className="btn btn-success btn-sm"
      >
        {loading === "FULFILLED" ? "Updating…" : "Mark as Fulfilled"}
      </button>
      <button
        type="button"
        onClick={() => updateStatus("CLOSED")}
        disabled={!!loading}
        className="btn btn-secondary btn-sm"
      >
        {loading === "CLOSED" ? "Updating…" : "Close Request"}
      </button>
    </>
  );
}

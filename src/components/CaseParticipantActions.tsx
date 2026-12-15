"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { readApiErrorMessage } from "@/lib/apiError";

type Action = "mark-resolved" | "escalate";
type Props = {
  caseId: string;
  threadHref: string;
  actor: "buyer" | "seller";
  marked: boolean;
  pendingClose: boolean;
  canMark: boolean;
  canEscalate: boolean;
};

function confirmed(data: unknown, action: Action, { caseId, actor }: Props) {
  if (!data || typeof data !== "object" || !("ok" in data) || data.ok !== true) return false;
  if (action === "escalate") {
    return "caseId" in data && data.caseId === caseId && "escalated" in data && data.escalated === 1
      && "status" in data && data.status === "UNDER_REVIEW";
  }
  if (!("id" in data) || data.id !== caseId || !("status" in data)
    || !("buyerMarkedResolved" in data) || typeof data.buyerMarkedResolved !== "boolean"
    || !("sellerMarkedResolved" in data) || typeof data.sellerMarkedResolved !== "boolean") return false;
  return (actor === "buyer" ? data.buyerMarkedResolved : data.sellerMarkedResolved)
    && (data.status === "RESOLVED" || (data.status === "PENDING_CLOSE"
      && data.buyerMarkedResolved !== data.sellerMarkedResolved));
}

export default function CaseParticipantActions(props: Props) {
  const { caseId, actor, marked, pendingClose, canMark, canEscalate } = props;
  const router = useRouter();
  const locked = useRef(false);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function submit(action: Action) {
    if (locked.current) return;
    const escalating = action === "escalate";
    if (!window.confirm(escalating
      ? "Send this case to staff? You won’t be able to add messages or evidence during review. Send any unfinished reply first."
      : "Mark this case resolved? This can close the case without issuing a refund. Send any unfinished reply first. Only confirm if the issue is settled.")) return;

    locked.current = true;
    setBusy(action);
    setError("");
    try {
      const response = await fetch(`/api/cases/${encodeURIComponent(caseId)}/${action}`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
      });
      if ([400, 401, 403, 404, 429].includes(response.status)) {
        setError(await readApiErrorMessage(response, "Could not update this case."));
        locked.current = false;
        return;
      }
      if (response.status === 409) {
        setNotice("The case changed. Check its latest status before trying again.");
      } else if (response.status === 200 && confirmed(await response.json(), action, props)) {
        setNotice(escalating ? "Case sent to staff for review." : "Your resolution was recorded.");
      } else {
        setNotice("We couldn’t confirm the update. Check the case before trying again.");
      }
    } catch {
      setNotice("We couldn’t confirm the update. Check the case before trying again.");
    } finally {
      setBusy(null);
    }
    // Keep both actions locked until the server supplies a changed case snapshot.
    router.refresh();
  }

  const counterpart = actor === "buyer" ? "maker" : "buyer";
  return (
    <div className="border-t border-neutral-100 bg-neutral-50 px-4 py-3 space-y-2 text-sm">
      {pendingClose && !notice && (
        <p>
          {marked ? "You marked this case resolved." : `The ${counterpart} marked this case resolved.`}
          {" "}If it isn’t settled, {canEscalate ? "escalate to staff" : "reply to reopen the discussion"}.
          After 7 days of inactivity the case can close without a refund.
        </p>
      )}
      {error && <p role="alert" className="text-red-600">{error}</p>}
      {notice ? (
        <p role="status">{notice}{" "}
          <button type="button" className="underline" onClick={() => router.refresh()}>Refresh case</button>{" "}
          <a href={props.threadHref} target="_blank" rel="noopener noreferrer" className="underline">
            Check case in a new tab
          </a>
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {canMark && !marked && (
            <button type="button" disabled={!!busy} onClick={() => submit("mark-resolved")} className="btn btn-success btn-sm">
              {busy === "mark-resolved" ? "Marking…" : "Mark Resolved"}
            </button>
          )}
          {canEscalate && (
            <button type="button" disabled={!!busy} onClick={() => submit("escalate")} className="btn btn-secondary btn-sm">
              {busy === "escalate" ? "Escalating…" : "Escalate to Staff"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

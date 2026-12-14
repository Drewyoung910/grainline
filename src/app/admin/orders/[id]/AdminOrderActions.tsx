"use client";

import { useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import { appendNote, markReviewed, recordLabelVoided, type AdminOrderActionState } from "../../actions";
import {
  inspectClosedRefund,
  reconcileAmbiguousOrderRefund,
  type RefundReconciliationActionState,
} from "./refundReconciliationActions";

const initialState: AdminOrderActionState = { ok: false };

function SubmitButton({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="btn btn-secondary btn-sm active:bg-neutral-100"
    >
      {pending ? "Saving..." : children}
    </button>
  );
}

function ActionMessage({
  state,
}: {
  state: AdminOrderActionState | RefundReconciliationActionState;
}) {
  if (state.error) {
    return (
      <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
        {state.error}
      </div>
    );
  }
  if (state.ok) {
    return (
      <div role="status" className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
        {"message" in state && state.message ? state.message : "Saved."}
      </div>
    );
  }
  return null;
}

function ClosedRefundCheck({ orderId }: { orderId: string }) {
  const [state, action, pending] = useActionState<RefundReconciliationActionState, FormData>(
    inspectClosedRefund.bind(null, orderId), initialState,
  );
  return (
    <div className="space-y-2">
      <form action={action}>
        <button type="submit" disabled={pending} className="btn btn-secondary btn-sm">
          {pending ? "Checking…" : "Compare test refund with Stripe"}
        </button>
      </form>
      <p className="text-sm text-neutral-600">This check cannot clear a hold or issue a refund.</p>
      <p role="status" className="text-sm text-amber-900">
        {!pending && (state.error ?? state.message)}
      </p>
      {!pending && state.matchVersion && (
        <form action={action} className="space-y-2">
          <input type="hidden" name="matchVersion" value={state.matchVersion} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" required name="confirmed" value="yes" className="mt-1" />
            I checked the test refund history. Recording this match leaves the order review open.
          </label>
          {state.interrupted && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" required name="transfers" value="checked" className="mt-1" />
              I verified that no seller transfer or reversal needs follow-up. Marking this order reviewed will resolve the interrupted check.
            </label>
          )}
          <button type="submit" className="btn btn-secondary btn-sm">Recheck and record match</button>
        </form>
      )}
    </div>
  );
}

export default function AdminOrderActions({
  orderId,
  reviewNeeded,
  reviewVersion,
  postageReady,
  labelStatus,
  packageLabels,
  labelClawbackStatus,
  canReconcileRefundClaim,
  canInspectClosedRefund,
  refundClaimState,
}: {
  orderId: string;
  reviewNeeded: boolean;
  reviewVersion: string | null;
  postageReady?: boolean;
  labelStatus: string | null;
  packageLabels: { id: string; description: string }[] | null;
  labelClawbackStatus: string | null;
  canReconcileRefundClaim: boolean;
  canInspectClosedRefund: boolean;
  refundClaimState: "pending" | "ambiguous" | null;
}) {
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [reviewState, reviewAction] = useActionState(markReviewed.bind(null, orderId, reviewVersion), initialState);
  const [labelState, labelAction] = useActionState(recordLabelVoided.bind(null, orderId), initialState);
  const [noteState, noteAction] = useActionState(appendNote.bind(null, orderId), initialState);
  const [refundState, refundAction, refundPending] = useActionState<RefundReconciliationActionState, FormData>(
    reconcileAmbiguousOrderRefund.bind(null, orderId),
    initialState,
  );
  const hasLabel = labelStatus === "PURCHASED" && (packageLabels === null || packageLabels.length > 0);
  const deductionSettled = packageLabels === null
    ? labelClawbackStatus !== "RETRY_PENDING" && labelClawbackStatus !== "RETRYING"
    : labelClawbackStatus === "REVERSED" || labelClawbackStatus === "NOT_REQUIRED";

  useEffect(() => {
    if (noteState.ok) noteRef.current?.form?.reset();
  }, [noteState.ok]);

  return (
    <div className="space-y-5">
      {canReconcileRefundClaim && refundClaimState && (
        <div className="space-y-3 rounded-lg border border-red-200 bg-red-50 p-4">
          <div>
            <p className="text-sm font-semibold text-red-950">
              Refund claim requires exact Stripe reconciliation
            </p>
            <p className="mt-1 text-sm text-red-900">
              Check Stripe first. This step can hold a claim for review. It cannot issue a refund,
              record one or release the claim. A separate retry may issue a refund.
            </p>
            <p className="mt-1 text-xs text-red-800">
              Current local state: {refundClaimState === "ambiguous"
                ? "provider outcome requires review"
                : "refund finalization is pending"}.
            </p>
          </div>
          <form action={refundAction}>
            <button type="submit" disabled={refundPending} className="btn btn-secondary btn-sm">
              {refundPending ? "Checking…" : "Check Stripe without issuing a refund"}
            </button>
          </form>
          {!refundPending && refundState.proposal && (
            <form key={refundState.proposal.version} action={refundAction} className="space-y-3">
              <p role="status" className="text-sm text-red-950">{refundState.proposal.explanation}</p>
              <input type="hidden" name="version" value={refundState.proposal.version} />
              <label htmlFor="refund-reconciliation-reason" className="block text-sm font-medium text-red-950">
                Reason for this decision
              </label>
              <textarea id="refund-reconciliation-reason" name="confirmationReason" rows={3}
                minLength={10} maxLength={1000} required
                className="w-full rounded-md border border-red-200 bg-white px-3 py-2 text-sm"
              />
              <label className="flex items-start gap-2 text-sm text-red-950">
                <input type="checkbox" name="confirmed" value="yes" required className="mt-1" />
                I verified the original charge, partial refunds and seller transfer reversals in Stripe.
              </label>
              <p className="text-xs text-red-900">Confirm within five minutes. Grainline will recheck the claim and payment first.</p>
              <SubmitButton>{refundState.proposal.label}</SubmitButton>
            </form>
          )}
        </div>
      )}

      {!refundPending && !refundState.proposal && <ActionMessage state={refundState} />}

      {reviewNeeded && !reviewVersion && !postageReady && (
        <p className="text-sm text-amber-900">
          This review stays open. Check the refund history, open claims, disputes and label costs.
          If the records disagree, do not issue another refund. Verify the payment in Stripe.
          Reload the order to check for updates.
        </p>
      )}

      {canInspectClosedRefund && !refundClaimState && reviewNeeded && !reviewVersion && (
        <ClosedRefundCheck key={orderId} orderId={orderId} />
      )}

      {reviewNeeded && reviewVersion && (
        <div className="space-y-2">
          <p className="text-sm text-neutral-600">
            Check all remaining warnings, including seller transfers, shipping and label costs. Marking the order reviewed also closes any verified interrupted check. It does not issue a refund or change fulfillment.
          </p>
          <form action={reviewAction} className="space-y-2">
            <SubmitButton>Mark as Reviewed</SubmitButton>
            <div role="status"><ActionMessage state={reviewState} /></div>
          </form>
        </div>
      )}

      {hasLabel && !deductionSettled && (
        <p className="text-sm text-amber-900">
          Resolve the pending postage deduction before recording a voided label.
        </p>
      )}
      {hasLabel && deductionSettled && (
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="text-sm text-amber-900">
            Only use this after staff has voided or reconciled the carrier label outside Grainline.
            {packageLabels
              ? " Match the package to the carrier confirmation. Review prior postage deductions separately. Recording this does not credit the maker."
              : " Recording this does not credit postage or guarantee refund eligibility."}
          </p>
          <form
            action={labelAction}
            className="space-y-2"
            onSubmit={(event) => {
              const id = new FormData(event.currentTarget).get("packageId");
              const chosen = packageLabels?.find(option => option.id === id);
              const confirmed = packageLabels
                ? chosen && window.confirm(`Confirm the carrier void or external reconciliation for ${chosen.description} only.`)
                : window.confirm("Confirm that the carrier label has already been voided or externally reconciled. Check prior postage deductions before refunding.");
              if (!confirmed) {
                event.preventDefault();
              }
            }}
          >
            {packageLabels && (
              <label className="block text-sm font-medium text-amber-950">
                Purchased label
                <select name="packageId" required defaultValue=""
                  className="mt-1 block w-full rounded-md border border-amber-300 bg-white px-3 py-2">
                  <option value="" disabled>Choose a package</option>
                  {packageLabels.map(option =>
                    <option key={option.id} value={option.id}>{option.description}</option>)}
                </select>
              </label>
            )}
            <label htmlFor="label-void-evidence" className="block text-sm font-medium text-amber-950">
              Carrier void or reconciliation evidence
            </label>
            <textarea
              id="label-void-evidence"
              name="evidence"
              rows={3}
              minLength={10}
              maxLength={1000}
              required
              placeholder="Record the carrier confirmation, provider reference, or reconciliation details..."
              className="w-full rounded-md border border-amber-300 bg-white px-3 py-2 text-sm"
            />
            <SubmitButton>Record Label Voided</SubmitButton>
            <ActionMessage state={labelState} />
          </form>
        </div>
      )}

      <div className="space-y-2">
        <p className="text-sm font-medium text-neutral-700">Append internal note</p>
        <form action={noteAction} className="space-y-2">
          <textarea
            ref={noteRef}
            name="note"
            rows={3}
            maxLength={2000}
            placeholder="Add an internal note..."
            required
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
          />
          <SubmitButton>Append Note</SubmitButton>
          <ActionMessage state={noteState} />
        </form>
      </div>
    </div>
  );
}

"use client";

import { useAuth } from "@clerk/nextjs";
import { useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import { appendNote, markReviewed, recordLabelVoided, type AdminOrderActionState } from "../../actions";
import {
  reconcileAmbiguousOrderRefund,
  type RefundReconciliationActionState,
} from "./refundReconciliationActions";

const initialState: AdminOrderActionState = { ok: false };

function SubmitButton({ children, disabled = false }: { children: React.ReactNode; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending || disabled}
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
  if ("checkPin" in state && state.checkPin) {
    return (
      <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
        {state.error}{" "}
        <a href="/admin/orders" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
          Open Orders to check access
        </a>
        . The draft was cleared. Check the order before entering the text again.
      </div>
    );
  }
  if (state.error) {
    return (
      <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
        {state.error}
      </div>
    );
  }
  if (state.ok) {
    return (
      <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
        {"message" in state && state.message ? state.message : "Saved."}
      </div>
    );
  }
  return null;
}

// React can reset uncontrolled fields before the new action result arrives.
// Hold one submission locally until it settles, and only recover known refusals.
function useOrderDraft(
  state: AdminOrderActionState,
  pending: boolean,
  staffId: string,
  staffRole: string,
  viewerKey?: string,
) {
  const field = useRef<HTMLTextAreaElement>(null);
  const dispatching = useRef(false);
  const submitted = useRef<{ viewerKey: string; text: string } | null>(null);

  useEffect(() => {
    dispatching.current = false;
    const draft = submitted.current;
    if (!draft) return;
    if (draft.viewerKey !== viewerKey) {
      submitted.current = null;
      return;
    }
    if (pending) return;
    submitted.current = null;
    const input = field.current;
    if (!state.ok && staffId && state.restoreFor?.id === staffId &&
        state.restoreFor.role === staffRole && input && !input.value) {
      input.value = draft.text;
    }
  }, [state, pending, staffId, staffRole, viewerKey]);

  function capture(event: React.FormEvent<HTMLFormElement>) {
    const draft = viewerKey && field.current ? { viewerKey, text: field.current.value } : null;
    submitted.current = draft;
    // A later listener can cancel dispatch without a pending render or a reply.
    // Guard this event turn only. React owns the lock during the action.
    dispatching.current = true;
    queueMicrotask(() => {
      dispatching.current = false;
      if (event.defaultPrevented && submitted.current === draft) submitted.current = null;
    });
  }
  function busy() {
    return pending || dispatching.current;
  }
  return { field, capture, busy };
}

export default function AdminOrderActions({
  orderId,
  staffId,
  staffRole,
  reviewNeeded,
  labelStatus,
  labelClawbackStatus,
  canReconcileRefundClaim,
  refundClaimState,
}: {
  orderId: string;
  staffId: string;
  staffRole: string;
  reviewNeeded: boolean;
  labelStatus: string | null;
  labelClawbackStatus: string | null;
  canReconcileRefundClaim: boolean;
  refundClaimState: "pending" | "ambiguous" | null;
}) {
  const viewer = useAuth();
  const viewerKey = viewer?.isLoaded && viewer.userId && viewer.sessionId
    ? JSON.stringify([viewer.userId, viewer.sessionId])
    : undefined;
  const [reviewState, reviewAction] = useActionState(markReviewed.bind(null, orderId), initialState);
  const [labelState, labelAction, labelPending] = useActionState(recordLabelVoided.bind(null, orderId), initialState);
  const [noteState, noteAction, notePending] = useActionState(appendNote.bind(null, orderId), initialState);
  const [refundState, refundAction] = useActionState<RefundReconciliationActionState, FormData>(
    reconcileAmbiguousOrderRefund.bind(null, orderId),
    initialState,
  );
  const noLabelRetry =
    labelClawbackStatus !== "RETRY_PENDING" &&
    labelClawbackStatus !== "RETRYING";
  const canRecordLabelVoided = labelStatus === "PURCHASED" && noLabelRetry;
  const canMarkReviewed = noLabelRetry && labelClawbackStatus !== "MANUAL_REVIEW";

  const { field: labelField, capture: captureLabel, busy: labelBusy } = useOrderDraft(labelState, labelPending, staffId, staffRole, viewerKey);
  const { field: noteField, capture: captureNote, busy: noteBusy } = useOrderDraft(noteState, notePending, staffId, staffRole, viewerKey);

  return (
    <div className="space-y-5">
      {/* A successful release can remove the claim form in this same refresh. */}
      {reviewNeeded && refundState.checkoutReleaseNotice && (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {refundState.checkoutReleaseNotice}
        </p>
      )}
      {canReconcileRefundClaim && refundClaimState && (
        <div className="space-y-3 rounded-lg border border-red-200 bg-red-50 p-4">
          <div>
            <p className="text-sm font-semibold text-red-950">
              Refund claim requires exact Stripe reconciliation
            </p>
            <p className="mt-1 text-sm text-red-900">
              This inspects Stripe for the database-derived claim. Grainline will
              derive the only safe result: record the existing refund, retry the
              same idempotency scope while it is still safe, wait, or release a
              claim only after the no-effect safety window.
            </p>
            <p className="mt-1 text-xs text-red-800">
              Current local state: {refundClaimState === "ambiguous"
                ? "provider outcome requires review"
                : "refund finalization is pending"}.
            </p>
          </div>
          <form action={refundAction} className="space-y-2">
            <label
              htmlFor="refund-reconciliation-reason"
              className="block text-sm font-medium text-red-950"
            >
              Reconciliation reason
            </label>
            <textarea
              id="refund-reconciliation-reason"
              name="reason"
              rows={3}
              minLength={10}
              maxLength={1000}
              required
              placeholder="Describe why this exact refund claim is being reconciled..."
              className="w-full rounded-md border border-red-200 bg-white px-3 py-2 text-sm"
            />
            <SubmitButton>Inspect Stripe and reconcile exact claim</SubmitButton>
            {!refundState.checkoutReleaseNotice && <ActionMessage state={refundState} />}
          </form>
        </div>
      )}

      {reviewNeeded && !canMarkReviewed && (
        <p className="text-sm text-amber-900">
          {labelClawbackStatus === "MANUAL_REVIEW" ? (
            <>
              Shipping label cost needs manual review. Match any transfer reversal to the exact label purchase.
              The order and amount alone cannot prove a match. This page cannot settle the deduction.
            </>
          ) : (
            <>
              Shipping label cost is unresolved.{" "}
              {labelClawbackStatus === "RETRY_PENDING" ? "Grainline has marked the deduction for retry." : "The deduction is marked in progress."}
            </>
          )}{" "}
          Keep this review open. Do not start a separate deduction.
        </p>
      )}
      {reviewNeeded && canMarkReviewed && (
        <div className="space-y-2">
          <p className="text-sm text-neutral-600">
            Once you have resolved the review note, mark this order as reviewed.
          </p>
          <form action={reviewAction} className="space-y-2">
            <SubmitButton>Mark as Reviewed</SubmitButton>
            <ActionMessage state={reviewState} />
          </form>
        </div>
      )}

      <p id="staff-draft-help" className="text-sm text-neutral-600">
        If your admin PIN may have expired,{" "}
        <a href="/admin/orders" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
          open Orders in a new tab
        </a>{" "}
        before submitting. Enter your PIN there if asked, then return here to submit.
        A rejected PIN check, a reload or an account change can clear unsaved evidence and notes.
        {" "}Refunds, disputes and Case decisions can replace saved review notes.
        Don’t use this field as your only copy of evidence.
      </p>

      {canRecordLabelVoided && (
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="text-sm text-amber-900">
            Only use this after staff has voided or reconciled the carrier label outside Grainline.
            Grainline records both outcomes as VOIDED. This does not void postage, settle its cost or issue a refund.
            This flags the order for review. Other refund checks still apply.
          </p>
          <form
            key={viewerKey}
            action={labelAction}
            className="space-y-2"
            onSubmit={(event) => {
              if (event.defaultPrevented || labelBusy() || !window.confirm("Confirm that the carrier label has already been voided or externally reconciled. Grainline records both outcomes as VOIDED. This flags the order for review. Other refund checks still apply.")) {
                event.preventDefault();
                return;
              }
              captureLabel(event);
            }}
          >
            <label htmlFor="label-void-evidence" className="block text-sm font-medium text-amber-950">
              Carrier void or reconciliation evidence
            </label>
            <textarea
              id="label-void-evidence"
              ref={labelField}
              disabled={!viewerKey}
              aria-describedby="staff-draft-help"
              readOnly={labelPending}
              name="evidence"
              rows={3}
              minLength={10}
              maxLength={1000}
              required
              placeholder="Record the carrier confirmation, provider reference, or reconciliation details..."
              className="w-full rounded-md border border-amber-300 bg-white px-3 py-2 text-sm"
            />
            <SubmitButton disabled={!viewerKey}>Record Label Voided in Grainline</SubmitButton>
            <ActionMessage state={labelState} />
          </form>
        </div>
      )}

      <div className="space-y-2">
        <p className="text-sm font-medium text-neutral-700">Append internal note</p>
        <form key={viewerKey} action={noteAction} onSubmit={event => {
          if (event.defaultPrevented || noteBusy()) event.preventDefault();
          else captureNote(event);
        }} className="space-y-2">
          <textarea
            ref={noteField}
            disabled={!viewerKey}
            aria-describedby="staff-draft-help"
            readOnly={notePending}
            name="note"
            rows={3}
            maxLength={2000}
            placeholder="Add an internal note..."
            required
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
          />
          <SubmitButton disabled={!viewerKey}>Append Note</SubmitButton>
          <ActionMessage state={noteState} />
        </form>
      </div>
    </div>
  );
}

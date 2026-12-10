"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import CommissionRequestForm from "@/components/CommissionRequestForm";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";

const DISCARD_PROMPT = "Discard this request? What you typed won't be saved.";

export default function CommissionRequestPageForm({
  canPostLocal,
}: {
  canPostLocal: boolean;
}) {
  const router = useRouter();
  const dirtyRef = React.useRef(false);
  const postedRef = React.useRef(false);
  // Same protection as the dialog version: closing the tab, following a link
  // or pressing Back asks first while the request has unsaved text.
  const { armHistoryGuard, releaseHistoryGuard } = useUnsavedChangesGuard({
    isDirty: () => dirtyRef.current && !postedRef.current,
    message: DISCARD_PROMPT,
    onDiscard: () => { dirtyRef.current = false; },
  });
  const handleDirtyChange = React.useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
    if (dirty) armHistoryGuard();
  }, [armHistoryGuard]);
  // History length on arrival. The Back guard adds an entry, so the live
  // length can't tell whether this tab has a page to go back to.
  const arrivalHistoryLengthRef = React.useRef(0);
  React.useEffect(() => {
    arrivalHistoryLengthRef.current = window.history.length;
  }, []);

  return (
    <CommissionRequestForm
      canPostLocal={canPostLocal}
      onDirtyChange={handleDirtyChange}
      onPosted={() => {
        postedRef.current = true;
        dirtyRef.current = false;
        if (releaseHistoryGuard()) router.replace("/commission");
        else router.push("/commission");
      }}
      onCancel={() => {
        if (dirtyRef.current && !window.confirm(DISCARD_PROMPT)) return;
        dirtyRef.current = false;
        // A tab opened straight onto this page has nowhere to go back to.
        if (arrivalHistoryLengthRef.current > 1) router.back();
        else router.push("/commission");
      }}
    />
  );
}

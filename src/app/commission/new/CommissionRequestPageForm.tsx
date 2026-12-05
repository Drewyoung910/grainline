"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import CommissionRequestForm from "@/components/CommissionRequestForm";

const DISCARD_PROMPT = "Discard this request? What you typed won't be saved.";

export default function CommissionRequestPageForm({
  canPostLocal,
}: {
  canPostLocal: boolean;
}) {
  const router = useRouter();
  const dirtyRef = React.useRef(false);
  const postedRef = React.useRef(false);
  const handleDirtyChange = React.useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
  }, []);

  // Same protection as the dialog version: closing the tab or following a
  // link away asks first while the request has unsaved text.
  React.useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current || postedRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const onClick = (event: MouseEvent) => {
      if (!dirtyRef.current || postedRef.current || event.defaultPrevented) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!anchor || anchor.getAttribute("target") === "_blank") return;
      if (!window.confirm(DISCARD_PROMPT)) {
        event.preventDefault();
        event.stopPropagation();
      } else {
        dirtyRef.current = false;
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  return (
    <CommissionRequestForm
      canPostLocal={canPostLocal}
      onDirtyChange={handleDirtyChange}
      onPosted={() => {
        postedRef.current = true;
        router.push("/commission");
      }}
      onCancel={() => {
        if (dirtyRef.current && !window.confirm(DISCARD_PROMPT)) return;
        dirtyRef.current = false;
        // A tab opened straight onto this page has nowhere to go back to.
        if (window.history.length > 1) router.back();
        else router.push("/commission");
      }}
    />
  );
}

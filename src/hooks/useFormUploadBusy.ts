"use client";

import { useEffect, useId, useRef } from "react";

// Capture the form while attached. The last photo can unmount its uploader
// before completion, and a detached element can no longer bubble to the form.
export function useFormUploadBusy<T extends HTMLElement>(busy: boolean) {
  const ref = useRef<T>(null);
  const id = useId();
  useEffect(() => {
    if (!busy) return;
    const root = ref.current;
    const target = root?.closest("form") ?? root;
    function notify(active: boolean) {
      target?.dispatchEvent(new CustomEvent("grainline:upload-busy", {
        bubbles: true, detail: { id, busy: active },
      }));
    }
    notify(true);
    return () => notify(false);
  }, [busy, id]);
  return ref;
}

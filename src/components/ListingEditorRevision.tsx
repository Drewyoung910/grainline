"use client";

import { useState } from "react";

// A stock adjustment refreshes server props without replacing the draft.
// Advance this baseline only when the parent starts a new editing session.
export default function ListingEditorRevision({ revision, stockRevision }: { revision: string; stockRevision: string }) {
  const [opened] = useState(revision);
  const [openedStock] = useState(stockRevision);
  return (
    <>
      <input type="hidden" name="editorRevision" value={opened} />
      <input type="hidden" name="editorStockRevision" value={openedStock} />
      {opened !== revision && (
        <p role="alert" className="text-sm text-red-700">
          This listing changed since you opened it. Copy your edits before reloading.
        </p>
      )}
    </>
  );
}

"use client";

import { useState } from "react";

export default function CopyReference({ value, label }: { value: string; label: string }) {
  const [result, setResult] = useState<{ value: string; copied: boolean } | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult({ value, copied: true });
    } catch {
      setResult({ value, copied: false });
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <button
        type="button"
        onClick={copy}
        className="min-h-9 font-medium underline underline-offset-4"
      >
        Copy {label}
      </button>
      <span role="status" className="min-w-0 wrap-anywhere">
        {result?.value === value && (result.copied
          ? "Copied"
          : (
            <>
              Select the ID and copy it manually.{" "}
              <span
                role="textbox"
                aria-readonly="true"
                aria-label={label}
                tabIndex={0}
                onFocus={(event) => event.currentTarget.ownerDocument.getSelection()?.selectAllChildren(event.currentTarget)}
                className="select-all break-all font-mono"
              >
                {value}
              </span>
            </>
          ))}
      </span>
    </div>
  );
}

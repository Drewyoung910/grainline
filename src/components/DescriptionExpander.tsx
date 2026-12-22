// src/components/DescriptionExpander.tsx
"use client";

import { useId, useState } from "react";

export default function DescriptionExpander({ text, previewEnd }: { text: string; previewEnd: number }) {
  const [expanded, setExpanded] = useState(false);
  const textId = useId();

  const needsTruncation = text.length > previewEnd;

  return (
    <div>
      {/* Desktop: always show full */}
      <p className="hidden sm:block whitespace-pre-line">
        {text}
      </p>
      {/* Mobile: truncated with expand */}
      <div className="sm:hidden">
        <p
          id={textId}
          key={expanded ? "full" : "short"}
          className={`whitespace-pre-line${expanded ? " text-reveal-in" : ""}`}
        >
          {needsTruncation && !expanded ? text.slice(0, previewEnd) + "…" : text}
        </p>
        {needsTruncation && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            aria-controls={textId}
            className="mt-1 inline-flex min-h-11 items-center text-sm text-neutral-700 underline underline-offset-4"
          >
            {expanded ? "Show less" : "Read more"}
          </button>
        )}
      </div>
    </div>
  );
}

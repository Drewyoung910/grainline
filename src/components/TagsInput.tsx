// src/components/TagsInput.tsx
"use client";

import * as React from "react";
import { MAX_TAG_LENGTH, tagBeforeTruncation } from "@/lib/tags";
import { notifyFormDraftChange } from "@/lib/formDraftChange";

function parseTags(tags: string[], raw: string, max: number) {
  const next = [...tags];
  for (const part of raw.split(/[,;\r\n]/)) {
    if (!part.trim()) continue;
    const tag = tagBeforeTruncation(part);
    if (!tag) return { error: "Use letters or numbers in each tag." };
    if (tag.length > MAX_TAG_LENGTH) return { error: `Shorten each tag to ${MAX_TAG_LENGTH} characters or fewer.` };
    // Repeating a tag loses nothing, so it must not hold up a paste or a save.
    if (next.includes(tag)) continue;
    if (next.length >= max) return { error: `You can add up to ${max} tags. Remove one or clear the extra text.` };
    next.push(tag);
  }
  return { tags: next, error: "" };
}

export default function TagsInput({
  name = "tagsJson",
  initial = [],
  max = 10,
  placeholder = "Add a tag and press Enter",
}: {
  name?: string;          // hidden input name
  initial?: ReadonlyArray<string>; // starting tags
  max?: number;           // max chips
  placeholder?: string;
}) {
  const [tags, setTags] = React.useState<string[]>(
    Array.isArray(initial) ? [...initial] : []
  );
  const [value, setValue] = React.useState("");
  const rootRef = React.useRef<HTMLDivElement>(null);

  const [showError, setShowError] = React.useState(false);
  const messageId = React.useId();
  const draft = parseTags(tags, value, max);

  function commit() {
    if (!draft.tags) {
      setShowError(true);
      return;
    }
    if (draft.tags.length !== tags.length) {
      setTags(draft.tags);
      notifyFormDraftChange(rootRef.current);
    }
    setValue("");
    setShowError(false);
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Enter while a Japanese or Chinese keyboard is composing confirms the
    // word; it is not a request to add the tag yet. Safari reports keyCode
    // 229 for that keystroke.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commit();
    }
  };

  const remove = (t: string) => {
    setTags((prev) => prev.filter((x) => x !== t));
    notifyFormDraftChange(rootRef.current);
  };

  // Pasting a comma-, semicolon- or line-separated list adds each item as a
  // tag. The paste joins whatever is already typed (at the cursor), so
  // "handm" + "ade" becomes "handmade" rather than replacing the draft.
  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!text || !/[,;\n]/.test(text)) return; // plain text: let it paste normally
    e.preventDefault();
    const input = e.currentTarget;
    const start = input.selectionStart ?? value.length;
    const end = input.selectionEnd ?? value.length;
    const combined = value.slice(0, start) + text + value.slice(end);
    // Keep the entire paste editable if any part would be lost.
    const raw = combined.replace(/\r\n?|\n/g, ",");
    const parts = raw.split(/[,;]/);
    const tail = (parts.pop() ?? "").trimStart();
    const prefix = parseTags(tags, parts.join(","), max);
    const error = parseTags(tags, raw, max).error;
    if (error || !prefix.tags) {
      setValue(raw);
      setShowError(true);
    } else {
      setTags(prefix.tags);
      setValue(tail);
      setShowError(false);
    }
    notifyFormDraftChange(rootRef.current);
  };

  return (
    <div ref={rootRef} className="rounded-md border border-neutral-200 bg-white px-2 py-2 field-shell">
      <div className="flex flex-wrap items-center gap-2">
        {tags.map((t) => (
          <span
            key={t}
            className="inline-flex items-center gap-2 rounded-full bg-neutral-100 px-3 py-1 text-xs"
          >
            #{t}
            {/* The 24px button keeps the chip compact; on touch an invisible ::after grows its hit area to 44px. */}
            <button
              type="button"
              onClick={() => remove(t)}
              className="relative -my-1 -mr-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full text-sm leading-none hover:bg-neutral-200 pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5"
              aria-label={`Remove ${t}`}
              title="Remove"
            >
              ×
            </button>
          </span>
        ))}
        <input
          aria-label={placeholder || "Add tag"}
          value={value}
          ref={input => { input?.setCustomValidity(draft.error); }}
          aria-invalid={showError && Boolean(draft.error)}
          aria-describedby={messageId}
          onChange={(e) => {
            setValue(e.target.value);
            setShowError(false);
          }}
          onInvalid={() => setShowError(true)}
          onKeyDown={onKeyDown}
          onBlur={commit}
          onPaste={onPaste}
          placeholder={placeholder}
          className="min-w-[10ch] flex-1 bg-transparent text-sm outline-none focus:outline-none focus-visible:outline-none focus-visible:shadow-none"
        />
      </div>

      {/* Include valid text even on a keyboard submission without blur. The server rejects empty transport. */}
      <input type="hidden" name={name} value={draft.tags ? JSON.stringify(draft.tags) : ""} />
      <p id={messageId} role="status" className="text-xs text-red-700">{showError ? draft.error : null}</p>

      <div className="mt-1 text-xs text-neutral-500">
        Up to {max} tags, {MAX_TAG_LENGTH} characters each. We’ll normalize to lowercase and hyphens.
      </div>
    </div>
  );
}

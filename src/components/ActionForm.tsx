"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { emitToast } from "@/components/Toast";

export function SubmitButton({
  children,
  className = "rounded px-4 py-2 bg-black text-white",
  disabled = false,
  name,
  pendingLabel = "Saving…",
  title,
  value,
  "aria-describedby": ariaDescribedBy,
  "aria-label": ariaLabel,
}: {
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
  name?: string;
  pendingLabel?: React.ReactNode;
  title?: string;
  value?: string;
  "aria-describedby"?: string;
  "aria-label"?: string;
}) {
  const { pending, data } = useFormStatus();
  // Every submit button stays disabled while the form is pending, but only
  // the button that submitted it shows its pending label. React adds the
  // submitter's name/value to the pending FormData; a submission without a
  // recorded submitter (for example requestSubmit()) falls back to all buttons.
  const isDisabled = disabled || pending;
  const showPending =
    pending && (!name || !data?.has(name) || data.getAll(name).includes(value ?? ""));
  return (
    <button
      type="submit"
      name={name}
      value={value}
      disabled={isDisabled}
      title={title}
      aria-describedby={ariaDescribedBy}
      aria-label={ariaLabel}
      aria-busy={showPending || undefined}
      className={className}
    >
      {showPending ? pendingLabel : children}
    </button>
  );
}

export default function ActionForm({
  action,
  children,
  className,
  id,
  preventEnterSubmit = false,
  preserveOnError = false,
  warnOnUnsavedChanges = false,
  errorAsToast = false,
}: {
  action: (prevState: unknown, formData: FormData) => Promise<{ ok: boolean; error?: string }>;
  children: React.ReactNode;
  className?: string;
  id?: string;
  preventEnterSubmit?: boolean;
  preserveOnError?: boolean;
  /** Ask before leaving the page while the form has unsaved edits. */
  warnOnUnsavedChanges?: boolean;
  /** Show errors as a toast, for one-button forms in tight spots (a
   * header icon) where an error box would break the layout. */
  errorAsToast?: boolean;
}) {
  const [state, formAction] = useActionState(action, { ok: false });
  const formRef = useRef<HTMLFormElement>(null);
  // Photo uploads inside this form report when they start and finish; Save
  // waits for them, or it would send the image that was there before.
  const busyUploadsRef = useRef(new Set<string>());
  const [uploadWaitMessage, setUploadWaitMessage] = useState<string | null>(null);
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const onBusy = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; busy?: boolean }>).detail;
      if (!detail?.id) return;
      if (detail.busy) busyUploadsRef.current.add(detail.id);
      else busyUploadsRef.current.delete(detail.id);
      if (busyUploadsRef.current.size === 0) setUploadWaitMessage(null);
    };
    form.addEventListener("grainline:upload-busy", onBusy);
    return () => form.removeEventListener("grainline:upload-busy", onBusy);
  }, []);
  const errorRef = useRef<HTMLDivElement>(null);
  const lastSubmissionRef = useRef<Array<[string, FormDataEntryValue]> | null>(null);
  // Edits made after the last submit. A failed save must not overwrite them
  // with the older submitted values.
  const editedSinceSubmitRef = useRef(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!warnOnUnsavedChanges) return;
    const message = "You have unsaved changes. Leave without saving?";
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    // In-app navigation never fires beforeunload, so ask on link clicks too.
    const onClick = (event: MouseEvent) => {
      if (!dirtyRef.current || event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || formRef.current?.contains(anchor)) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      if (!window.confirm(message)) {
        event.preventDefault();
        event.stopImmediatePropagation();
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
  }, [warnOnUnsavedChanges]);

  useEffect(() => {
    if (state?.ok) {
      if (!editedSinceSubmitRef.current) dirtyRef.current = false;
      const formId = formRef.current?.id || id || null;
      document.dispatchEvent(new CustomEvent("actionform:ok", {
        detail: { formId },
      }));

      // The site toast announces it and stacks with any other toast.
      emitToast("Saved", "success");
    }
  }, [id, state]);

  // Server errors render beside the submit buttons at the end of the form.
  // Bring each new error into view, and give it focus when the disabled
  // submit button dropped focus to the page, without stealing focus from a
  // field the user is still typing in.
  useEffect(() => {
    if (errorAsToast && state?.error) emitToast(state.error, "error");
  }, [errorAsToast, state]);

  useEffect(() => {
    const errorElement = errorRef.current;
    if (!state?.error || !errorElement) return;
    errorElement.scrollIntoView({ block: "nearest" });
    const active = document.activeElement;
    if (!active || active === document.body) {
      errorElement.focus({ preventScroll: true });
    }
  }, [state]);

  useEffect(() => {
    if (!preserveOnError || !state?.error || !lastSubmissionRef.current || !formRef.current) return;
    if (editedSinceSubmitRef.current) return;
    const formId = formRef.current.id || id || null;
    restoreFormValues(formRef.current, lastSubmissionRef.current);
    document.dispatchEvent(new CustomEvent("actionform:error", {
      detail: { formId, values: Object.fromEntries(lastSubmissionRef.current) },
    }));
  }, [id, preserveOnError, state]);

  function handleSubmitCapture(event: React.FormEvent<HTMLFormElement>) {
    if (busyUploadsRef.current.size > 0) {
      event.preventDefault();
      event.stopPropagation();
      setUploadWaitMessage("A photo is still uploading. Save again once it finishes.");
      return;
    }
    editedSinceSubmitRef.current = false;
    if (!preserveOnError) return;
    lastSubmissionRef.current = Array.from(new FormData(event.currentTarget).entries());
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLFormElement>) {
    if (!preventEnterSubmit || event.key !== "Enter") return;
    const target = event.target as HTMLElement | null;
    if (!(target instanceof HTMLInputElement)) return;
    const type = target.type.toLowerCase();
    if (["button", "checkbox", "file", "radio", "reset", "submit"].includes(type)) return;
    event.preventDefault();
  }

  return (
    <>
      <form
        ref={formRef}
        action={formAction}
        className={className}
        id={id}
        onSubmitCapture={handleSubmitCapture}
        onKeyDown={handleKeyDown}
        onInput={() => { dirtyRef.current = true; editedSinceSubmitRef.current = true; }}
        onChange={() => { dirtyRef.current = true; editedSinceSubmitRef.current = true; }}
      >
        {children}
        {uploadWaitMessage && (
          <p role="status" className="text-sm text-amber-800">{uploadWaitMessage}</p>
        )}
        {state?.error && !errorAsToast && (
          <div
            ref={errorRef}
            role="alert"
            tabIndex={-1}
            className="mt-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {state.error}
          </div>
        )}
      </form>
    </>
  );
}

function restoreFormValues(form: HTMLFormElement, entries: Array<[string, FormDataEntryValue]>) {
  const valuesByName = new Map<string, FormDataEntryValue[]>();
  for (const [name, value] of entries) {
    const values = valuesByName.get(name) ?? [];
    values.push(value);
    valuesByName.set(name, values);
  }

  const fields = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "input[name], textarea[name], select[name]",
  );
  // Repeated names, such as the gallery's hidden fields, restore by position.
  const positionByName = new Map<string, number>();
  fields.forEach((field) => {
    const values = valuesByName.get(field.name);
    if (field instanceof HTMLInputElement && (field.type === "checkbox" || field.type === "radio")) {
      field.checked = values?.some((value) => String(value) === (field.value || "on")) ?? false;
      return;
    }
    if (field instanceof HTMLInputElement && field.type === "file") {
      return;
    }
    if (!values) return;
    if (field instanceof HTMLSelectElement && field.multiple) {
      const selected = new Set(values.map(String));
      Array.from(field.options).forEach((option) => {
        option.selected = selected.has(option.value);
      });
      return;
    }
    const position = positionByName.get(field.name) ?? 0;
    positionByName.set(field.name, position + 1);
    field.value = String(values[Math.min(position, values.length - 1)] ?? "");
  });
}

"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { emitToast } from "@/components/Toast";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { FORM_DRAFT_CHANGE_EVENT, namesEditedSinceSubmit } from "@/lib/formDraftChange";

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
  successToast = "Saved",
  connectionErrorMessage,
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
  /** Toast shown on success; null for forms whose result is already on screen
   * (a sent message appears in the thread). */
  successToast?: string | null;
  /** What to say when the request never got an answer (no signal, dropped
   * Wi-Fi). Without it such a failure leaves the page for the error screen;
   * with it the form stays put with everything still typed in. */
  connectionErrorMessage?: { offline: string; unconfirmed: string };
}) {
  const [state, formAction] = useActionState(
    async (previous: { ok: boolean; error?: string }, formData: FormData) => {
      if (!connectionErrorMessage) return action(previous, formData);
      try {
        return await action(previous, formData);
      } catch (error) {
        if (isNextNavigationSignal(error)) throw error;
        return {
          ok: false,
          error: navigator.onLine === false ? connectionErrorMessage.offline : connectionErrorMessage.unconfirmed,
        };
      }
    },
    { ok: false },
  );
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
  // Edits made after the last submit. A completed save must not overwrite them
  // with the older submitted values.
  const editedSinceSubmitRef = useRef(false);
  // The draft as it stood after the latest edit. React resets the
  // form's plain fields, so this (not the older submitted values) is what
  // comes back when the person kept editing while it was saving.
  const latestDraftRef = useRef<Array<[string, FormDataEntryValue]> | null>(null);
  const dirtyRef = useRef(false);

  // Links inside the form leave the page too, so they ask like any other.
  const { armHistoryGuard } = useUnsavedChangesGuard({
    enabled: warnOnUnsavedChanges,
    isDirty: () => dirtyRef.current,
    message: "You have unsaved changes. Leave without saving?",
    onDiscard: () => { dirtyRef.current = false; },
  });

  function markEdited() {
    dirtyRef.current = true;
    editedSinceSubmitRef.current = true;
    armHistoryGuard();
    if (!preserveOnError) return;
    // After the change commits (a button's React update lands after its
    // event), record the draft.
    window.setTimeout(() => {
      if (formRef.current) latestDraftRef.current = Array.from(new FormData(formRef.current).entries());
    }, 0);
  }

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    form.addEventListener(FORM_DRAFT_CHANGE_EVENT, markEdited);
    return () => form.removeEventListener(FORM_DRAFT_CHANGE_EVENT, markEdited);
  });

  useEffect(() => {
    if (state?.ok) {
      if (!editedSinceSubmitRef.current) dirtyRef.current = false;
      // A save resets the form's plain fields to their saved values. Bring
      // back what the person typed while it was saving, but only fields they
      // changed after submitting, and never hidden fields: those can carry
      // fresh values from the server that a stale copy must not replace.
      if (editedSinceSubmitRef.current && latestDraftRef.current && lastSubmissionRef.current && formRef.current) {
        const changedNames = namesEditedSinceSubmit(lastSubmissionRef.current, latestDraftRef.current);
        if (changedNames.size > 0) {
          restoreFormValues(formRef.current, latestDraftRef.current, (field) =>
            changedNames.has(field.name) && !(field instanceof HTMLInputElement && field.type === "hidden"));
        }
      }
      const formId = formRef.current?.id || id || null;
      document.dispatchEvent(new CustomEvent("actionform:ok", {
        detail: { formId },
      }));

      // The site toast announces it and stacks with any other toast.
      if (successToast) emitToast(successToast, "success");
    }
  }, [id, state, successToast]);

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
    // The latest draft when it was edited during the save, else what was sent.
    const values = editedSinceSubmitRef.current && latestDraftRef.current
      ? latestDraftRef.current
      : lastSubmissionRef.current;
    const formId = formRef.current.id || id || null;
    restoreFormValues(formRef.current, values);
    document.dispatchEvent(new CustomEvent("actionform:error", {
      detail: { formId, values: Object.fromEntries(values) },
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
    latestDraftRef.current = lastSubmissionRef.current;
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
        onInput={markEdited}
        onChange={markEdited}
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

// redirect() and notFound() inside a server action arrive as thrown signals
// for the router, not as failures.
function isNextNavigationSignal(error: unknown) {
  const digest = error && typeof error === "object" && "digest" in error ? error.digest : null;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

function restoreFormValues(
  form: HTMLFormElement,
  entries: Array<[string, FormDataEntryValue]>,
  include: (field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => boolean = () => true,
) {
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
    if (!include(field)) return;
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

"use client";

import { createContext, useActionState, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { unstable_rethrow } from "next/navigation";
import { emitToast } from "@/components/Toast";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { FORM_DRAFT_CHANGE_EVENT, namesEditedSinceSubmit } from "@/lib/formDraftChange";

// A controlled field update can clear the descendant form status before
// the action settles. Keep the action's own pending flag through that gap.
const PendingAction = createContext(false);
export function useActionFormPending() {
  return useContext(PendingAction);
}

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
  const actionPending = useActionFormPending();
  const isDisabled = disabled || pending || actionPending;
  const showPending =
    (!name && actionPending) || (pending && (!name || !data?.has(name) || data.getAll(name).includes(value ?? "")));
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
  action: (prevState: unknown, formData: FormData) => Promise<{ ok: boolean; error?: string; successNotice?: string }>;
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
  /** For controlled drafts only. A lost response does not prove the write failed. */
  connectionErrorMessage?: { offline: string; unconfirmed: string };
}) {
  const submit: typeof action = connectionErrorMessage
    ? async (previous, formData) => {
        try {
          return await action(previous, formData);
        } catch (error) {
          unstable_rethrow(error);
          const offline = typeof navigator !== "undefined" && navigator.onLine === false;
          return { ok: false, error: offline ? connectionErrorMessage.offline : connectionErrorMessage.unconfirmed };
        }
      }
    : action;
  const [state, formAction, actionPending] = useActionState(submit, { ok: false });
  const formRef = useRef<HTMLFormElement>(null);
  // Photo uploads inside this form report when they start and finish; Save
  // waits for them, or it would send the image that was there before.
  const busyUploadsRef = useRef(new Set<string>());
  const uploadWaitRef = useRef<HTMLParagraphElement>(null);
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
  // Only a reset needs a snapshot. Otherwise the current controls still hold the draft.
  const latestDraftRef = useRef<Array<[string, FormDataEntryValue]> | null>(null);
  const dirtyRef = useRef(false);
  const resumeEditRef = useRef<(() => HTMLInputElement | HTMLTextAreaElement | null) | null>(null);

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
    latestDraftRef.current = null;
    armHistoryGuard();
  }

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    // React resets plain inputs before the result effects can read the caret.
    const beforeReset = () => {
      resumeEditRef.current = null;
      if (!preserveOnError || !lastSubmissionRef.current || !editedSinceSubmitRef.current) return;
      // Capture the committed controls once. A pending save can settle
      // before the timer for the last keystroke gets a chance to run.
      latestDraftRef.current = Array.from(new FormData(form).entries());
      const field = document.activeElement;
      if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)
        || field.form !== form || !field.name || field.type === "password") return;
      const { value, selectionStart, selectionEnd, selectionDirection } = field;
      if (selectionStart === null || selectionEnd === null) return;
      resumeEditRef.current = () => {
        if (!field.isConnected || field.form !== form || document.activeElement !== field
          || field.value !== value || field.selectionStart === null) return null;
        field.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? "none");
        return field;
      };
    };
    form.addEventListener("reset", beforeReset);
    form.addEventListener(FORM_DRAFT_CHANGE_EVENT, markEdited);
    return () => {
      form.removeEventListener("reset", beforeReset);
      form.removeEventListener(FORM_DRAFT_CHANGE_EVENT, markEdited);
    };
  });

  const handledResultRef = useRef<typeof state | null>(null);
  // The native reset has already run. Restore before the browser can deliver
  // another input event and replace the draft with edits to the reset fields.
  useLayoutEffect(() => {
    if (handledResultRef.current === state) return;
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
    } else if (preserveOnError && state?.error && lastSubmissionRef.current && formRef.current) {
      const snapshot = editedSinceSubmitRef.current ? latestDraftRef.current : lastSubmissionRef.current;
      if (snapshot) restoreFormValues(formRef.current, snapshot);
    }
  }, [state, preserveOnError]);

  // Changing a label or id is not another successful submission.
  useEffect(() => {
    if (handledResultRef.current === state) return;
    handledResultRef.current = state;
    if (state?.ok) {
      const formId = formRef.current?.id || id || null;
      document.dispatchEvent(new CustomEvent("actionform:ok", {
        detail: { formId },
      }));

      // The site toast announces it and stacks with any other toast.
      if (successToast && state.successNotice) emitToast(state.successNotice, "info");
      else if (successToast) emitToast(successToast, "success");
    }
  }, [id, state, successToast]);

  useEffect(() => {
    if (errorAsToast && state?.error) emitToast(state.error, "error");
  }, [errorAsToast, state]);

  useEffect(() => {
    if (!preserveOnError || !state?.error || !lastSubmissionRef.current || !formRef.current) return;
    const snapshot = editedSinceSubmitRef.current ? latestDraftRef.current : lastSubmissionRef.current;
    const formId = formRef.current.id || id || null;
    const values = snapshot ?? Array.from(new FormData(formRef.current).entries());
    document.dispatchEvent(new CustomEvent("actionform:error", {
      detail: { formId, values: Object.fromEntries(values) },
    }));
  }, [id, preserveOnError, state]);

  // Restore selection only after the values are back. Keep the inline alert and
  // surface an offscreen refusal without scrolling away from continued typing.
  useLayoutEffect(() => {
    const resume = resumeEditRef.current;
    resumeEditRef.current = null;
    const editing = resume?.();
    const errorElement = errorRef.current;
    if (!state?.error || !errorElement) return;
    if (editing) {
      // Keep one alert. Let it return to the buttons when the editor loses focus.
      const viewport = window.visualViewport;
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      if (errorElement.getBoundingClientRect().bottom <= bottom) return;
      errorElement.style.position = "sticky";
      errorElement.style.bottom = `${Math.max(0, window.innerHeight - bottom) + 8}px`;
      const unpin = () => {
        errorElement.style.position = "";
        errorElement.style.bottom = "";
        editing.removeEventListener("blur", unpin);
      };
      editing.addEventListener("blur", unpin);
      if (editing.getBoundingClientRect().bottom > errorElement.getBoundingClientRect().top) {
        editing.scrollIntoView({ block: "center" });
      }
      return unpin;
    }
    errorElement.scrollIntoView({ block: "nearest" });
    const active = document.activeElement;
    if (!active || active === document.body) {
      errorElement.focus({ preventScroll: true });
    }
  }, [state]);

  useEffect(() => {
    if (uploadWaitMessage) uploadWaitRef.current?.scrollIntoView({ block: "nearest" });
  }, [uploadWaitMessage]);

  function handleSubmitCapture(event: React.FormEvent<HTMLFormElement>) {
    if (actionPending) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (busyUploadsRef.current.size > 0) {
      event.preventDefault();
      event.stopPropagation();
      uploadWaitRef.current?.scrollIntoView({ block: "nearest" });
      setUploadWaitMessage("A photo is still uploading. Save again once it finishes.");
      return;
    }
    resumeEditRef.current = null;
    editedSinceSubmitRef.current = false;
    if (!preserveOnError) return;
    lastSubmissionRef.current = Array.from(new FormData(event.currentTarget).entries());
    latestDraftRef.current = null;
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
    <PendingAction.Provider value={actionPending}>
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
        {state?.ok && state.successNotice && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            {state.successNotice}
          </p>
        )}
        {children}
        {uploadWaitMessage && (
          <p ref={uploadWaitRef} role="status" className="text-sm text-amber-800">{uploadWaitMessage}</p>
        )}
        {state?.error && !errorAsToast && (
          <div
            ref={errorRef}
            role="alert"
            tabIndex={-1}
            className="mt-3 scroll-mb-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {state.error}
          </div>
        )}
      </form>
    </PendingAction.Provider>
  );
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

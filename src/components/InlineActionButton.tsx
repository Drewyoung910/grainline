"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import type { ReactNode } from "react";

type InlineActionState = {
  ok: boolean;
  error?: string;
  message?: string;
  refreshRequired?: boolean;
};

type Props = {
  action: (prevState: unknown, formData: FormData) => Promise<InlineActionState>;
  children: ReactNode;
  className?: string;
  confirm?: string;
  disabled?: boolean;
  fields?: ReactNode;
  pendingLabel?: string;
  title?: string;
};

function SubmitButton({
  children,
  className,
  confirm,
  disabled,
  pendingLabel = "...",
  title,
}: Omit<Props, "action">) {
  const { pending } = useFormStatus();
  const isDisabled = disabled || pending;

  return (
    <button
      type="submit"
      className={className}
      disabled={isDisabled}
      title={title}
      onClick={(event) => {
        if (isDisabled) return;
        if (confirm && !window.confirm(confirm)) event.preventDefault();
      }}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}

export default function InlineActionButton({
  action,
  children,
  className,
  confirm,
  disabled,
  fields,
  pendingLabel,
  title,
}: Props) {
  const [state, formAction] = useActionState(action, { ok: false });

  return (
    <form action={formAction} className={`inline-flex flex-col items-start gap-1 ${fields ? "w-full" : ""}`}>
      {fields}
      <SubmitButton
        className={className}
        confirm={confirm}
        disabled={disabled || state?.refreshRequired === true}
        pendingLabel={pendingLabel}
        title={title}
      >
        {children}
      </SubmitButton>
      {state?.error && (
        <span role="alert" className="max-w-72 text-[10px] leading-tight text-red-700">
          {state.error}
        </span>
      )}
      {state?.message && (
        <span aria-live="polite" className="max-w-72 text-[10px] leading-tight text-neutral-700">
          {state.message}
        </span>
      )}
    </form>
  );
}

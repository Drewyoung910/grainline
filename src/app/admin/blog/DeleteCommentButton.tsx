"use client";

import { useFormStatus } from "react-dom";

function DeleteButton() {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      disabled={pending}
      className="btn btn-danger btn-sm disabled:cursor-not-allowed disabled:opacity-60"
      onClick={(event) => {
        if (!window.confirm("Delete this blog comment? This cannot be undone.")) {
          event.preventDefault();
        }
      }}
    >
      {pending ? "Deleting…" : "Delete"}
    </button>
  );
}

export default function DeleteCommentButton({
  action,
}: {
  action: (formData: FormData) => Promise<void>;
}) {
  return (
    <form action={action}>
      <DeleteButton />
    </form>
  );
}

"use client";

import { useActionState, useSyncExternalStore } from "react";

// The server-rendered form can submit before the confirmation handler loads.
const subscribe = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

type Props = {
  id: string;
  deleteLabel: string;
  action: (previous: string | null, formData: FormData) => Promise<string | null>;
};

export default function DeleteBroadcastButton({ id, deleteLabel, action }: Props) {
  const ready = useSyncExternalStore(subscribe, clientReady, serverReady);
  const [message, remove, pending] = useActionState(action, null);
  return (
    <form action={remove} className="max-w-64 text-right">
      <input type="hidden" name="id" value={id} />
      <button
        aria-label={pending ? undefined : deleteLabel}
        disabled={!ready || pending}
        type="submit"
        className="btn btn-danger btn-sm"
        onClick={(e) => {
          if (!confirm("Delete this broadcast? This cannot be undone.")) e.preventDefault();
        }}
      >
        {pending ? "Deleting…" : "Delete"}
      </button>
      {message && <p role="status" className="mt-2 text-sm">{message}</p>}
    </form>
  );
}

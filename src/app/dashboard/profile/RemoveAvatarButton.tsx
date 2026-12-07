"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function RemoveAvatarButton({
  action,
}: {
  action: () => Promise<{ ok: boolean; error?: string }>;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        disabled={pending}
        onClick={async () => {
          if (
            !window.confirm(
              "Remove your custom photo? Your Manage Account photo will be used instead."
            )
          )
            return;
          setPending(true);
          setError(null);
          try {
            const result = await action();
            if (!result.ok) {
              setError(result.error ?? "Couldn't remove your photo. Please try again.");
              return;
            }
            router.refresh();
          } catch {
            setError("Couldn't confirm your photo was removed. Reload the page to check.");
          } finally {
            setPending(false);
          }
        }}
        className="text-xs text-neutral-500 hover:text-red-600 hover:underline disabled:opacity-60"
      >
        {pending ? "Removing…" : "Remove custom photo"}
      </button>
      {error && (
        <span role="alert" className="text-xs text-red-700">
          {error}
        </span>
      )}
    </span>
  );
}

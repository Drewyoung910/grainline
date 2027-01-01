"use client";

import { useRef, useState } from "react";
import { useClerk, useReverification } from "@clerk/nextjs";
import { isReverificationCancelledError } from "@clerk/nextjs/errors";
import { useToast } from "@/components/Toast";
import { signInPathForCurrentPage } from "@/lib/signInHere";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";

type AccountExportResult =
  | {
      ok: true;
      blob: Blob;
      filename: string;
    }
  | {
      ok: false;
      error: string;
      signedOut?: boolean;
    };

async function fetchAccountExport(viewerId: string): Promise<AccountExportResult | { clerk_error: unknown }> {
  const response = await fetch("/api/account/export", {
    method: "POST",
    redirect: "error",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      [RENDERED_ACCOUNT_HEADER]: viewerId,
    },
  });

  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as {
      clerk_error?: unknown;
      error?: string;
    };
    if (data?.clerk_error) return { clerk_error: data.clerk_error };
    // A plain 401 (no reverification request) means the session ended.
    if (response.status === 401) return { ok: false, error: "Please sign in again.", signedOut: true };
    return {
      ok: false,
      error: typeof data?.error === "string"
        ? data.error
        : "Could not download account data.",
    };
  }

  const filename = response.headers.get("content-disposition")
    ?.match(/^attachment;\s*filename="(grainline-account-export-[\w-]+-\d{4}-\d{2}-\d{2}\.json)"$/i)?.[1];
  if (
    response.status !== 200
    || response.redirected
    || !filename
    || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")
  ) {
    return {
      ok: false,
      error: "Could not verify the export file. Reload Settings and try again.",
    };
  }
  const blob = await response.blob();
  if (!blob.size) {
    return { ok: false, error: "The export was empty. Please try again." };
  }
  if (response.headers.get("X-Grainline-Export-Bytes") !== String(blob.size)) {
    return { ok: false, error: "Could not verify the complete file. Reload Settings and try again." };
  }
  return { ok: true, blob, filename };
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function AccountExportButton({ viewerId }: { viewerId: string }) {
  const busy = useRef(false);
  const clerk = useClerk();
  const { toast } = useToast();
  const [pending, setPending] = useState(false);
  const downloadAccountExport = useReverification(fetchAccountExport);

  async function handleDownload() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      const result = await downloadAccountExport(viewerId);
      if (!result.ok) {
        if (result.signedOut) {
          window.location.assign(signInPathForCurrentPage());
          return;
        }
        toast(result.error, "error");
        return;
      }
      if (clerk.user?.id !== viewerId) {
        toast("Reload Settings to confirm your current account before downloading.", "error");
        return;
      }
      downloadBlob(result.blob, result.filename);
      toast("Account data download started.", "success");
    } catch (error) {
      if (isReverificationCancelledError(error)) {
        toast("Account verification was cancelled.", "info");
        return;
      }
      toast("Could not download account data.", "error");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleDownload}
      disabled={pending}
      className="mt-4 inline-flex min-h-11 items-center rounded-md border border-neutral-200 px-4 text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {pending ? "Preparing..." : "Download account data"}
    </button>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import ImageRecropButton from "@/components/ImageRecropButton";
import UploadButton from "@/components/R2UploadButton";
import { emitToast } from "@/components/Toast";
import { uploadedFileUrl } from "@/lib/uploadedFileUrl";
import { notifyFormDraftChange } from "@/lib/formDraftChange";

export default function ProfileAvatarUploader({
  initialUrl,
  storageKey,
}: {
  initialUrl?: string | null;
  storageKey?: string;
}) {
  const [url, setUrl] = useState<string | null>(initialUrl ?? null);
  const rootRef = useRef<HTMLDivElement>(null);
  function updateUrl(newUrl: string | null) {
    setUrl(newUrl);
    notifyFormDraftChange(rootRef.current);
  }

  useEffect(() => {
    if (!storageKey || initialUrl) return;
    try {
      const storedUrl = window.sessionStorage.getItem(storageKey);
      if (storedUrl) setUrl(storedUrl);
    } catch {
      // Session storage is best-effort draft recovery only.
    }
  }, [initialUrl, storageKey]);

  useEffect(() => {
    if (!storageKey) return;
    try {
      if (url) window.sessionStorage.setItem(storageKey, url);
      else window.sessionStorage.removeItem(storageKey);
    } catch {
      // Ignore storage failures; the hidden input still submits the current URL.
    }
  }, [storageKey, url]);

  return (
    <div ref={rootRef} className="flex items-center gap-4">
      {url ? (
        <div className="relative h-20 w-20 shrink-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={url}
            alt="Shop avatar"
            className="h-20 w-20 rounded-full border border-neutral-200 object-cover shadow-sm"
          />
        </div>
      ) : (
        <div className="h-20 w-20 shrink-0 rounded-full border border-dashed border-neutral-200 bg-white" />
      )}

      <div>
        <UploadButton
          endpoint="galleryImage"
          cropAspect={1}
          allowMultiple={false}
          appearance={{
            button: "rounded-md bg-[#2C1F1A] px-3 py-2 text-sm text-white hover:bg-[#3A2A24]",
            container: "inline-block",
            allowedContent: "hidden",
          }}
          content={{
            button: ({ ready }) => (ready ? "Upload avatar" : "Preparing…"),
          }}
          onClientUploadComplete={(files) => {
            const newUrl = uploadedFileUrl(files[0]) || null;
            if (newUrl) updateUrl(newUrl);
          }}
          onUploadError={(e) => emitToast(e.message, "error")}
        />
        {url && (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <ImageRecropButton
              imageUrl={url}
              endpoint="galleryImage"
              cropAspect={1}
              filename="shop-avatar.jpg"
              onCropped={updateUrl}
            />
            {/* An unsaved photo can always be taken back off. */}
            {url !== (initialUrl ?? null) && (
              <button
                type="button"
                onClick={() => updateUrl(initialUrl ?? null)}
                className="text-xs font-medium text-neutral-600 underline-offset-4 hover:text-neutral-900 hover:underline"
              >
                Remove
              </button>
            )}
          </div>
        )}
        <p className="mt-1 text-xs text-neutral-500">
          Square image recommended. Shown on your public profile.
        </p>
      </div>

      {/* Hidden input so the form submission includes the URL */}
      <input type="hidden" name="avatarImageUrl" value={url ?? ""} />
    </div>
  );
}

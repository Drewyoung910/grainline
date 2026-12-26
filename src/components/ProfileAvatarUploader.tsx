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
  const [earlierUpload, setEarlierUpload] = useState<string | null>(null);
  const edited = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  function updateUrl(newUrl: string | null) {
    edited.current = true;
    setEarlierUpload(null);
    setUrl(newUrl);
    notifyFormDraftChange(rootRef.current);
  }

  useEffect(() => {
    if (!storageKey) return;
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (!raw) return;
      // Older entries can also be a saved photo removed later in Profile.
      // Never silently put one back into the setup form.
      if (!initialUrl && raw.startsWith("https://")) {
        setEarlierUpload(raw);
        return;
      }
      if (raw.startsWith("{")) {
        const draft = JSON.parse(raw);
        if (
          draft.base === (initialUrl ?? null)
          && typeof draft.url === "string"
          && draft.url.trim()
          && draft.url !== initialUrl
        ) {
          setUrl(draft.url);
          return;
        }
      }
      window.sessionStorage.removeItem(storageKey);
    } catch {
      // Session storage is best-effort draft recovery only.
    }
  }, [initialUrl, storageKey]);

  useEffect(() => {
    if (!storageKey || !edited.current) return;
    try {
      if (url && url !== initialUrl) {
        window.sessionStorage.setItem(storageKey, JSON.stringify({ base: initialUrl ?? null, url }));
      } else {
        window.sessionStorage.removeItem(storageKey);
      }
    } catch {
      // Ignore storage failures; the hidden input still submits the current URL.
    }
  }, [initialUrl, storageKey, url]);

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
            button: "btn btn-sm btn-primary",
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
        {earlierUpload && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => updateUrl(earlierUpload)}>
            Use earlier upload
          </button>
        )}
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

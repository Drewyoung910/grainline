// src/components/ReviewComposer.tsx
"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { codePointLength } from "@/lib/textLength";
import UploadButton from "@/components/R2UploadButton";
import { useToast } from "@/components/Toast";
import { uploadedFileUrl } from "@/lib/uploadedFileUrl";
import { appendReviewPhotoUrl, MAX_REVIEW_PHOTOS, normalizeReviewPhotoUrls } from "@/lib/reviewPhotoState";

type Existing = {
  id: string;
  updatedAt: string;
  ratingX2: number;               // stored as 2..10
  comment: string | null;
  photos: { id: string; url: string }[];
  locked: boolean;                // already enforced server-side too
};

const REVIEW_ID_PATTERN = /^[A-Za-z0-9._:-]{1,191}$/u;

function isNewerReviewVersion(value: unknown, previous: string | undefined) {
  if (typeof value !== "string" || !previous) return false;
  const parsed = new Date(value);
  return parsed.getTime() > Date.parse(previous) && parsed.toISOString() === value;
}

export default function ReviewComposer(props: {
  listingId: string;
  /** Can the viewer create a *new* review (90d + verified purchase)? */
  canReview: boolean;
  /** Does the viewer already have a review for this listing? */
  hasReview: boolean;
  /** If editing, pass the existing review */
  existing?: Existing | null;
  /** Force editor mode (used by “My review → Edit”) */
  isEditing?: boolean;
}) {
  const { listingId, canReview, hasReview, existing, isEditing = false } = props;
  const router = useRouter();
  const { toast } = useToast();

  // Derived mode
  const editing = !!isEditing && !!existing;
  const creating = !editing;
  const locked = Boolean(editing && existing?.locked);

  // Local form state
  const [comment, setComment] = React.useState<string>(existing?.comment ?? "");
  // New reviews start unselected; zero is a local-only sentinel and is never
  // sent to the API. Existing reviews retain their stored half-star value.
  const [ratingX2, setRatingX2] = React.useState<number>(existing?.ratingX2 ?? 0);

  // Photos: treat as one merged list of URLs. For existing photos, we only care about URL.
  const [photoUrls, setPhotoUrls] = React.useState<string[]>(
    existing?.photos?.map((p) => p.url) ?? []
  );
  const [submitting, setSubmitting] = React.useState(false);
  // Uploads in flight. Posting waits for them so no photo is left behind.
  const [uploading, setUploading] = React.useState(false);
  const ratingId = React.useId();
  const commentId = React.useId();
  const photoUrlsRef = React.useRef(photoUrls);
  const remainingPhotoSlots = Math.max(0, MAX_REVIEW_PHOTOS - photoUrls.length);
  const photoFocus = React.useRef<{ trigger: HTMLButtonElement; index: number } | null>(null);
  React.useEffect(() => {
    const pending = photoFocus.current;
    photoFocus.current = null;
    if (!pending || (document.activeElement !== pending.trigger && document.activeElement !== document.body)) return;
    const index = Math.min(pending.index, photoUrls.length - 1);
    document.getElementById(index < 0 ? commentId : `${commentId}-remove-${index}`)?.focus();
  }, [photoUrls, commentId]);
  // A refresh can change props while this draft remains mounted. Keep the
  // version and photos the buyer actually started editing until this
  // component receives a confirmed receipt for its own save.
  const baselineRef = React.useRef({
    version: existing?.updatedAt,
    photos: photoUrls,
  });
  const submitPendingRef = React.useRef(false);
  const uploadPendingRef = React.useRef(false);
  const confirmedPostRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const [error, setError] = React.useState<string | { repliedId: string }>("");
  const [finished, setFinished] = React.useState(false);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function replacePhotos(urls: string[]) {
    photoUrlsRef.current = urls;
    setPhotoUrls(urls);
  }

  if (finished) {
    return <p role="status">{editing ? "Review updated." : "Review posted."}</p>;
  }

  // If user cannot create AND not editing, just show the info box.
  if (creating && (!canReview || hasReview)) {
    return (
      <p className="text-sm text-neutral-600">
        Buyers can review this piece within 90 days of a completed purchase.
      </p>
    );
  }

  // The API counts code points. Native maxLength counts UTF-16 units and
  // can clip a valid review while the buyer is typing or pasting it.
  const commentLength = codePointLength(comment);
  const commentTooLong = commentLength > 2000;

  // Stars renderer (live preview while selecting)
  const stars = ratingX2 / 2;
  const pct = (stars / 5) * 100;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (locked) {
      toast("This review is locked because the maker has replied.", "error");
      return;
    }
    if (
      submitting ||
      uploading ||
      submitPendingRef.current ||
      uploadPendingRef.current ||
      confirmedPostRef.current
    ) return;
    if (commentTooLong) return;
    if (!Number.isInteger(ratingX2) || ratingX2 < 2 || ratingX2 > 10) {
      setError("Choose a rating before posting.");
      return;
    }
    submitPendingRef.current = true;
    setError("");
    setSubmitting(true);

    const selectedPhotos = photoUrlsRef.current;
    const baselinePhotos = baselineRef.current.photos;
    const photosChanged = selectedPhotos.length !== baselinePhotos.length ||
      selectedPhotos.some((url, index) => baselinePhotos[index] !== url);

    const payload = editing ? {
      expectedUpdatedAt: baselineRef.current.version,
      ratingX2,
      comment: comment.trim(),
      ...(photosChanged ? { photos: normalizeReviewPhotoUrls(selectedPhotos) } : {}),
    } : {
      listingId,
      ratingX2,
      comment: comment.trim(),
      photoUrls: normalizeReviewPhotoUrls(selectedPhotos),
    };

    try {
      const res = await fetch(
        editing ? `/api/reviews/${existing!.id}` : "/api/reviews",
        {
          method: editing ? "PATCH" : "POST",
          redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );

      const rawResult: unknown = await res.json().catch(() => null);
      const result = rawResult && typeof rawResult === "object"
        ? rawResult as { ok?: unknown; id?: unknown; updatedAt?: unknown; error?: unknown; code?: unknown }
        : null;
      if (!mountedRef.current) return;

      const resultKeys = result ? Object.keys(result) : [];
      const directJson =
        !res.redirected &&
        /^application\/json(?:;|$)/i.test(res.headers.get("content-type") ?? "");

      const confirmedJson = res.status === 200 && directJson;
      const confirmedEdit = editing &&
        confirmedJson &&
        result?.ok === true &&
        resultKeys.length === 2 &&
        resultKeys.every((key) => key === "ok" || key === "updatedAt") &&
        isNewerReviewVersion(result.updatedAt, baselineRef.current.version);
      const confirmedCreate = creating &&
        confirmedJson &&
        result?.ok === true &&
        resultKeys.length === 2 &&
        resultKeys.every((key) => key === "ok" || key === "id") &&
        typeof result.id === "string" &&
        REVIEW_ID_PATTERN.test(result.id);
      if (!res.ok || (!confirmedEdit && !confirmedCreate)) {
        if (editing && existing && REVIEW_ID_PATTERN.test(existing.id) &&
          directJson && res.status === 403 && result?.code === "REVIEW_REPLY_LOCKED") {
          setError({ repliedId: existing.id });
          return;
        }
        setError(
          res.status >= 400 && res.status < 500 && typeof result?.error === "string"
            ? result.error
            : "We couldn’t confirm your review was saved. Check your reviews before trying again."
        );
        return;
      }

      // Return to the review on its original surface only after a confirmed save.
      if (editing) {
        baselineRef.current = {
          version: result!.updatedAt as string,
          photos: selectedPhotos,
        };
        toast("Review updated.", "success");
        const url = new URL(window.location.href);
        const history = url.pathname === "/account/reviews";
        const editId = url.searchParams.get("redit");
        const returnToReview = history
          ? editId === existing!.id && url.searchParams.getAll("redit").length === 1
          : editId === "1";
        if (returnToReview) {
          // The route may still be replacing this editor after the save
          // settles. Do not offer a fresh draft that navigation will remove.
          confirmedPostRef.current = true;
          setFinished(true);
          url.searchParams.delete("redit");
          url.hash = history ? "review-" + existing!.id : "reviews";
          router.replace(url.pathname + url.search + url.hash);
        }
        router.refresh();
        return;
      }

      // A confirmed create becomes read-only immediately so an old rendered
      // handler cannot post the same review again before the refresh lands.
      confirmedPostRef.current = true;
      setFinished(true);
      toast("Review posted. Thanks for taking the time.", "success");
      router.refresh();
    } catch {
      if (mountedRef.current) {
        setError("Save interrupted. Check your reviews before trying again.");
      }
    } finally {
      submitPendingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="card-section p-4 space-y-3">
      {locked && (
        <div className="rounded-lg border border-stone-200/60 bg-[#EFEAE0] px-3 py-2 text-sm text-neutral-700">
          This review is locked because the maker has replied. Existing review content is read-only.
        </div>
      )}
      <div className="flex items-center justify-between">
        <h3 className="font-medium">{editing ? "Edit your review" : "Write a review"}</h3>
        {/* Star preview + numeric select */}
        <div className="flex items-center gap-3">
          {ratingX2 > 0 && <div className="relative leading-none" title={`${stars.toFixed(1)} out of 5`} role="img" aria-label={`${stars.toFixed(1)} out of 5 stars`}>
            <div className="text-neutral-300" aria-hidden="true">★★★★★</div>
            <div className="absolute inset-0 overflow-hidden" style={{ width: `${pct}%` }} aria-hidden="true">
              <div className="text-amber-500">★★★★★</div>
            </div>
          </div>}
          <label htmlFor={ratingId} className="sr-only">Rating</label>
          <select
            id={ratingId}
            className="rounded-md border border-neutral-200 bg-white px-2 py-1 text-sm"
            required
            value={ratingX2 || ""}
            onChange={(e) => {
              if (ratingX2 === 0) setError("");
              setRatingX2(Number(e.target.value));
            }}
            disabled={locked || submitting}
          >
            <option value="" disabled>Choose rating</option>
            {[2,3,4,5,6,7,8,9,10].map((x) => (
              <option key={x} value={x}>
                {(x / 2).toFixed(1)} ★
              </option>
            ))}
          </select>
        </div>
      </div>

      <label htmlFor={commentId} className="sr-only">Review comment</label>
      <textarea
        id={commentId}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        rows={4}
        aria-invalid={commentTooLong || undefined}
        aria-describedby={`${commentId}-count`}
        placeholder="Share details about the item, quality, fit, etc."
        className="w-full rounded-xl border border-neutral-200 bg-white px-3.5 py-2.5 text-sm"
        readOnly={locked}
        disabled={submitting}
      />
      <p id={`${commentId}-count`} aria-live="polite" className="-mt-1 text-right text-xs tabular-nums text-neutral-500">
        {commentLength.toLocaleString("en-US")} / 2,000
        {commentTooLong && " · Shorten your comment before saving."}
      </p>

      {/* Thumbs */}
      {photoUrls.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {photoUrls.map((url, i) => (
            <div key={url + i} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt="" className="h-16 w-16 rounded-lg object-cover ring-1 ring-stone-200" />
              {!locked && !submitting && (
                <button
                  type="button"
                  id={`${commentId}-remove-${i}`}
                  title="Remove"
                  aria-label={`Remove photo ${i + 1} of ${photoUrls.length}`}
                  onClick={event => {
                    photoFocus.current = event.detail === 0 ? { trigger: event.currentTarget, index: i } : null;
                    replacePhotos(photoUrlsRef.current.filter((u) => u !== url));
                  }}
                  className="absolute -top-3 -right-3 inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#2C1F1A] text-white text-lg shadow-sm hover:bg-[#3A2A24] transition-colors"
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Visible Add photos button */}
      <UploadButton
        endpoint="reviewPhoto"
        maxFiles={remainingPhotoSlots}
        onUploadBegin={() => {
          uploadPendingRef.current = true;
          setUploading(true);
        }}
        onClientUploadComplete={(res) => {
          uploadPendingRef.current = false;
          if (!mountedRef.current) return;
          setUploading(false);
          if (locked) return;
          // Keep every photo from a multi-file pick, not only the first.
          for (const file of res ?? []) {
            const url = uploadedFileUrl(file);
            const result = appendReviewPhotoUrl(photoUrlsRef.current, url);
            replacePhotos(result.urls);
            if (result.status === "limit") {
              toast(`Reviews can include up to ${MAX_REVIEW_PHOTOS} photos.`, "error");
              break;
            } else if (result.status === "duplicate") {
              toast("That photo is already attached.", "error");
            } else if (result.status === "empty") {
              toast("Upload finished, but no image URL was returned.", "error");
            }
          }
        }}
        onUploadError={(e: Error) => {
          uploadPendingRef.current = false;
          if (!mountedRef.current) return;
          setUploading(false);
          toast(e?.message || "Upload failed", "error");
        }}
        appearance={{
          button:
            "inline-flex items-center gap-2 rounded-full bg-[#EFEAE0] hover:bg-[#E3DCCB] text-neutral-800 px-3 py-1.5 text-xs font-medium transition-colors",
          allowedContent: "text-xs text-neutral-500",
        }}
        content={{
          button: <span>+ Add photos</span>,
          allowedContent: <>Images up to 8MB, max 6</>,
        }}
        disabled={locked || submitting || remainingPhotoSlots === 0}
      />

      <div className="text-xs text-neutral-600">
        Photos are optional (up to 6). Star rating allows half-stars. Reviews lock if the maker replies.
      </div>
      <div className="text-xs text-neutral-600">
        Your review and photos will be public, with your first name and last initial. The maker can see your full account name.
      </div>

      {typeof error === "string" && error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <div className="pt-1">
        <button
          type="submit"
          className="btn btn-primary disabled:pointer-events-auto"
          disabled={submitting || uploading || locked || commentTooLong}
          title={locked ? "This review is locked" : undefined}
        >
          {submitting ? (editing ? "Saving..." : "Posting...") : uploading ? "Waiting for photos…" : editing ? "Save changes" : "Post review"}
        </button>
      </div>
      {/* Keep the reply link next in tab order after Save. */}
      {typeof error !== "string" && editing && existing?.id === error.repliedId && (
        <p role="alert" className="text-sm text-red-800">
          The maker replied, so your changes weren’t saved. Your draft is still here.{" "}
          <Link
            href={`/account/reviews?review=${encodeURIComponent(error.repliedId)}`}
            prefetch={false}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            View saved review<span className="sr-only"> (opens in a new tab)</span>
          </Link>
        </p>
      )}
    </form>
  );
}

"use client";

import * as React from "react";
import { RENDERED_ACCOUNT_HEADER } from "@/lib/renderedAccountPrecondition";

type Broadcast = {
  id: string;
  message: string;
  imageUrl: string | null;
  sentAt: string;
  recipientCount: number;
};

async function readHistoryPage(response: Response): Promise<{ broadcasts: Broadcast[]; total: number }> {
  if (!response.ok) throw new Error("Broadcast history request failed");
  const data = await response.json();
  if (!Array.isArray(data?.broadcasts) || !Number.isSafeInteger(data.total) || data.total < 0 ||
      !data.broadcasts.every((row: Broadcast) => typeof row?.id === "string" && row.id.trim() &&
        typeof row.message === "string" && typeof row.sentAt === "string" && Number.isFinite(Date.parse(row.sentAt)) &&
        Number.isSafeInteger(row.recipientCount) && row.recipientCount >= 0)) {
    throw new Error("Invalid broadcast history");
  }
  return data;
}

const HISTORY_CHANGED = "Past updates may have changed. Reload your history to check.";
const UNCONFIRMED_UPDATE = "We couldn't confirm that update. Check your shop page before sending again.";

function broadcastErrorMessage(data: { error?: unknown; nextAvailableAt?: unknown } | null) {
  if (typeof data?.error !== "string" || !data.error.trim()) return UNCONFIRMED_UPDATE;
  const base = data.error;
  if (typeof data.nextAvailableAt !== "string") return base;
  const next = new Date(data.nextAvailableAt);
  if (Number.isNaN(next.getTime())) return base;
  return `${base} Next available: ${next.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
}

function broadcastSentMessage(data: { recipientCount?: unknown } | null) {
  const count = data?.recipientCount;
  // Only followers with shop-update alerts on are counted, and sending happens
  // after this response, so this is not the follower total or a delivery count.
  if (typeof count !== "number" || !Number.isInteger(count) || count <= 0) return "Update posted.";
  return `Update posted. Up to ${count} follower${count === 1 ? "" : "s"} will get a notification.`;
}

export default function BroadcastComposer({
  viewerId,
  followerCount,
  disabledReason = null,
}: {
  followerCount: number;
  viewerId: string;
  // When set, the shop cannot broadcast right now (the API would return 403),
  // so show this notice instead of letting the maker write a message first.
  disabledReason?: string | null;
}) {
  const messageId = React.useId();
  const [message, setMessage] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const sendingRef = React.useRef(false);
  const [historyRevision, setHistoryRevision] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [sentNotice, setSentNotice] = React.useState<string | null>(null);
  const [sellersOnly, setSellersOnly] = React.useState(false);
  const [broadcasts, setBroadcasts] = React.useState<Broadcast[] | null>(null);
  const [loadingHistory, setLoadingHistory] = React.useState(false);
  const [historyError, setHistoryError] = React.useState<string | null>(null);
  const [historyTotal, setHistoryTotal] = React.useState(0);
  const [historyPage, setHistoryPage] = React.useState(1);
  const [loadingOlder, setLoadingOlder] = React.useState(false);
  const [olderFailed, setOlderFailed] = React.useState(false);
  // Pages are offsets into newest-first history. A send adds a row at the
  // top and reloads page 1; an older page requested before that would then
  // skip a row, so each reload cancels it.
  const historyGenerationRef = React.useRef(0);
  const olderAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    historyGenerationRef.current += 1;
    olderAbortRef.current?.abort();
    setLoadingOlder(false);
    setOlderFailed(false);
    setLoadingHistory(true);
    setHistoryPage(1);
    fetch("/api/seller/broadcast", {
      signal: controller.signal, headers: { [RENDERED_ACCOUNT_HEADER]: viewerId },
    })
      .then(readHistoryPage)
      .then(({ broadcasts, total }) => {
        if (controller.signal.aborted) return;
        if (broadcasts.length > total || (broadcasts.length === 0 && total > 0)) {
          setHistoryError(HISTORY_CHANGED);
          return;
        }
        setHistoryError(null);
        setBroadcasts(broadcasts);
        setHistoryTotal(total);
      })
      .catch((error) => {
        if (!controller.signal.aborted && !(error instanceof DOMException && error.name === "AbortError")) {
          setHistoryError("Past updates could not be loaded.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingHistory(false);
      });
    return () => controller.abort();
  }, [historyRevision, viewerId]);

  function reloadHistory() {
    setHistoryRevision((value) => value + 1);
  }

  // History loads ten at a time; "Show older" appends the next page.
  async function loadOlder() {
    if (loadingOlder) return;
    const generation = historyGenerationRef.current;
    const controller = new AbortController();
    olderAbortRef.current = controller;
    setLoadingOlder(true);
    try {
      const next = historyPage + 1;
      const res = await fetch(`/api/seller/broadcast?page=${next}`, {
        signal: controller.signal, headers: { [RENDERED_ACCOUNT_HEADER]: viewerId },
      });
      const data = await readHistoryPage(res);
      if (generation !== historyGenerationRef.current) return;
      // Adding or removing an update can shift the offsets of already loaded rows.
      if (data.total !== historyTotal || data.broadcasts.length === 0) {
        setHistoryError(HISTORY_CHANGED);
        return;
      }
      setOlderFailed(false);
      setBroadcasts((current) => {
        const seen = new Set((current ?? []).map((b) => b.id));
        return [...(current ?? []), ...data.broadcasts.filter((b) => !seen.has(b.id))];
      });
      setHistoryPage(next);
    } catch {
      if (generation === historyGenerationRef.current) setOlderFailed(true);
    } finally {
      if (generation === historyGenerationRef.current) setLoadingOlder(false);
    }
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!message.trim() || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    setSentNotice(null);
    try {
      const res = await fetch("/api/seller/broadcast", {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", [RENDERED_ACCOUNT_HEADER]: viewerId },
        body: JSON.stringify({ message, sellersOnly }),
      });
      const data = await res.json().catch(() => null) as {
        broadcastId?: unknown; recipientCount?: unknown; error?: unknown; nextAvailableAt?: unknown;
      } | null;
      if (!res.ok) {
        setError(res.status >= 500 ? UNCONFIRMED_UPDATE : broadcastErrorMessage(data));
        return;
      }
      if (typeof data?.broadcastId !== "string" || !data.broadcastId.trim() || data.error != null) {
        setError(UNCONFIRMED_UPDATE);
        return;
      }
      setMessage("");
      setSentNotice(broadcastSentMessage(data));
      reloadHistory();
    } catch {
      setError(UNCONFIRMED_UPDATE);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  return (
    <div className="space-y-4">
      {disabledReason ? (
        <p className="rounded-md bg-[#EFEAE0] px-4 py-3 text-sm text-neutral-700">{disabledReason}</p>
      ) : (
        <form onSubmit={handleSend} className="space-y-3">
          <fieldset disabled={sending} className="min-w-0 space-y-3">
          <div>
            <label htmlFor={messageId} className="block text-sm font-medium mb-1">
              Message to your followers
              <span className="ml-2 text-neutral-500 font-normal">({followerCount} follower{followerCount !== 1 ? "s" : ""})</span>
            </label>
            <textarea
              id={messageId}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={500}
              rows={4}
              placeholder="Share a shop update, new project, or announcement…"
              className="w-full border border-neutral-200 bg-white rounded-md px-3 py-2 text-sm resize-none"
            />
            <div className="mt-0.5 flex justify-between gap-3 text-xs text-neutral-500">
              <span>You can send one update per week.</span>
              <span>{message.length}/500</span>
            </div>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-neutral-600">Send to:</span>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="audience"
                checked={!sellersOnly}
                onChange={() => setSellersOnly(false)}
                className="accent-[#2C1F1A]"
              />
              All followers
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="audience"
                checked={sellersOnly}
                onChange={() => setSellersOnly(true)}
                className="accent-[#2C1F1A]"
              />
              Followers who are makers
            </label>
          </div>
          <p className="-mt-1 text-xs text-neutral-500">
            This only chooses who gets a notification. Every update also appears
            publicly on your shop page.
          </p>
          </fieldset>
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={sending || !message.trim()}
              className="btn btn-primary btn-sm"
            >
              {sending ? "Sending…" : "Send Update"}
            </button>
            {/* Always mounted so screen readers announce the sent confirmation. */}
            <p role="status" className="text-sm text-green-700">{sentNotice}</p>
          </div>
        </form>
      )}

      {/* History */}
      {loadingHistory ? (
        <p className="text-sm text-neutral-500">Loading history…</p>
      ) : historyError ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-red-600">{historyError}</p>
          <button type="button" onClick={reloadHistory} className="btn btn-secondary btn-sm">
            Retry history
          </button>
        </div>
      ) : broadcasts && broadcasts.length > 0 ? (
        <div className="space-y-3">
          <h3 className="text-sm font-medium text-neutral-700">Past updates</h3>
          <ul className="space-y-2">
            {broadcasts.map((b) => (
              <li key={b.id} className="rounded-md border border-neutral-200 p-3 bg-white text-sm">
                <p className="text-neutral-800">{b.message}</p>
                <p className="text-xs text-neutral-500 mt-1">
                  {new Date(b.sentAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  {" · "}
                  {b.recipientCount} recipient{b.recipientCount !== 1 ? "s" : ""}
                </p>
              </li>
            ))}
          </ul>
          {olderFailed && <p role="alert" className="text-sm text-red-600">Older updates could not be loaded. Try again.</p>}
          {broadcasts.length < historyTotal && (
            <button
              type="button"
              onClick={() => void loadOlder()}
              disabled={loadingOlder}
              aria-busy={loadingOlder || undefined}
              className="btn btn-secondary btn-sm"
            >
              {loadingOlder ? "Loading…" : "Show older updates"}
            </button>
          )}
        </div>
      ) : broadcasts && broadcasts.length === 0 ? (
        <p className="text-sm text-neutral-500">No past updates to show.</p>
      ) : null}
    </div>
  );
}

import { parseMessageCursor } from "./messageCursor.ts";
import { normalizeSearchQueryParameter } from "./queryParams.ts";

export function messageInboxReturnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/messages";

  const base = new URL("https://grainline.invalid");
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return "/messages";
  }
  if (url.origin !== base.origin || url.pathname !== "/messages") return "/messages";

  const params = new URLSearchParams();
  const workspace = url.searchParams.get("workspace");
  if (workspace === "account" || workspace === "workshop") params.set("workspace", workspace);
  const rawTab = url.searchParams.get("tab");
  if (rawTab === "unread" || rawTab === "sent" || rawTab === "archived") {
    params.set("tab", rawTab);
  }
  const query = normalizeSearchQueryParameter(url.searchParams.get("q"), 200);
  if (query) params.set("q", query);

  const cursor = parseMessageCursor(
    url.searchParams.get("before"),
    url.searchParams.get("beforeId"),
    { requireId: true },
  );
  if (cursor?.id) {
    params.set("before", String(cursor.createdAt.getTime()));
    params.set("beforeId", cursor.id);
  }

  const suffix = params.toString();
  return suffix ? `/messages?${suffix}` : "/messages";
}

// The cursor belongs to the unfiltered page. A user may have no visible
// matches on that page and still need a way to reach the next one.
export function messageInboxNextCursor(last: { updatedAt: Date; id: string } | undefined) {
  return last ? { before: String(last.updatedAt.getTime()), beforeId: last.id } : null;
}

export function messageInboxPagePath(value: string, cursor: null): string;
export function messageInboxPagePath(value: string, cursor: unknown): string | null;
export function messageInboxPagePath(value: string, cursor: unknown): string | null {
  const url = new URL(messageInboxReturnPath(value), "https://grainline.invalid");
  url.searchParams.delete("before");
  url.searchParams.delete("beforeId");
  if (cursor !== null) {
    if (!cursor || typeof cursor !== "object" || !("before" in cursor) || !("beforeId" in cursor)
      || typeof cursor.before !== "string" || typeof cursor.beforeId !== "string") return null;
    const parsed = parseMessageCursor(cursor.before, cursor.beforeId, { requireId: true });
    if (!parsed?.id) return null;
    url.searchParams.set("before", String(parsed.createdAt.getTime()));
    url.searchParams.set("beforeId", parsed.id);
  }
  return url.pathname + url.search;
}

export function messageThreadInboxPath(returnTo: unknown, workspace: unknown) {
  if (typeof returnTo === "string") return messageInboxReturnPath(returnTo);
  return workspace === "account" || workspace === "workshop"
    ? `/messages?workspace=${workspace}`
    : "/messages";
}

// Thread controls follow the inbox state that opened the thread. Direct links
// may carry only a workspace; nested return state wins when both are present.
export function threadInboxPath(params: Pick<URLSearchParams, "get">) {
  return messageThreadInboxPath(
    params.get("returnTo"),
    params.get("workspace"),
  );
}

// The inbox and its header shortcut should agree on the surrounding workspace.
// A thread can carry the inbox inside returnTo. Keep only the workspace here.
export function messageWorkspaceForPath(pathname: string, params: Pick<URLSearchParams, "get">) {
  if (pathname !== "/messages" && !pathname.startsWith("/messages/")) return null;
  const workspace = pathname === "/messages"
    ? params.get("workspace")
    : new URL(threadInboxPath(params), "https://grainline.invalid").searchParams.get("workspace");
  return workspace === "account" || workspace === "workshop" ? workspace : null;
}

export function messageInboxActionPath(value: unknown, archived: boolean): string {
  const url = new URL(messageInboxReturnPath(value), "https://grainline.invalid");
  url.searchParams.delete("before");
  url.searchParams.delete("beforeId");
  if (archived) url.searchParams.set("tab", "archived");
  else url.searchParams.delete("tab");
  return `${url.pathname}${url.search}`;
}

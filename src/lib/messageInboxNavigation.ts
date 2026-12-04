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

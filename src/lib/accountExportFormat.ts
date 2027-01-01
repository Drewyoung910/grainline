import { PRIVATE_JSON_CACHE_CONTROL, PRIVATE_JSON_VARY } from "./privateResponse.ts";

export function accountExportFilename(userId: string, now = new Date()) {
  const date = now.toISOString().slice(0, 10);
  return `grainline-account-export-${userId}-${date}.json`;
}

export function accountExportHeaders(userId: string, now = new Date()) {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="${accountExportFilename(userId, now)}"`,
    "Cache-Control": PRIVATE_JSON_CACHE_CONTROL,
    Vary: PRIVATE_JSON_VARY,
  };
}

export function accountExportJsonResponse(data: unknown, userId: string, now = new Date()) {
  const file = new Blob([JSON.stringify(data, null, 2) ?? ""]);
  return new Response(file.stream(), {
    headers: {
      ...accountExportHeaders(userId, now),
      // Fetch exposes decoded bytes. HTTP Content-Length can describe a compressed transfer.
      "X-Grainline-Export-Bytes": String(file.size),
    },
  });
}

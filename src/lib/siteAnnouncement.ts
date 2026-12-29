type AnnouncementConfig = {
  mode: "preview" | "published";
  id: string;
  message: string;
  startsAt: string;
  expiresAt: string;
};

// Give each announcement a new lowercase slug. Use UTC (YYYY-MM-DDTHH:mm:ssZ).
// Run locally in preview mode to review even before the start time. Change to
// published only for reviewed, public copy. Scheduled text can reach the client.
const announcement: AnnouncementConfig | null = null;

function utc(value: string) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value.replace("Z", ".000Z") ? ms : NaN;
}

export function getSiteAnnouncement(config = announcement) {
  if (!config) return null;
  const { mode, id, message, startsAt, expiresAt } = config;
  if (mode !== "published" && !(mode === "preview" && process.env.NODE_ENV === "development")) return null;
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) return null;
  if (typeof message !== "string" || !message.trim() || [...message].length > 160 ||
      /[<>\p{Cc}\p{Bidi_Control}]/u.test(message)) return null;
  const start = utc(startsAt);
  const end = utc(expiresAt);
  if (!(start < end)) return null;
  return { mode, id, message: message.trim(), start, end };
}

export type SiteNotice = NonNullable<ReturnType<typeof getSiteAnnouncement>>;

const YOUTUBE_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const VIMEO_ID_RE = /^\d+$/;
// Unlisted Vimeo videos only play with this key from their share link.
const VIMEO_KEY_RE = /^[0-9a-f]{6,40}$/i;
const YOUTUBE_ALLOWED_QUERY = new Set(["t", "start", "end"]);
type BlogVideoEmbed = { type: "youtube" | "vimeo"; id: string; key?: string; startSeconds?: number; endSeconds?: number };

export function normalizeBlogVideoUrlString(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Video URL must be a valid URL.");
  }

  const normalized = normalizeYouTubeUrl(parsed) ?? normalizeVimeoUrl(parsed);
  if (!normalized) {
    throw new Error("Video URL must be a valid YouTube or Vimeo video URL.");
  }

  return normalized;
}

export function extractBlogVideoEmbed(url: string): BlogVideoEmbed | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return extractYouTubeEmbed(parsed) ?? extractVimeoEmbed(parsed);
}

export function blogVideoEmbedSource(video: BlogVideoEmbed): string {
  if (video.type === "vimeo") {
    return `https://player.vimeo.com/video/${video.id}${video.key ? `?h=${video.key}` : ""}`;
  }
  const source = new URL(`https://www.youtube-nocookie.com/embed/${video.id}`);
  if (video.startSeconds !== undefined && video.startSeconds > 0) source.searchParams.set("start", String(video.startSeconds));
  if (video.endSeconds !== undefined) source.searchParams.set("end", String(video.endSeconds));
  return source.toString();
}

function videoSeconds(raw: string | undefined, allowUnits = false): number | undefined {
  if (!raw) return undefined;
  const value = raw.trim();
  let seconds: number;
  if (/^\d+$/.test(value)) seconds = Number(value);
  else if (allowUnits) {
    const units = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(value);
    if (!units || !units.slice(1).some(Boolean)) return undefined;
    seconds = Number(units[1] ?? 0) * 3600 + Number(units[2] ?? 0) * 60 + Number(units[3] ?? 0);
  } else return undefined;
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : undefined;
}

function normalizeYouTubeUrl(parsed: URL): string | null {
  const embed = extractYouTubeEmbed(parsed);
  if (!embed) return null;

  const host = normalizedHost(parsed);
  const out =
    host === "youtu.be"
      ? new URL(`https://youtu.be/${embed.id}`)
      : parsed.pathname.startsWith("/shorts/")
        ? new URL(`https://www.youtube.com/shorts/${embed.id}`)
        : parsed.pathname.startsWith("/embed/")
          ? new URL(`https://www.youtube-nocookie.com/embed/${embed.id}`)
          : new URL("https://www.youtube.com/watch");

  if (out.pathname === "/watch") {
    out.searchParams.set("v", embed.id);
  }
  copyAllowedQueryParams(parsed.searchParams, out.searchParams, YOUTUBE_ALLOWED_QUERY);
  return out.toString();
}

function normalizeVimeoUrl(parsed: URL): string | null {
  const embed = extractVimeoEmbed(parsed);
  if (!embed) return null;
  return `https://vimeo.com/${embed.id}${embed.key ? `/${embed.key}` : ""}`;
}

function extractYouTubeEmbed(parsed: URL): (BlogVideoEmbed & { type: "youtube" }) | null {
  const host = normalizedHost(parsed);
  if (parsed.protocol !== "https:") return null;

  let id: string | null = null;
  if (host === "youtube.com" || host === "m.youtube.com") {
    if (parsed.pathname === "/watch") {
      id = parsed.searchParams.get("v");
    } else if (/^\/(?:embed|shorts|live)\//.test(parsed.pathname)) {
      id = firstPathSegmentAfterPrefix(parsed.pathname, parsed.pathname.slice(0, parsed.pathname.indexOf("/", 1) + 1));
    }
  } else if (host === "youtube-nocookie.com") {
    if (parsed.pathname.startsWith("/embed/")) {
      id = firstPathSegmentAfterPrefix(parsed.pathname, "/embed/");
    }
  } else if (host === "youtu.be") {
    id = firstPathSegmentAfterPrefix(parsed.pathname, "/");
  }

  if (!id || !YOUTUBE_ID_RE.test(id)) return null;
  // Storage normalization keeps the final occurrence of an allowlisted key.
  const last = (key: string) => parsed.searchParams.getAll(key).at(-1);
  const startSeconds = videoSeconds(last("start")) ?? videoSeconds(last("t"), true);
  const endSeconds = videoSeconds(last("end"));
  return {
    type: "youtube", id,
    ...(startSeconds !== undefined ? { startSeconds } : {}),
    ...(endSeconds !== undefined && endSeconds > (startSeconds ?? 0) ? { endSeconds } : {}),
  };
}

function extractVimeoEmbed(parsed: URL): { type: "vimeo"; id: string; key?: string } | null {
  const host = normalizedHost(parsed);
  if (parsed.protocol !== "https:") return null;

  let id: string | null = null;
  let key = parsed.searchParams.get("h");
  if (host === "vimeo.com") {
    const [videoId, pathKey, ...rest] = parsed.pathname.slice(1).replace(/\/+$/, "").split("/");
    if (rest.length > 0 || (pathKey !== undefined && !VIMEO_KEY_RE.test(pathKey))) return null;
    id = videoId;
    key = pathKey ?? key;
  } else if (host === "player.vimeo.com" && parsed.pathname.startsWith("/video/")) {
    id = firstPathSegmentAfterPrefix(parsed.pathname, "/video/");
  }

  if (!id || !VIMEO_ID_RE.test(id)) return null;
  return { type: "vimeo", id, ...(key && VIMEO_KEY_RE.test(key) ? { key } : {}) };
}

function normalizedHost(parsed: URL) {
  return parsed.hostname.toLowerCase().replace(/^www\./, "");
}

function firstPathSegmentAfterPrefix(pathname: string, prefix: string) {
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length).replace(/\/+$/, "");
  if (!rest || rest.includes("/")) return null;
  return rest;
}

function copyAllowedQueryParams(
  input: URLSearchParams,
  output: URLSearchParams,
  allowed: Set<string>,
) {
  for (const [key, value] of input) {
    if (!allowed.has(key)) continue;
    output.set(key, value);
  }
}

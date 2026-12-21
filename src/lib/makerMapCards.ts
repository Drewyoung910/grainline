export type MakerMapCardData = {
  id: string;
  name: string;
  path: string;
  avatarUrl: string | null;
  photoUrl: string | null;
  guildLevel: "NONE" | "GUILD_MEMBER" | "GUILD_MASTER" | null;
  isFoundingMaker: boolean;
  foundingMakerNumber: number | null;
  city: string | null;
  state: string | null;
  tagline: string | null;
  rating: { avg: number; count: number } | null;
};

type InFlight = {
  controller: AbortController;
  readers: Set<(card: MakerMapCardData | null) => void>;
};

export type MakerMapCardCache = Map<string, MakerMapCardData | InFlight>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableHttpsUrl(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && /^https:\/\//i.test(value));
}

export function decodeMakerMapCard(value: unknown): MakerMapCardData | null {
  if (!isRecord(value)
      || typeof value.id !== "string" || value.id.length === 0
      || typeof value.name !== "string" || value.name.length === 0
      || typeof value.path !== "string" || !value.path.startsWith("/seller/")
      || !isNullableHttpsUrl(value.avatarUrl)
      || !isNullableHttpsUrl(value.photoUrl)
      || !(value.guildLevel === null || value.guildLevel === "NONE"
        || value.guildLevel === "GUILD_MEMBER" || value.guildLevel === "GUILD_MASTER")
      || typeof value.isFoundingMaker !== "boolean"
      || !(value.foundingMakerNumber === null
        || (Number.isInteger(value.foundingMakerNumber) && (value.foundingMakerNumber as number) >= 0))
      || !isNullableString(value.city)
      || !isNullableString(value.state)
      || !isNullableString(value.tagline)) {
    return null;
  }

  let rating: MakerMapCardData["rating"] = null;
  if (value.rating !== null) {
    if (!isRecord(value.rating)
        || typeof value.rating.avg !== "number" || !Number.isFinite(value.rating.avg)
        || value.rating.avg < 0 || value.rating.avg > 5
        || !Number.isInteger(value.rating.count) || (value.rating.count as number) < 0) {
      return null;
    }
    rating = { avg: value.rating.avg, count: value.rating.count as number };
  }

  return {
    id: value.id,
    name: value.name,
    path: value.path,
    avatarUrl: value.avatarUrl,
    photoUrl: value.photoUrl,
    guildLevel: value.guildLevel,
    isFoundingMaker: value.isFoundingMaker,
    foundingMakerNumber: value.foundingMakerNumber as number | null,
    city: value.city,
    state: value.state,
    tagline: value.tagline,
    rating,
  };
}

export function cachedMakerCard(cache: MakerMapCardCache, sellerId: string) {
  const entry = cache.get(sellerId);
  return entry && "id" in entry ? entry : null;
}

// One cache belongs to one map. Pin and list-card readers share an in-flight
// request; a request is aborted only after its final reader leaves.
export function readMakerCard(
  cache: MakerMapCardCache,
  sellerId: string,
  receive: (card: MakerMapCardData | null) => void,
) {
  const entry = cache.get(sellerId);
  if (entry && "id" in entry) {
    receive(entry);
    return;
  }

  const request: InFlight = entry ?? {
    controller: new AbortController(),
    readers: new Set(),
  };
  request.readers.add(receive);

  if (!entry) {
    cache.set(sellerId, request);
    fetch(`/api/seller/${encodeURIComponent(sellerId)}/map-card`, {
      signal: request.controller.signal,
    })
      .then(async response => response.ok ? decodeMakerMapCard(await response.json()) : null)
      .catch(() => null)
      .then(result => {
        if (cache.get(sellerId) !== request) return;
        const card = result?.id === sellerId ? result : null;
        if (card) cache.set(sellerId, card);
        else cache.delete(sellerId);
        for (const reader of request.readers) reader(card);
        request.readers.clear();
      });
  }

  return () => {
    request.readers.delete(receive);
    if (request.readers.size === 0 && cache.get(sellerId) === request) {
      cache.delete(sellerId);
      request.controller.abort();
    }
  };
}

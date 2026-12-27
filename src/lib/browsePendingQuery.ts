import { normalizeTag } from "./tags.ts";

// One owner per mounted Browse page, never a module-global user/query cache.
// An earlier requested URL can settle while a later choice is still pending;
// only that final target, a different navigation or browser history retires it.
export function createBrowsePendingQuery(initial: string) {
  let committed = initial;
  let pending = initial;
  const requested = new Set<string>();
  return {
    // A named area chosen in Browse can also shorten q. History resets
    // requested, so a visit to the same URL later is a new search.
    isAreaSelection(query: string) {
      return requested.has(query) && new URLSearchParams(query).has("area")
        && !new URLSearchParams(committed).has("area");
    },
    isRequested(query: string) {
      return requested.has(query);
    },
    synchronize(query: string) {
      if (query === committed) return pending;
      if (pending === committed) requested.clear();
      committed = query;
      if (!requested.has(query)) {
        pending = query;
        requested.clear();
      } else {
        requested.delete(query);
        if (query === pending) requested.clear();
      }
      return pending;
    },
    request(query: string) {
      if (pending === committed) requested.clear();
      pending = query;
      requested.add(query);
      return pending;
    },
    reset(query: string) {
      committed = pending = query;
      requested.clear();
      return pending;
    },
  };
}

export function browseQueryHref(query: string) {
  return query ? `/browse?${query}` : "/browse";
}

// Compare like the server does, but keep every other URL value intact.
export function withoutBrowseTag(tags: string[], tag: string) {
  const key = normalizeTag(tag);
  return tags.filter(value => normalizeTag(value) !== key);
}

export function editBrowseQuery(query: string, {
  changes = {}, removeKeys = [], removeTag,
}: {
  changes?: Record<string, string | null>;
  removeKeys?: string[];
  removeTag?: string;
}) {
  const params = new URLSearchParams(query);
  // Grid and List show the same pieces. Only keep the page for a layout-only edit.
  const layoutOnly = Object.hasOwn(changes, "view") && Object.keys(changes).length === 1
    && removeKeys.length === 0 && removeTag === undefined;
  if (!layoutOnly) params.delete("page");
  for (const key of removeKeys) params.delete(key);
  if (removeTag !== undefined) {
    const remaining = withoutBrowseTag(params.getAll("tag"), removeTag);
    params.delete("tag");
    for (const tag of remaining) params.append("tag", tag);
  }
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === "") params.delete(key);
    else params.set(key, value);
  }
  return params.toString();
}

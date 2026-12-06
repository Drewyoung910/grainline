type MaplibreSupportApi = {
  supported?: (options?: { failIfMajorPerformanceCaveat?: boolean }) => boolean;
};

export function maplibreSupported(maplibre: unknown): boolean {
  const api = maplibre as MaplibreSupportApi;
  try {
    if (typeof api.supported === "function") {
      return api.supported({ failIfMajorPerformanceCaveat: false });
    }
    // MapLibre 6 no longer exports supported() and requires WebGL 2. Probe
    // before constructing a Map: failed GPU initialization need not throw.
    if (typeof document === "undefined") return false;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false });
    if (!context) return false;
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

type MapErrorSource = {
  on(type: "error" | "load", listener: (event?: unknown) => void): unknown;
  off(type: "error" | "load", listener: (event?: unknown) => void): unknown;
};

// The remote style loads after the constructor returns, so a failed style
// request fires an "error" event instead of throwing, and the map stays blank.
// Treat an error before the first "load" as fatal when it isn't about a single
// tile or source (those recover on their own once the style is in).
export function watchInitialMapStyleFailure(map: MapErrorSource, onFail: () => void): () => void {
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    map.off("error", handleError);
    map.off("load", handleLoad);
  };
  function handleLoad() {
    finish();
  }
  function handleError(event?: unknown) {
    const detail = (event ?? {}) as { sourceId?: unknown; tile?: unknown };
    if (detail.sourceId || detail.tile) return;
    finish();
    onFail();
  }
  map.on("error", handleError);
  map.on("load", handleLoad);
  return finish;
}

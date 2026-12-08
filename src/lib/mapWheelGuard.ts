import type { Map as MapLibreMap } from "maplibre-gl";

// Desktop maps zoom under the pointer without an activation click. Coarse
// pointers keep the map's existing cooperative-gesture/page-scroll behavior.
export function guardEmbeddedMapWheel(map: MapLibreMap): () => void {
  if (window.matchMedia("(pointer: fine)").matches) map.scrollZoom.enable();
  return () => {};
}

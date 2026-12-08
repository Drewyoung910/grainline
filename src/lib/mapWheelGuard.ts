import type { Map as MapLibreMap } from "maplibre-gl";

// An embedded map must not steal ordinary page scrolling. Until the visitor
// clicks into the map, a plain wheel or two-finger scroll passes through to
// the page; a trackpad pinch (sent as Ctrl + wheel) still zooms right away.
// After a click the map owns scrolling until the pointer leaves it.
export function guardEmbeddedMapWheel(map: MapLibreMap): () => void {
  const container = map.getContainer();
  let active = false;
  const onWheel = (event: WheelEvent) => {
    if (active || event.ctrlKey) return;
    // Let the browser scroll the page; keep MapLibre from zooming.
    event.stopImmediatePropagation();
  };
  const activate = () => { active = true; };
  const deactivate = () => { active = false; };
  container.addEventListener("wheel", onWheel, { capture: true });
  container.addEventListener("pointerdown", activate);
  container.addEventListener("pointerleave", deactivate);
  return () => {
    container.removeEventListener("wheel", onWheel, { capture: true });
    container.removeEventListener("pointerdown", activate);
    container.removeEventListener("pointerleave", deactivate);
  };
}

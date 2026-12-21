type Center = { lat: number; lng: number };
type Bounds = { contains(point: [number, number]): boolean };

// MapLibre may display a neighboring world copy. Test the longitude nearest
// the active center, while returning the original points and coordinates.
export function nearestMakerPoints<T extends Center & { id: string }>(
  points: readonly T[],
  center: Center,
  bounds?: Bounds,
): T[] {
  const radians = Math.PI / 180;
  const cosCenter = Math.cos(center.lat * radians);
  const ranked: Array<{ point: T; distance: number }> = [];

  for (const point of points) {
    const nearestLongitude = point.lng
      + 360 * Math.round((center.lng - point.lng) / 360);
    if (bounds && !bounds.contains([nearestLongitude, point.lat])) continue;

    const distance = Math.sin((point.lat - center.lat) * radians / 2) ** 2
      + cosCenter * Math.cos(point.lat * radians)
      * Math.sin((nearestLongitude - center.lng) * radians / 2) ** 2;
    ranked.push({ point, distance });
  }

  return ranked
    .sort((a, b) => a.distance - b.distance || a.point.id.localeCompare(b.point.id))
    .map(({ point }) => point);
}

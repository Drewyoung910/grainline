export type SortableSlot = { left: number; top: number; width: number; height: number };

/** The place whose middle is closest to the photo in hand. */
export function nearestSlot(slots: readonly SortableSlot[], x: number, y: number): number {
  let nearest = 0;
  let best = Number.POSITIVE_INFINITY;
  slots.forEach((slot, index) => {
    const distance = Math.hypot(x - slot.left - slot.width / 2, y - slot.top - slot.height / 2);
    if (distance < best) {
      best = distance;
      nearest = index;
    }
  });
  return nearest;
}

/** Where the photo at `index` sits while the one at `from` is held over `over`. */
export function shiftedIndex(index: number, from: number, over: number): number {
  if (index === from) return over;
  if (from < over && index > from && index <= over) return index - 1;
  if (from > over && index >= over && index < from) return index + 1;
  return index;
}

/** The list with one item moved to a new place. */
export function movedItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { nearestSlot, shiftedIndex, type SortableSlot } from "@/lib/sortableGrid";

const MOVE_TO_START_PX = 5;
// A finger scrolls the page unless it rests on a photo first.
const TOUCH_HOLD_MS = 180;
const TOUCH_SLOP_PX = 8;
const GLIDE_MS = 240;
const EASE = "cubic-bezier(0.2, 0.7, 0.2, 1)";
const SCROLL_EDGE_PX = 96;
const OVERHANG_PX = 20;
const NOT_A_HANDLE = "button, a, input, textarea, select, label, [data-no-drag]";

type Session = {
  pointerId: number;
  held: HTMLElement;
  touch: boolean;
  from: number;
  over: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  // Where in the list the pointer picked the photo up.
  grabX: number;
  grabY: number;
  active: boolean;
  holdTimer: number | null;
  frame: number | null;
  items: HTMLElement[];
  slots: SortableSlot[];
  ghost: HTMLElement | null;
};

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Photos that can be picked up and put down: the one in hand follows the
 * pointer, the others glide aside to open its new place, and it settles there
 * on release. Works with a mouse, a pen, or a finger held still for a moment.
 * The order itself only changes on release, through `onMove(from, to)`.
 *
 * Items are the list's `[data-sortable-item]` children, in order. Their keys
 * must not depend on their position, or React would rebuild them mid-move.
 */
export function useSortableGrid(onMove: (from: number, to: number) => void, noun = "Photo") {
  const [list, setList] = useState<HTMLElement | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const onMoveRef = useRef(onMove);
  useEffect(() => { onMoveRef.current = onMove; });

  const items = useCallback(
    () => (list ? Array.from(list.querySelectorAll<HTMLElement>(":scope > [data-sortable-item]")) : []),
    [list],
  );

  /** The arrow and "Make cover" buttons: same order change, same glide. */
  const move = useCallback((from: number, to: number) => {
    const elements = items();
    if (from === to || !elements[from] || !elements[to]) return;
    const before = new Map(elements.map((element) => [element, { x: element.offsetLeft, y: element.offsetTop }]));
    const item = elements[from];
    const focused = document.activeElement;
    const hadFocus = focused instanceof HTMLElement && item.contains(focused);
    flushSync(() => onMoveRef.current(from, to));
    // At the ends the pressed arrow becomes disabled, and Cover disappears.
    // Keep focus on this photo unless another control already received it.
    const active = document.activeElement;
    if (hadFocus && item.isConnected && (!active || active === document.body || active === focused)) {
      if (!focused.isConnected || focused.matches(":disabled")) {
        item.querySelector<HTMLButtonElement>("button[data-sortable-move]:enabled")?.focus();
      } else if (active !== focused) {
        focused.focus({ preventScroll: true });
      }
    }
    setAnnouncement(`${noun} moved to position ${to + 1} of ${elements.length}`);
    if (reducedMotion()) return;
    for (const [element, was] of before) {
      const dx = was.x - element.offsetLeft;
      const dy = was.y - element.offsetTop;
      if (!element.isConnected || (!dx && !dy)) continue;
      element.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }], { duration: GLIDE_MS, easing: EASE });
    }
  }, [items, noun]);

  useEffect(() => {
    if (!list) return;
    let session: Session | null = null;

    const place = () => {
      if (!session?.active) return;
      const { from, slots } = session;
      const bounds = list.getBoundingClientRect();
      const home = slots[from];
      const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));
      const left = clamp(home.left + session.x - bounds.left - session.grabX, -OVERHANG_PX, list.clientWidth - home.width + OVERHANG_PX);
      const top = clamp(home.top + session.y - bounds.top - session.grabY, -OVERHANG_PX, list.clientHeight - home.height + OVERHANG_PX);
      session.items[from].style.translate = `${left - home.left}px ${top - home.top}px`;
      const over = nearestSlot(slots, left + home.width / 2, top + home.height / 2);
      if (over === session.over) return;
      session.over = over;
      session.items.forEach((element, index) => {
        if (index === from) return;
        const slot = slots[shiftedIndex(index, from, over)];
        element.style.translate = `${slot.left - slots[index].left}px ${slot.top - slots[index].top}px`;
      });
      showGhost();
    };

    const showGhost = () => {
      if (!session?.ghost) return;
      const slot = session.slots[session.over];
      Object.assign(session.ghost.style, { width: `${slot.width}px`, height: `${slot.height}px`, translate: `${slot.left}px ${slot.top}px` });
    };

    // Holding a photo near the top or bottom of the screen scrolls the page.
    const autoScroll = () => {
      if (!session?.active) return;
      const up = SCROLL_EDGE_PX - session.y;
      const down = session.y - (window.innerHeight - SCROLL_EDGE_PX);
      const speed = up > 0 ? -up : down > 0 ? down : 0;
      if (speed) {
        window.scrollBy(0, speed / 7);
        place();
      }
      session.frame = window.requestAnimationFrame(autoScroll);
    };

    const pickUp = () => {
      if (!session || session.active) return;
      const elements = items();
      const held = elements[session.from];
      if (held !== session.held) return finish();
      if (!held || elements.length < 2) return finish();
      session.active = true;
      session.items = elements;
      session.slots = elements.map((element) => ({
        left: element.offsetLeft, top: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight,
      }));
      const bounds = list.getBoundingClientRect();
      session.grabX = session.startX - bounds.left;
      session.grabY = session.startY - bounds.top;
      session.ghost = document.createElement(list.tagName === "UL" ? "li" : "div");
      session.ghost.setAttribute("aria-hidden", "true");
      session.ghost.className = "sortable-ghost";
      list.append(session.ghost);
      list.dataset.sorting = "true";
      held.dataset.held = "true";
      document.documentElement.dataset.sorting = "true";
      window.getSelection()?.removeAllRanges();
      showGhost();
      place();
      session.frame = window.requestAnimationFrame(autoScroll);
    };

    function finish() {
      if (!session) return;
      if (session.holdTimer !== null) window.clearTimeout(session.holdTimer);
      if (session.frame !== null) window.cancelAnimationFrame(session.frame);
      session.ghost?.remove();
      // Drop the offsets in one step: every photo is already where it belongs.
      for (const element of session.items) {
        element.style.transition = "none";
        element.style.translate = "";
        delete element.dataset.held;
      }
      delete list!.dataset.sorting;
      delete document.documentElement.dataset.sorting;
      void list!.offsetWidth;
      for (const element of session.items) element.style.transition = "";
      session = null;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onCancel);
    }

    const putDown = (keep: boolean) => {
      if (!session) return;
      const { from, over, items: elements } = session;
      const current = items();
      if (!keep || !session.active || from === over || elements.length !== current.length
        || elements.some((element, index) => element !== current[index])) return finish();

      // Save must see the new order on pointerup. Only the visual glide can
      // wait, otherwise a quick Save or Remove can target the previous order.
      const positions = reducedMotion() ? [] : elements.map((element) => element.getBoundingClientRect());
      finish();
      flushSync(() => onMoveRef.current(from, over));
      setAnnouncement(`${noun} moved to position ${over + 1} of ${elements.length}`);
      positions.forEach((before, index) => {
        const element = elements[index];
        if (!element.isConnected) return;
        const after = element.getBoundingClientRect();
        const dx = before.left - after.left;
        const dy = before.top - after.top;
        if (dx || dy) element.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }], { duration: GLIDE_MS, easing: EASE });
      });
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!session || event.pointerId !== session.pointerId) return;
      session.x = event.clientX;
      session.y = event.clientY;
      if (session.active) return place();
      const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
      if (session.touch) {
        if (distance > TOUCH_SLOP_PX) finish();
      } else if (distance > MOVE_TO_START_PX) {
        pickUp();
      }
    };
    const onPointerUp = (event: PointerEvent) => {
      if (session && event.pointerId === session.pointerId) putDown(true);
    };
    const onCancel = (event: Event) => {
      if (event instanceof PointerEvent && session && event.pointerId !== session.pointerId) return;
      putDown(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !session?.active) return;
      event.preventDefault();
      event.stopPropagation();
      putDown(false);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (session || event.button !== 0 || !event.isPrimary) return;
      const target = event.target as Element;
      if (target.closest(NOT_A_HANDLE)) return;
      const held = target.closest<HTMLElement>("[data-sortable-item]");
      const from = held && held.parentElement === list ? items().indexOf(held) : -1;
      if (!held || from < 0) return;
      const touch = event.pointerType === "touch";
      session = {
        pointerId: event.pointerId, held, touch, from, over: from,
        startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY,
        grabX: 0, grabY: 0, active: false, holdTimer: null, frame: null,
        items: [], slots: [], ghost: null,
      };
      if (touch) session.holdTimer = window.setTimeout(pickUp, TOUCH_HOLD_MS);
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKeyDown, true);
      window.addEventListener("blur", onCancel);
    };
    // Safari only honours this when the listener was there before the touch began.
    const onTouchMove = (event: TouchEvent) => { if (session?.active && event.cancelable) event.preventDefault(); };
    // The browser's own image drag and long-press menu would end the move.
    const onNative = (event: Event) => { if (event.type === "dragstart" || session?.touch) event.preventDefault(); };

    list.addEventListener("pointerdown", onPointerDown);
    list.addEventListener("touchmove", onTouchMove, { passive: false });
    list.addEventListener("dragstart", onNative);
    list.addEventListener("contextmenu", onNative);
    return () => {
      finish();
      list.removeEventListener("pointerdown", onPointerDown);
      list.removeEventListener("touchmove", onTouchMove);
      list.removeEventListener("dragstart", onNative);
      list.removeEventListener("contextmenu", onNative);
    };
  }, [items, list, noun]);

  return { listRef: setList, move, announcement };
}

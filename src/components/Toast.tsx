"use client";

import { createContext, useContext, useState, useCallback, useEffect, useMemo, useRef } from "react";
import { X } from "@/components/icons";

type ToastType = "success" | "error" | "info";

// An optional single action shown inside the toast ("View cart", "Undo").
export type ToastAction = { label: string; onClick: () => void };
export type ToastOptions = { action?: ToastAction };

type Toast = {
  id: number;
  message: string;
  type: ToastType;
  action?: ToastAction;
  // Set while the toast slides back down before it is removed.
  leaving?: boolean;
};

const ToastContext = createContext<{
  // Returns the toast's id, for `dismiss`.
  toast: (message: string, type?: ToastType, options?: ToastOptions) => number;
  dismiss: (id: number) => void;
}>({ toast: () => -1, dismiss: () => {} });

export function useToast() {
  return useContext(ToastContext);
}

const TOAST_EVENT = "grainline:toast";
const AUTO_DISMISS_MS = 6000;
// A toast with a button ("Undo") stays longer, so a keyboard or screen-reader
// user has time to reach it.
const ACTION_AUTO_DISMISS_MS = 12000;
// Ordinary feedback yields at this limit. Errors, actions and the focused
// notice stay available in the viewport-bounded stack until their own dismissal.
const TOAST_SOFT_LIMIT = 3;

type ToastTimer = {
  timeout: ReturnType<typeof setTimeout> | null;
  remainingMs: number;
  startedAt: number;
  pausedBy: Set<"focus" | "hover">;
};

export function emitToast(message: string, type: ToastType = "info", options?: ToastOptions) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ message: string; type: ToastType; action?: ToastAction }>(TOAST_EVENT, {
      detail: { message, type, action: options?.action },
    }),
  );
}

// Without motion (reduced-motion users, or no matchMedia) a dismissed toast
// is removed at once; otherwise it plays its exit and is removed when that
// animation ends, so no timer outlives the toast.
function exitAnimates() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);
  const timers = useRef<Map<number, ToastTimer>>(new Map());
  // Ids of toasts on screen and not yet leaving, oldest first.
  const activeIds = useRef<number[]>([]);
  // Where focus was before it entered each toast, to return it there when a
  // toast button removes the toast (otherwise focus drops to the page body).
  const returnFocus = useRef<Map<number, HTMLElement>>(new Map());
  const retainedIds = useRef<Set<number>>(new Set());
  // The latest plain error for each message.
  const shown = useRef<Map<string, number>>(new Map());

  const releaseFocus = useCallback((id: number, toastElement: Element | null) => {
    const target = returnFocus.current.get(id);
    returnFocus.current.delete(id);
    if (!toastElement?.contains(document.activeElement)) return;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, []);

  const removeToast = useCallback((id: number) => {
    returnFocus.current.delete(id);
    retainedIds.current.delete(id);
    setToasts((prev) => prev.filter((toastItem) => toastItem.id !== id));
  }, []);

  const dismissToast = useCallback((id: number) => {
    if (typeof document !== "undefined") {
      releaseFocus(id, document.querySelector(`[data-toast-id="${id}"]`));
    }
    activeIds.current = activeIds.current.filter((activeId) => activeId !== id);
    retainedIds.current.delete(id);
    const timer = timers.current.get(id);
    if (timer?.timeout !== null && timer?.timeout !== undefined) {
      clearTimeout(timer.timeout);
    }
    timers.current.delete(id);
    if (!exitAnimates()) {
      removeToast(id);
      return;
    }
    setToasts((prev) => prev.map((toastItem) => (toastItem.id === id ? { ...toastItem, leaving: true } : toastItem)));
  }, [removeToast, releaseFocus]);

  const scheduleDismiss = useCallback((id: number, delayMs: number) => {
    const existing = timers.current.get(id);
    if (existing?.timeout !== null && existing?.timeout !== undefined) {
      clearTimeout(existing.timeout);
    }
    const timeout = setTimeout(() => dismissToast(id), delayMs);
    timers.current.set(id, {
      timeout,
      remainingMs: delayMs,
      startedAt: Date.now(),
      pausedBy: existing?.pausedBy ?? new Set(),
    });
  }, [dismissToast]);

  const pauseDismiss = useCallback((id: number, reason: "focus" | "hover") => {
    const timer = timers.current.get(id);
    if (!timer) return;
    timer.pausedBy.add(reason);
    if (timer.timeout === null) return;
    clearTimeout(timer.timeout);
    timer.timeout = null;
    timer.remainingMs = Math.max(0, timer.remainingMs - (Date.now() - timer.startedAt));
  }, []);

  const resumeDismiss = useCallback((id: number, reason: "focus" | "hover") => {
    const timer = timers.current.get(id);
    if (!timer) return;
    timer.pausedBy.delete(reason);
    if (timer.pausedBy.size > 0 || timer.timeout !== null) return;
    scheduleDismiss(id, timer.remainingMs);
  }, [scheduleDismiss]);

  const trimToasts = useCallback(() => {
    while (activeIds.current.length > TOAST_SOFT_LIMIT) {
      const oldestOrdinary = activeIds.current.find((id) => !retainedIds.current.has(id));
      if (oldestOrdinary === undefined) break;
      dismissToast(oldestOrdinary);
    }
  }, [dismissToast]);

  const toast = useCallback((message: string, type: ToastType = "info", options?: ToastOptions) => {
    const id = nextId.current++;
    // Repeating an error replaces it, so retries don't pile up. The new one is
    // still announced. Leave one the visitor is focused on.
    if (type === "error" && !options?.action) {
      const repeated = shown.current.get(message);
      if (repeated !== undefined && activeIds.current.includes(repeated)
        && !(typeof document !== "undefined" && document.querySelector(`[data-toast-id="${repeated}"]`)?.contains(document.activeElement))) {
        activeIds.current = activeIds.current.filter((activeId) => activeId !== repeated);
        removeToast(repeated);
      }
      shown.current.set(message, id);
    }
    setToasts((prev) => [...prev, { id, message, type, action: options?.action }]);
    activeIds.current.push(id);
    if (type === "error" || options?.action) retainedIds.current.add(id);
    if (type !== "error") scheduleDismiss(id, options?.action ? ACTION_AUTO_DISMISS_MS : AUTO_DISMISS_MS);
    trimToasts();
    return id;
  }, [scheduleDismiss, trimToasts, removeToast]);

  useEffect(() => {
    const activeTimers = timers.current;
    return () => {
      for (const timer of activeTimers.values()) {
        if (timer.timeout !== null) clearTimeout(timer.timeout);
      }
      activeTimers.clear();
    };
  }, []);

  useEffect(() => {
    const onToast = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string; type?: ToastType; action?: ToastAction }>).detail;
      if (!detail?.message) return;
      toast(detail.message, detail.type ?? "info", detail.action ? { action: detail.action } : undefined);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => window.removeEventListener(TOAST_EVENT, onToast);
  }, [toast]);

  // Dismissing a toast that is already gone does nothing.
  const dismiss = useCallback((id: number) => {
    if (activeIds.current.includes(id)) dismissToast(id);
  }, [dismissToast]);

  const value = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* Espresso pills, newest nearest the edge. Phones show them just below
          the header, clear of bottom-pinned composers and sheet buttons;
          larger screens spring them up at the bottom centre. Errors stay
          until dismissed and carry a red marker. Each pill is its own
          status/alert region, so the container is not a live region too. */}
      <div className="pointer-events-none fixed inset-x-0 top-[calc(var(--site-header-h)+0.5rem+env(safe-area-inset-top))] z-[10000] flex justify-center px-4 sm:top-auto sm:bottom-[calc(1.5rem+env(safe-area-inset-bottom))]">
        <div className="pointer-events-auto flex max-h-[calc(100dvh-var(--site-header-h)-3rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] min-w-0 max-w-full flex-col-reverse items-center gap-2 overflow-y-auto overscroll-contain sm:flex-col">
        {toasts.map((t) =>
          t.leaving ? (
            <div
              key={t.id}
              aria-hidden="true"
              onAnimationEnd={(event) => {
                if (event.target === event.currentTarget) removeToast(t.id);
              }}
              className="toast-pill toast-pill-leaving pointer-events-none flex max-w-full shrink-0 items-center gap-1 rounded-3xl bg-[#2C1F1A] py-[3px] pl-[18px] pr-[3px] text-[15px] text-[#FBF8F3]"
            >
              <span
                className={`min-w-0 flex-1 py-[9px] ${
                  t.type === "error"
                    ? "before:mr-2 before:inline-block before:h-2 before:w-2 before:rounded-full before:bg-[#F08A73] before:align-middle before:content-['']"
                    : ""
                }`}
              >
                {t.message}
              </span>
              {t.action && (
                <span className="inline-flex h-11 shrink-0 items-center px-0.5">
                  <span className="inline-flex h-[30px] items-center rounded-full bg-white/[0.14] px-3 text-sm font-medium">
                    {t.action.label}
                  </span>
                </span>
              )}
              <span className="grid h-11 w-11 shrink-0 place-items-center">
                <span className="grid h-[30px] w-[30px] place-items-center rounded-full bg-white/10 text-[#FBF8F3]/85">
                  <X size={14} />
                </span>
              </span>
            </div>
          ) : (
            <div
              key={t.id}
              role={t.type === "error" ? "alert" : "status"}
              // Mouse only: a tap fires an emulated mouseenter with no
              // mouseleave, which left the toast paused until the next tap.
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") pauseDismiss(t.id, "hover");
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") resumeDismiss(t.id, "hover");
              }}
              data-toast-id={t.id}
              onFocus={(event) => {
                retainedIds.current.add(t.id);
                const from = event.relatedTarget as HTMLElement | null;
                if (from && !event.currentTarget.contains(from)) returnFocus.current.set(t.id, from);
                pauseDismiss(t.id, "focus");
              }}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) {
                  if (t.type !== "error" && !t.action) retainedIds.current.delete(t.id);
                  resumeDismiss(t.id, "focus");
                  trimToasts();
                }
              }}
              className="toast-pill pointer-events-auto flex max-w-full shrink-0 items-center gap-1 rounded-3xl bg-[#2C1F1A] py-[3px] pl-[18px] pr-[3px] text-[15px] text-[#FBF8F3]"
            >
              <span
                className={`min-w-0 flex-1 py-[9px] ${
                  t.type === "error"
                    ? "before:mr-2 before:inline-block before:h-2 before:w-2 before:rounded-full before:bg-[#F08A73] before:align-middle before:content-['']"
                    : ""
                }`}
              >
                {t.message}
              </span>
              {t.action && (
                <button
                  type="button"
                  onClick={(event) => {
                    releaseFocus(t.id, event.currentTarget.closest("[data-toast-id]"));
                    t.action?.onClick();
                    dismissToast(t.id);
                  }}
                  className="group/toast-action inline-flex h-11 shrink-0 items-center px-0.5 focus-visible:outline-none"
                >
                  <span className="inline-flex h-[30px] items-center rounded-full bg-white/[0.14] px-3 text-sm font-medium transition-colors group-hover/toast-action:bg-white/25 group-focus-visible/toast-action:outline-2 group-focus-visible/toast-action:outline-offset-2 group-focus-visible/toast-action:outline-[#FBF8F3]">
                    {t.action.label}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={(event) => {
                  releaseFocus(t.id, event.currentTarget.closest("[data-toast-id]"));
                  dismissToast(t.id);
                }}
                className="group/toast-close grid h-11 w-11 shrink-0 place-items-center focus-visible:outline-none"
                aria-label="Dismiss message"
              >
                <span className="grid h-[30px] w-[30px] place-items-center rounded-full bg-white/10 text-[#FBF8F3]/85 transition-colors group-hover/toast-close:bg-white/20 group-hover/toast-close:text-[#FBF8F3] group-focus-visible/toast-close:outline-2 group-focus-visible/toast-close:outline-offset-2 group-focus-visible/toast-close:outline-[#FBF8F3]">
                  <X size={14} />
                </span>
              </button>
            </div>
          ),
        )}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

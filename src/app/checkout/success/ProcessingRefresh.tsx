"use client";

import { useEffect, useEffectEvent, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

// Seconds after arrival to look again. The payment webhook creates the order
// and removes the bought cart lines in one step, usually within seconds.
const RECHECK_AFTER_SECONDS = [2, 4, 8, 15, 30, 60] as const;

// Only a recorded order changes the cart. Polling a payment must not
// trigger a full cart read in every open tab.
export default function ProcessingRefresh({ manualOnly = false }: { manualOnly?: boolean }) {
  const router = useRouter();
  // A failed lookup ends automatic checks for this receipt. A manual
  // retry that returns "still processing" must not start another minute.
  const [finished, setFinished] = useState(false);
  const stopped = manualOnly || finished;
  const [pending, startTransition] = useTransition();
  // A second activation can arrive before the pending state renders.
  const inFlight = useRef(false);
  useEffect(() => {
    if (!pending) inFlight.current = false;
  });
  const refresh = () => {
    if (pending || inFlight.current) return;
    inFlight.current = true;
    startTransition(() => router.refresh());
  };
  const check = useEffectEvent(() => {
    if (!pending && !stopped) refresh();
  });

  useEffect(() => {
    if (stopped) return;
    const started = performance.now();
    const arrivedAt = Date.now();
    let next = 0;
    let timer: number | undefined;

    // Use elapsed time so a background tab or a busy browser never replays
    // missed deadlines. A slow refresh already in flight covers that tick.
    function schedule(event?: Event) {
      window.clearTimeout(timer);
      if (document.hidden || next === RECHECK_AFTER_SECONDS.length) return;
      // Some browsers pause the monotonic clock during device sleep.
      const elapsed = Math.max(performance.now() - started, Date.now() - arrivedAt);
      if (elapsed >= RECHECK_AFTER_SECONDS[next] * 1000) {
        do {
          next++;
        } while (next < RECHECK_AFTER_SECONDS.length && elapsed >= RECHECK_AFTER_SECONDS[next] * 1000);
        // A tab reopened after the last deadline waits for an explicit retry.
        if (!event || next < RECHECK_AFTER_SECONDS.length) check();
      }
      if (next === RECHECK_AFTER_SECONDS.length) {
        setFinished(true);
        return;
      }
      timer = window.setTimeout(schedule, Math.ceil(RECHECK_AFTER_SECONDS[next] * 1000 - elapsed));
    }

    // A slow initial pageshow must not consume the last scheduled check.
    function onRestore(event: PageTransitionEvent) {
      if (event.persisted) schedule(event);
    }

    schedule();
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("pageshow", onRestore);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("pageshow", onRestore);
    };
  }, [stopped]);

  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-neutral-700">
      <span role="status">
        {manualOnly ? "Automatic checks are off." : finished ? "Automatic checks have finished." : "We’ll check for about a minute."}
      </span>
      {stopped && (
        <button type="button" className="btn btn-secondary" disabled={pending} onClick={() => {
          setFinished(true);
          refresh();
        }}>
          {pending ? "Checking…" : "Check again"}
        </button>
      )}
    </div>
  );
}

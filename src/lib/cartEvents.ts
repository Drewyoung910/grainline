"use client";

const CART_UPDATED_EVENT = "cart:updated";
const CART_CHANNEL = "grainline-cart";

// Share one channel per tab. A new sender would also deliver to this tab's
// receiver, duplicating the synchronous update and aborting its cart read.
let receiver: BroadcastChannel | null = null;
let subscribers = 0;

function openChannel() {
  try {
    return new window.BroadcastChannel(CART_CHANNEL);
  } catch {
    // Cross-tab messaging may be absent or blocked by browser policy.
    return null;
  }
}

function dispatchLocalUpdate() {
  window.dispatchEvent(new Event(CART_UPDATED_EVENT));
}

export function notifyCartUpdated() {
  if (typeof window === "undefined") return;
  dispatchLocalUpdate();
  const channel = receiver ?? openChannel();
  try {
    channel?.postMessage({ type: CART_UPDATED_EVENT });
  } catch {
    // A badge refresh must never turn a committed cart edit into a failure.
  } finally {
    if (channel !== receiver) channel?.close();
  }
}

export function subscribeCartUpdated(onUpdated: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(CART_UPDATED_EVENT, onUpdated);
  subscribers++;
  if (!receiver) {
    receiver = openChannel();
    if (receiver) {
      receiver.onmessage = (event) => {
        if (event.data?.type === CART_UPDATED_EVENT) dispatchLocalUpdate();
      };
    }
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    window.removeEventListener(CART_UPDATED_EVENT, onUpdated);
    if (--subscribers === 0) {
      receiver?.close();
      receiver = null;
    }
  };
}

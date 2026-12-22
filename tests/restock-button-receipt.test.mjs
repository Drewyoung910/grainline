import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function fixture({ signedIn = true, initialSubscribed = false } = {}) {
  const stateWrites = [[], []];
  const toasts = [];
  const pushes = [];
  let stateIndex = 0;
  const NotifyMeButton = loadWithStubs("src/components/NotifyMeButton.tsx", {
    react: {
      useRef: (value) => ({ current: value }),
      useState: (value) => {
        const index = stateIndex++;
        return [value, (next) => stateWrites[index].push(next)];
      },
    },
    "next/navigation": { useRouter: () => ({ push: (href) => pushes.push(href) }) },
    "@/components/Toast": { useToast: () => ({ toast: (...args) => toasts.push(args) }) },
    "@/lib/publicPaths": { publicListingPath: () => "/listing/piece" },
    "@/lib/renderedAccountPrecondition": {
      RENDERED_ACCOUNT_HEADER: "X-Grainline-Rendered-Account",
    },
    "@/lib/stockNotificationState": {
      stockNotificationSubscribedFromResponse: (value) =>
        typeof value?.subscribed === "boolean" ? value.subscribed : null,
    },
  }).default;

  const control = NotifyMeButton({
    listingId: "piece",
    listingTitle: "Chair",
    initialSubscribed,
    viewerId: signedIn ? "clerk_current_account" : null,
  });
  return { control, stateWrites, toasts, pushes };
}

describe("restock alert receipt handling", () => {
  it("starts at most one request for two clicks in the same render", async () => {
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    let requests = 0;
    globalThis.fetch = async (_url, init) => {
      requests += 1;
      assert.equal(
        init.headers["X-Grainline-Rendered-Account"],
        "clerk_current_account",
      );
      await pending;
      return { ok: true, status: 200, json: async () => ({ subscribed: true }) };
    };
    const { control, stateWrites } = fixture();

    const first = control.props.onClick();
    const second = control.props.onClick();
    assert.equal(requests, 1);
    release();
    await Promise.all([first, second]);
    assert.deepEqual(stateWrites[0], [true]);
  });

  it("does not invent success when a successful response has no Boolean receipt", async () => {
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
    const { control, stateWrites, toasts } = fixture();

    await control.props.onClick();

    assert.deepEqual(stateWrites[0], []);
    assert.deepEqual(toasts, [["Couldn’t confirm your stock alert. Refresh to check its status.", "error"]]);
  });

  it("uses non-submit buttons and sends signed-out shoppers to sign in without a request", async () => {
    let requests = 0;
    globalThis.fetch = async () => { requests += 1; };
    const { control, pushes } = fixture({ signedIn: false });

    await control.props.onClick();

    assert.equal(control.props.type, "button");
    assert.equal(requests, 0);
    assert.deepEqual(pushes, ["/sign-in?redirect_url=%2Flisting%2Fpiece"]);
  });
});

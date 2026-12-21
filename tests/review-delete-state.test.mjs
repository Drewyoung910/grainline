import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function fixture(t) {
  const slots = [];
  const requests = [];
  const responses = [];
  let hookIndex = 0;
  let refreshes = 0;
  const react = {
    useState(initial) {
      const index = hookIndex++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (value) => {
        slots[index] = typeof value === "function" ? value(slots[index]) : value;
      }];
    },
    useRef(current) {
      return slots[hookIndex++] ??= { current };
    },
  };
  const { DeleteOwnReviewButton } = loadWithStubs("src/components/DeleteOwnReviewButton.tsx", {
    react,
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshes += 1; } }) },
    "@/components/Toast": { useToast: () => ({ toast() {} }) },
  });
  const originalConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  t.after(() => {
    if (originalConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = originalConfirm;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, options });
    return (responses.shift() ?? (() => Response.json({ error: "Conflict" }, { status: 409 })))();
  });

  function render() {
    hookIndex = 0;
    return DeleteOwnReviewButton({ reviewId: "review-1", updatedAt: "version-1" });
  }
  const nodes = (node) => {
    if (!node) return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
  };

  return {
    render,
    button: () => nodes(render()).find((node) => node.type === "button"),
    error: () => nodes(render()).find((node) => node.props?.role === "alert")?.props.children,
    status: () => nodes(render()).find((node) => node.props?.role === "status")?.props.children,
    requests,
    refreshes: () => refreshes,
    respondOnce: (response) => responses.push(response),
  };
}

test("review deletion requires an exact receipt and stays confirmed after success", async (t) => {
  const f = fixture(t);
  f.respondOnce(async () => Response.json({ ok: true, error: "contradiction" }));
  const firstClick = f.button().props.onClick;
  await Promise.all([firstClick(), firstClick()]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].options.headers["X-Review-Version"], "version-1");
  assert.equal(f.refreshes(), 0);
  assert.match(f.error(), /Could not confirm deletion/);

  f.respondOnce(async () => Response.json({ ok: true }));
  const confirmedClick = f.button().props.onClick;
  await confirmedClick();
  await confirmedClick();
  assert.equal(f.requests.length, 2);
  assert.equal(f.refreshes(), 1);
  assert.equal(f.status(), "Deleted");
});

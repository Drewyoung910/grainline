import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

function nodes(node) {
  if (!node) return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.props?.children)];
}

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

  function render(props = { reviewId: "review-1", updatedAt: "version-1", listingTitle: "Oak desk" }) {
    hookIndex = 0;
    return DeleteOwnReviewButton(props);
  }

  return {
    render,
    button: (props) => nodes(render(props)).find((node) => node.type === "button"),
    error: () => nodes(render()).find((node) => node.props?.role === "alert")?.props.children,
    status: () => nodes(render()).find((node) => node.props?.role === "status")?.props.children,
    requests,
    refreshes: () => refreshes,
    respondOnce: (response) => responses.push(response),
  };
}

test("My Reviews identifies the piece in each delete control and confirmation", async (t) => {
  const titles = ["Oak desk", "Ash chair"];
  const rows = titles.map((_, i) => ({
    id: `r${i}`, ratingX2: 9, photos: [], createdAt: new Date(0), updatedAt: new Date(0),
  }));
  const { default: MyReviewsPage } = loadWithStubs("src/app/account/reviews/page.tsx", {
    "@/lib/pageAuth": { ensureUserForPage: async () => ({ id: "buyer" }) },
    "@/lib/db": { prisma: { review: { count: async () => rows.length, findMany: async () => rows } } },
    "@/lib/queryParams": { parseBoundedPositiveIntParam: () => 1 },
    "@/lib/listingReviewHistoryAccess": {
      listingActorReviewContexts: async () => titles.map((listingTitle, i) => ({
        reviewId: `r${i}`, listingId: `l${i}`, listingTitle, listingPhotoUrl: null,
      })).reverse(),
    },
    "@/components/DeleteOwnReviewButton": { DeleteOwnReviewButton: "delete-control" },
  });
  const tree = await MyReviewsPage({ searchParams: Promise.resolve({}) });
  const controls = nodes(tree).filter((node) => node.type === "delete-control");
  assert.equal(controls.length, 2);
  const f = fixture(t);
  const prompts = [];
  globalThis.confirm = (text) => { prompts.push(text); return false; };
  const buttons = controls.map(({ props }) => f.button(props));
  for (const button of buttons) await button.props.onClick();
  assert.equal(f.requests.length, 0);
  for (const [i, title] of titles.entries()) {
    assert.ok(buttons[i].props["aria-label"]?.includes(title));
    assert.ok(prompts[i].includes(title));
    assert.match(prompts[i], /cannot be undone/);
  }
});

test("pending review deletion stays focusable and ignores repeat activation through a conflict", async (t) => {
  const f = fixture(t);
  let finish;
  f.respondOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = f.button().props.onClick();
  const button = f.button();
  assert.ok(!button.props.disabled);
  assert.equal(button.props["aria-disabled"], true);
  assert.equal(button.props["aria-busy"], true);
  await button.props.onClick();
  assert.equal(f.requests.length, 1);
  finish(Response.json({ error: "Review changed" }, { status: 409 }));
  await pending;
  assert.equal(f.error(), "Review changed");
  assert.ok(!f.button().props["aria-disabled"] && !f.button().props["aria-busy"]);
});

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

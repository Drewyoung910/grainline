import test from "node:test";
import assert from "node:assert/strict";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as photos from "../src/lib/reviewPhotoState.ts";
import * as uploads from "../src/lib/uploadedFileUrl.ts";

const ORIGINAL_VERSION = "2026-12-21T12:00:00.000Z";
const NEWER_VERSION = "2026-12-21T12:01:00.000Z";
const SAVED_VERSION = "2026-12-21T12:02:00.000Z";

function editor(t, href = "https://example.org/dashboard/orders/1") {
  const slots = [];
  const requests = [];
  const requestOptions = [];
  const navigation = [];
  const responses = [];
  let hookIndex;
  let cleanup;
  const react = {
    useState(initial) {
      const index = hookIndex++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (value) => {
        slots[index] = typeof value === "function" ? value(slots[index]) : value;
      }];
    },
    useRef: (current) => slots[hookIndex++] ??= { current },
    useId: () => `field-${hookIndex++}`,
    useEffect: (effect) => { cleanup ??= effect(); },
  };
  const { default: Composer } = loadWithStubs("src/components/ReviewComposer.tsx", {
    react,
    "@/lib/reviewPhotoState": photos,
    "@/lib/uploadedFileUrl": uploads,
    "@/components/Toast": { useToast: () => ({ toast() {} }) },
    "next/navigation": {
      useRouter: () => ({
        refresh: () => navigation.push("refresh"),
        replace: (url) => navigation.push(url),
      }),
    },
  });
  const originalWindow = globalThis.window;
  globalThis.window = { location: { href } };
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  t.mock.method(globalThis, "fetch", async (_, options) => {
    requestOptions.push(options);
    requests.push(JSON.parse(options.body));
    const response = responses.shift();
    if (response) return response();
    return Response.json({ error: "Copy your draft and reload" }, { status: 409 });
  });

  function render(version = ORIGINAL_VERSION) {
    hookIndex = 0;
    const form = Composer({
      listingId: "desk",
      canReview: true,
      hasReview: Boolean(version),
      isEditing: Boolean(version),
      existing: version ? {
        id: "review-1",
        updatedAt: version,
        ratingX2: 8,
        photos: [],
        comment: "Initial",
        locked: false,
      } : null,
    });
    const children = Array.isArray(form.props?.children) ? form.props.children : [];
    const find = (predicate) => children.find((child) => child && predicate(child));
    const findDeep = (node, predicate) => {
      if (!node) return undefined;
      if (Array.isArray(node)) {
        for (const child of node) {
          const match = findDeep(child, predicate);
          if (match) return match;
        }
        return undefined;
      }
      if (predicate(node)) return node;
      return findDeep(node.props?.children, predicate);
    };
    return {
      form,
      submit: () => form.props.onSubmit({ preventDefault() {} }),
      textarea: () => find((node) => node.type === "textarea").props,
      rating: () => findDeep(form, (node) => node.type === "select")?.props,
      upload: () => find((node) => node.props?.endpoint === "reviewPhoto").props,
      removePhoto: () => findDeep(form, (node) => node.props?.["aria-label"] === "Remove photo")?.props,
      error: () => find((node) => node.props?.role === "alert")?.props.children,
    };
  }

  return {
    render,
    requests,
    requestOptions,
    navigation,
    respondOnce: (response) => responses.push(response),
    unmount: () => cleanup?.(),
  };
}

test("refresh and failed save keep the original draft, version, and photos", async (t) => {
  const { render, requests, navigation } = editor(t);
  render().textarea().onChange({ target: { value: "Draft" } });
  const refreshed = render(NEWER_VERSION);
  refreshed.upload().onUploadBegin();
  await refreshed.submit();
  assert.equal(requests.length, 0);
  refreshed.upload().onClientUploadComplete([{ url: "https://example.org/photo.jpg" }]);
  await Promise.all([refreshed.submit(), refreshed.submit()]);
  assert.deepEqual(requests, [{
    ratingX2: 8,
    comment: "Draft",
    expectedUpdatedAt: ORIGINAL_VERSION,
    photos: ["https://example.org/photo.jpg"],
  }]);
  assert.equal(render().textarea().value, "Draft");
  assert.match(render().error(), /Copy your draft/);
  assert.deepEqual(navigation, []);
});

test("same-tick photo removal is reflected in the submitted edit", async (t) => {
  const { render, respondOnce, requests } = editor(t);
  const initial = render();
  initial.upload().onClientUploadComplete([{ url: "https://example.org/photo.jpg" }]);
  const withPhoto = render();
  withPhoto.removePhoto().onClick();
  respondOnce(async () => Response.json({ ok: true, updatedAt: SAVED_VERSION }));
  await withPhoto.submit();
  assert.ok(!("photos" in requests[0]));
});

test("order edits advance the version after confirmation without leaving the order", async (t) => {
  const { render, respondOnce, requests, navigation } = editor(t);
  respondOnce(async () => Response.json({ ok: true, updatedAt: SAVED_VERSION }));
  await render().submit();
  await render().submit();
  assert.equal(requests[1].expectedUpdatedAt, SAVED_VERSION);
  assert.ok(!("photos" in requests[1]));
  assert.deepEqual(navigation, ["refresh"]);
});

test("listing edits remove only the exact edit flag and return to reviews", async (t) => {
  const { render, respondOnce, navigation } = editor(
    t,
    "https://example.org/listing/desk?rsort=new&redit=1#reviews",
  );
  respondOnce(async () => Response.json({ ok: true, updatedAt: SAVED_VERSION }));
  await render().submit();
  assert.deepEqual(navigation, ["/listing/desk?rsort=new#reviews", "refresh"]);
});

test("unconfirmed post keeps its draft and a confirmed post cannot submit again", async (t) => {
  const { render, respondOnce, requests, requestOptions, navigation } = editor(t);
  render(null).rating().onChange({ target: { value: "8" } });
  render(null).textarea().onChange({ target: { value: "Keep this" } });
  respondOnce(async () => new Response("<html>Sign in</html>"));
  await render(null).submit();
  assert.equal(render(null).textarea().value, "Keep this");
  assert.match(render(null).error(), /confirm/);
  respondOnce(async () => Response.json({ ok: true, id: "review-1" }));
  await render(null).submit();
  assert.equal(render(null).form.props.role, "status");
  await render(null).form.props?.onSubmit?.({ preventDefault() {} });
  assert.equal(requests.length, 2);
  assert.equal(requestOptions[0].redirect, "error");
  assert.deepEqual(navigation, ["refresh"]);
});

test("create confirmation requires the exact route receipt", async (t) => {
  const { render, respondOnce, navigation } = editor(t);
  render(null).rating().onChange({ target: { value: "8" } });

  const redirected = Response.json({ ok: true, id: "review-1" });
  Object.defineProperty(redirected, "redirected", { value: true });
  for (const response of [
    redirected,
    Response.json({ ok: true, id: "review-1", source: "another handler" }),
    Response.json({ ok: true, id: "not a valid id" }),
  ]) {
    respondOnce(async () => response);
    await render(null).submit();
    assert.match(render(null).error(), /confirm/);
  }

  respondOnce(async () => Response.json({ ok: true, id: "review-1" }));
  await render(null).submit();
  assert.deepEqual(navigation, ["refresh"]);
});

test("a new review requires an intentional rating selection", async (t) => {
  const { render, respondOnce, requests, navigation } = editor(t);
  const initial = render(null);
  assert.equal(initial.rating().value, "");
  await initial.submit();
  assert.equal(requests.length, 0);
  assert.match(render(null).error(), /Choose a rating/);

  render(null).rating().onChange({ target: { value: "9" } });
  respondOnce(async () => Response.json({ ok: true, id: "review-1" }));
  await render(null).submit();
  assert.equal(requests[0].ratingX2, 9);
  assert.deepEqual(navigation, ["refresh"]);
});

test("an edit advances only on a newer noncontradictory canonical version", async (t) => {
  const { render, respondOnce, requests, navigation } = editor(t);
  for (const receipt of [
    { ok: true, updatedAt: ORIGINAL_VERSION },
    { ok: true, updatedAt: "2026-12-21T11:59:59.999Z" },
    { ok: true, updatedAt: "2026-12-21 12:02:00Z" },
    { ok: true, updatedAt: SAVED_VERSION, error: "conflict" },
    { ok: true, updatedAt: SAVED_VERSION, source: "another handler" },
  ]) {
    respondOnce(async () => Response.json(receipt));
    await render().submit();
    assert.match(render().error(), /confirm/);
  }
  assert.deepEqual(requests.map((request) => request.expectedUpdatedAt), [
    ORIGINAL_VERSION,
    ORIGINAL_VERSION,
    ORIGINAL_VERSION,
    ORIGINAL_VERSION,
    ORIGINAL_VERSION,
  ]);
  assert.deepEqual(navigation, []);
});

test("empty create receipt is not accepted as confirmation", async (t) => {
  const { render, respondOnce, navigation } = editor(t);
  render(null).rating().onChange({ target: { value: "8" } });
  respondOnce(async () => Response.json({ ok: true, id: "" }));
  await render(null).submit();
  assert.match(render(null).error(), /confirm/);
  assert.deepEqual(navigation, []);
});

test("a late successful save cannot navigate away from the next page", async (t) => {
  const { render, respondOnce, unmount, navigation } = editor(t);
  respondOnce(async () => Response.json({ ok: true, updatedAt: SAVED_VERSION }));
  const saving = render().submit();
  unmount();
  await saving;
  assert.deepEqual(navigation, []);
});

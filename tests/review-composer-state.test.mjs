import test from "node:test";
import { codePointLength } from "../src/lib/textLength.ts";
import assert from "node:assert/strict";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as photos from "../src/lib/reviewPhotoState.ts";
import * as uploads from "../src/lib/uploadedFileUrl.ts";

// Link text, including the part only screen readers announce.
const words = child => [child].flat(Infinity).map(n => n?.props ? words(n.props.children) : n ?? "").join("");

const ORIGINAL_VERSION = "2026-12-21T12:00:00.000Z";
const NEWER_VERSION = "2026-12-21T12:01:00.000Z";
const SAVED_VERSION = "2026-12-21T12:02:00.000Z";

function editor(t, href = "https://example.org/dashboard/orders/1", reviewId = "review-1") {
  const slots = [];
  const requests = [];
  const requestOptions = [];
  const navigation = [];
  const responses = [];
  let hookIndex;
  let cleanup;
  const effects = [];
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
    useEffect: (effect, deps) => {
      if (deps?.length === 0) cleanup ??= effect();
      else effects.push(effect);
    },
  };
  const { default: Composer } = loadWithStubs("src/components/ReviewComposer.tsx", {
    react,
    "@/lib/reviewPhotoState": photos,
    "@/lib/textLength": { codePointLength },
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
        id: reviewId,
        updatedAt: version,
        ratingX2: 8,
        photos: [],
        comment: "Initial",
        locked: false,
      } : null,
    });
    for (const effect of effects.splice(0)) effect();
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
      button: () => findDeep(form, node => node.type === "button" && node.props.type === "submit")?.props,
      upload: () => find((node) => node.props?.endpoint === "reviewPhoto").props,
      removePhoto: (index = 0) => findDeep(form, (node) =>
        /^Remove photo\b/.test(node.props?.["aria-label"]) && index-- === 0)?.props,
      replyLink: () => findDeep(form, node => node.props?.href?.startsWith("/account/reviews?review="))?.props,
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
  withPhoto.removePhoto().onClick({ detail: 1 });
  respondOnce(async () => Response.json({ ok: true, updatedAt: SAVED_VERSION }));
  await withPhoto.submit();
  assert.ok(!("photos" in requests[0]));
});

function photoEditor(t) {
  const fixture = editor(t);
  const previous = globalThis.document;
  const body = {};
  const focused = [];
  globalThis.document = {
    activeElement: body,
    body,
    getElementById: id => ({ focus: () => focused.push(id) }),
  };
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  fixture.render().upload().onClientUploadComplete(["one", "two", "three"].map(name => ({
    url: `https://example.org/${name}.jpg`,
  })));
  function remove(index, { detail = 0, moved = false } = {}) {
    const trigger = document.activeElement = {};
    fixture.render().removePhoto(index).onClick({ currentTarget: trigger, detail });
    document.activeElement = moved ? {} : body;
    return fixture.render();
  }
  return { ...fixture, focused, remove };
}

test("each review photo has a distinct removal label that updates after removal", t => {
  const f = photoEditor(t);
  const before = f.render();
  assert.deepEqual([0, 1, 2].map(index => before.removePhoto(index)["aria-label"]),
    ["Remove photo 1 of 3", "Remove photo 2 of 3", "Remove photo 3 of 3"]);
  assert.equal(f.remove(0).removePhoto(1)["aria-label"], "Remove photo 2 of 2");
});

test("keyboard removal follows the next review photo, then the previous photo, then the comment", t => {
  const f = photoEditor(t);
  const middle = f.remove(1);
  const end = f.remove(1);
  const last = f.remove(0);
  assert.deepEqual(f.focused, [middle.removePhoto(1).id, end.removePhoto().id, last.textarea().id]);
  assert.equal(last.removePhoto(), undefined);
});

test("pointer removal and a change of keyboard destination do not steal focus", t => {
  const f = photoEditor(t);
  f.remove(0, { detail: 1 });
  f.remove(0, { moved: true });
  assert.deepEqual(f.focused, []);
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

test("a confirmed account edit returns to the same review on the current page", async t => {
  const { render, respondOnce, navigation } = editor(t,
    "https://example.org/account/reviews?page=3&redit=review-1#review-review-1");
  const pending = render();
  await pending.submit();
  assert.deepEqual(navigation, []);
  assert.ok(render().textarea());
  respondOnce(async () => Response.json({ ok: true, updatedAt: SAVED_VERSION }));
  await render().submit();
  assert.deepEqual(navigation, ["/account/reviews?page=3#review-review-1", "refresh"]);
  assert.equal(render().form.props.role, "status");
});

test("a late account edit cannot navigate away from another review", async t => {
  const { render, respondOnce, navigation } = editor(t, "https://example.org/account/reviews?page=2&redit=review-1");
  respondOnce(async () => {
    window.location.href = "https://example.org/account/reviews?page=3&redit=review-2";
    return Response.json({ ok: true, updatedAt: SAVED_VERSION });
  });
  await render().submit();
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

test("a confirmed listing edit closes the form while the return navigation is still pending", async t => {
  const { render, respondOnce, navigation } = editor(t,
    "https://example.org/listing/desk--oak?rpage=2&redit=1&rsort=photos#reviews");
  let finish;
  respondOnce(() => new Promise(resolve => { finish = resolve; }));
  const saving = render().submit();
  assert.equal(render().textarea().disabled, true);
  assert.equal(render().rating().disabled, true);
  assert.equal(render().upload().disabled, true);
  finish(Response.json({ ok: true, updatedAt: SAVED_VERSION }));
  await saving;
  assert.deepEqual(navigation, ["/listing/desk--oak?rpage=2&rsort=photos#reviews", "refresh"]);
  assert.equal(render().form.props.role, "status");
  assert.equal(render().form.props.children, "Review updated.");
});

test("a captured listing submit cannot save again after confirmation", async t => {
  const { render, requests, respondOnce } = editor(t, "https://example.org/listing/desk--oak?redit=1");
  const stale = render();
  render().textarea().onChange({ target: { value: "My corrected review" } });
  respondOnce(async () => Response.json({ ok: true, updatedAt: SAVED_VERSION }));
  await render().submit();
  await stale.submit();
  assert.deepEqual(requests.map(request => request.comment), ["My corrected review"]);
});

test("a rejected listing edit stays editable with the original version and photos", async t => {
  const { render, requests, navigation } = editor(t, "https://example.org/listing/desk--oak?redit=1");
  render().textarea().onChange({ target: { value: "Keep the draft" } });
  render().upload().onClientUploadComplete([{ url: "https://example.org/photo.jpg" }]);
  await render().submit();
  const failed = render();
  assert.equal(failed.textarea().value, "Keep the draft");
  assert.equal(failed.textarea().disabled, false);
  assert.equal(failed.upload().disabled, false);
  assert.ok(failed.removePhoto());
  assert.match(failed.error(), /Copy your draft/);
  await failed.submit();
  assert.deepEqual(requests.map(request => request.expectedUpdatedAt), [ORIGINAL_VERSION, ORIGINAL_VERSION]);
  assert.deepEqual(navigation, []);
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

for (const version of [null, ORIGINAL_VERSION]) {
  test((version ? "editing" : "writing") + " a review keeps a long paste editable and sends the corrected full text", async t => {
    const { render, requests, respondOnce, navigation } = editor(t);
    const view = () => render(version);
    if (!version) view().rating().onChange({ target: { value: "8" } });
    const full = "🪵".repeat(2000);
    const over = full + "!";
    view().textarea().onChange({ target: { value: over } });
    assert.equal(view().textarea().value, over);
    assert.equal(view().textarea()["aria-invalid"], true);
    assert.equal(view().button().disabled, true);
    await view().submit();
    assert.equal(requests.length, 0);
    view().textarea().onChange({ target: { value: full } });
    assert.ok(view().textarea().maxLength == null || view().textarea().maxLength >= full.length);
    assert.equal(Boolean(view().textarea()["aria-invalid"]), false);
    assert.equal(view().button().disabled, false);
    respondOnce(async () => Response.json(version ? { ok: true, updatedAt: SAVED_VERSION } : { ok: true, id: "review-1" }));
    await view().submit();
    assert.deepEqual(requests.map(request => request.comment), [full]);
    assert.deepEqual(navigation, ["refresh"]);
  });
}

test("only a confirmed maker reply on edit offers the saved review without losing the draft", async t => {
  const f = editor(t, "https://example.org/listing/desk?rsort=rating&rpage=3&redit=1#reviews", "mine:2");
  const locked = { error: "Editing closed", code: "REVIEW_REPLY_LOCKED" };
  f.render().textarea().onChange({ target: { value: "Unsaved change" } });
  f.render().upload().onClientUploadComplete([{ url: "https://example.org/photo.jpg" }]);
  f.respondOnce(async () => Response.json(locked, { status: 403 }));
  await f.render().submit();
  const saved = f.render();
  const link = saved.replyLink();
  assert.ok(link, "missing path to the saved review");
  // Disabling Save can drop focus. Tab should still take the buyer to the reply.
  const actions = [];
  function collect(node) {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!node?.props) return;
    if (node.props.type === "submit" || node.props.href) actions.push(node.props);
    collect(node.props.children);
  }
  collect(saved.form);
  const saveIndex = actions.indexOf(saved.button());
  assert.ok(saveIndex >= 0);
  assert.equal(actions[saveIndex + 1], link);
  assert.equal(link.href, "/account/reviews?review=mine%3A2");
  assert.equal(link.prefetch, false);
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener noreferrer");
  assert.match(words(link.children), /review.*new tab/i);
  assert.equal(f.render().textarea().value, "Unsaved change");
  assert.equal(f.render().rating().value, 8);
  assert.ok(f.render().removePhoto());
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.navigation, []);
  for (const [status, body] of [
    [403, { error: "Locked: seller has replied" }],
    [403, { error: "Edit window expired" }],
    [409, locked],
  ]) {
    f.respondOnce(async () => Response.json(body, { status }));
    await f.render().submit();
    assert.equal(f.render().replyLink(), undefined);
    assert.equal(f.render().textarea().value, "Unsaved change");
  }
  assert.deepEqual(f.navigation, []);
});

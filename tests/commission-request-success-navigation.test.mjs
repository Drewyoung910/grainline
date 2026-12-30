import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const jsx = { jsx: (type, props) => ({ type, props }) };

test("commission sign-in is a choice after a 401, with the failed draft still available", async t => {
  const slots = [], pushes = [], submissions = [], posted = [], dirty = [];
  let cursor, unexpected, status = 401;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/commission");
    submissions.push(JSON.parse(options.body));
    if (unexpected) return unexpected;
    return Response.json(status === 200 ? { id: "cmexample123456789" } : { error: "Refused" }, { status });
  });
  const Form = loadWithStubs("src/components/CommissionRequestForm.tsx", {
    react: {
      useState(initial) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
      },
      useRef: current => ({ current }), useId: () => "entry", useEffect: effect => effect(),
    },
    "next/navigation": { useRouter: () => ({ push: href => pushes.push(href) }) },
    "next/link": { default: "a" },
    "@/lib/categories": { CATEGORY_VALUES: [] }, "@/lib/usStates": { US_STATES: [] },
    "@/lib/customOrderRequestInput": await import("../src/lib/customOrderRequestInput.ts"),
    "@/lib/internalReturnUrl": await import("../src/lib/internalReturnUrl.ts"),
    "@/lib/uploadedFileUrl": await import("../src/lib/uploadedFileUrl.ts"),
    "@/lib/money": await import("../src/lib/money.ts"),
    "@/components/R2UploadButton": { default: "upload" },
  }).default;
  const nodes = node => Array.isArray(node) ? node.flatMap(nodes)
    : node?.props ? [node, ...nodes(node.props.children)] : [];
  function render() {
    cursor = 0;
    return nodes(Form({ canPostLocal: false, onDirtyChange: x => dirty.push(x), onPosted: () => posted.push(true) }));
  }
  const field = id => render().find(n => n.props.id === "entry-" + id).props;
  const submit = () => render().find(n => n.type === "form").props.onSubmit({ preventDefault() {} });
  const title = "Walnut desk", description = "Room for two wide monitors and a printer.";
  field("title").onChange({ target: { value: title } });
  field("description").onChange({ target: { value: description } });
  render().find(n => n.type === "upload").props.onClientUploadComplete([{ url: "https://example.test/photo.jpg" }]);
  await submit();
  assert.deepEqual(pushes, []);
  assert.deepEqual(posted, []);
  assert.equal(field("title").value, title);
  assert.equal(field("description").value, description);
  assert.equal(dirty.at(-1), true);
  const alert = render().find(n => n.props.role === "alert");
  const signIn = nodes(alert).find(n => n.type === "a");
  const href = new URL(signIn.props.href, "https://grainline.test");
  assert.equal(href.pathname, "/sign-in");
  assert.deepEqual([...href.searchParams], [["redirect_url", "/commission/new"]]);
  status = 400;
  await submit();
  assert.equal(render().some(n => n.type === "a"), false);
  for (const response of [
    Response.json({}),
    Response.json({ id: "brief", error: "Refused" }),
    Response.json({ id: 42 }),
    Response.json({ id: "not an id" }),
    Response.json({ id: "brief" }, { status: 202 }),
    new Response(null, { status: 204 }),
    new Response(null, { status: 409 }),
    new Response(null, { status: 503 }),
    new Response("<html>Sign in</html>"),
    Object.defineProperty(Response.json({ id: "brief" }), "redirected", { value: true }),
  ]) {
    unexpected = response;
    await submit();
    assert.deepEqual(posted, []);
    assert.match(render().find(n => n.props.role === "alert").props.children, /couldn’t confirm/i);
    assert.deepEqual(submissions.at(-1), submissions[0]);
    assert.equal(field("title").value, title);
    assert.equal(dirty.at(-1), true);
  }
  unexpected = undefined;
  status = 200;
  await submit();
  assert.deepEqual(posted, [true]);
  assert.deepEqual(submissions.at(-1), submissions[0]);
  assert.deepEqual(submissions.at(-1).referenceImageUrls, ["https://example.test/photo.jpg"]);
});

test("commission visibility is clear before posting with either local location source", () => {
  const Form = loadWithStubs("src/components/CommissionRequestForm.tsx", {
    react: { ...React, useState: initial => React.useState(initial === "national" ? "local" : initial) },
    "@/lib/categories": { CATEGORY_VALUES: [] },
    "@/lib/usStates": { US_STATES: [] },
    "@/components/R2UploadButton": { default: () => null },
  }).default;
  for (const canPostLocal of [false, true]) {
    const html = renderToStaticMarkup(React.createElement(Form, { canPostLocal }));
    assert.equal(html.includes("Your city"), !canPostLocal);
    assert.match(html, /request and photos will be public/i);
    assert.match(html, /Other makers may still see them/);
    assert.match(html, canPostLocal ? /saved (shop )?location/ : /city and state/i);
  }
});

function fixture(guarded) {
  const navigation = [];
  let armed = 0;
  const hooks = {
    useRef: (current) => ({ current }),
    useCallback: (callback) => callback,
    useEffect() {},
  };
  const Component = loadWithStubs(
    "src/app/commission/new/CommissionRequestPageForm.tsx",
    {
      react: hooks,
      "react/jsx-runtime": jsx,
      "next/navigation": {
        useRouter: () => ({
          back: () => navigation.push(["back"]),
          push: (href) => navigation.push(["push", href]),
          replace: (href) => navigation.push(["replace", href]),
        }),
      },
      "@/components/CommissionRequestForm": "CommissionRequestForm",
      "@/hooks/useUnsavedChangesGuard": {
        useUnsavedChangesGuard: () => ({
          armHistoryGuard: () => { armed += 1; },
          releaseHistoryGuard: () => guarded,
        }),
      },
    },
  ).default;
  return {
    form: Component({ canPostLocal: true }),
    navigation,
    armed: () => armed,
  };
}

test("successful commission post replaces its duplicate guard history entry", () => {
  const f = fixture(true);
  f.form.props.onDirtyChange(true);
  assert.equal(f.armed(), 1);
  f.form.props.onPosted();
  assert.deepEqual(f.navigation, [["replace", "/commission"]]);
});

test("successful commission post preserves ordinary history when no guard entry exists", () => {
  const f = fixture(false);
  f.form.props.onPosted();
  assert.deepEqual(f.navigation, [["push", "/commission"]]);
});

for (const choice of ["local", "city", "state"]) {
  test(`commission Cancel protects an otherwise blank draft with a ${choice} choice`, t => {
    const originalWindow = globalThis.window;
    let prompted = 0;
    globalThis.window = { confirm: () => { prompted += 1; return false; } };
    t.after(() => {
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
    });
    const slots = [];
    let cursor;
    const Form = loadWithStubs("src/components/CommissionRequestForm.tsx", {
      react: {
        useState(initial) {
          const index = cursor++;
          if (!(index in slots)) slots[index] = initial;
          return [slots[index], value => { slots[index] = value; }];
        },
        useRef: current => ({ current }), useId: () => "entry", useEffect: effect => effect(),
      },
      "@/lib/categories": { CATEGORY_VALUES: [] }, "@/lib/usStates": { US_STATES: [] },
    }).default;
    const page = fixture(true);
    const nodes = node => Array.isArray(node) ? node.flatMap(nodes)
      : node?.props ? [node, ...nodes(node.props.children)] : [];
    const pick = value => {
      cursor = 0;
      return nodes(Form({ ...page.form.props, canPostLocal: choice === "local" }))
        .find(n => n.props.value === value || n.props.id === "entry-" + value).props;
    };
    pick("local").onChange();
    if (choice !== "local") {
      pick(choice).onChange({ target: { value: choice === "city" ? "Austin" : "TX" } });
      pick("national").onChange();
    }
    pick("national");
    page.form.props.onCancel();
    assert.equal(prompted, 1);
    assert.deepEqual(page.navigation, []);
    assert.ok(page.armed() > 0);
    pick("local").onChange();
    if (choice !== "local") {
      assert.equal(pick(choice).value, choice === "city" ? "Austin" : "TX");
      pick(choice).onChange({ target: { value: "" } });
    }
    pick("national").onChange();
    pick("national");
    page.form.props.onCancel();
    assert.equal(prompted, 1);
    assert.deepEqual(page.navigation, [["push", "/commission"]]);
  });
}

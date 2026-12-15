import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const jsxRuntime = {
  Fragment: Symbol("Fragment"),
  jsx: (type, props, key) => ({ type, key, props: props ?? {} }),
  jsxs: (type, props, key) => ({ type, key, props: props ?? {} }),
};

function createHookRuntime() {
  const hooks = [];
  let cursor = 0;
  let rerender = () => {};

  const useState = (initialValue) => {
    const index = cursor++;
    if (!(index in hooks)) {
      hooks[index] = typeof initialValue === "function" ? initialValue() : initialValue;
    }
    const setValue = (nextValue) => {
      hooks[index] = typeof nextValue === "function" ? nextValue(hooks[index]) : nextValue;
      rerender();
    };
    return [hooks[index], setValue];
  };

  const useRef = (initialValue) => {
    const index = cursor++;
    if (!(index in hooks)) hooks[index] = { current: initialValue };
    return hooks[index];
  };

  // Runs immediately when its dependencies change; enough for components
  // that only mirror values into refs from an effect.
  const useEffect = (create, dependencies) => {
    const index = cursor++;
    const previous = hooks[index];
    const changed = !previous || !dependencies
      || dependencies.length !== previous.length
      || dependencies.some((value, i) => !Object.is(value, previous[i]));
    hooks[index] = dependencies ?? [];
    if (changed) create();
  };

  return {
    react: { useEffect, useRef, useState },
    beginRender(nextRender) {
      cursor = 0;
      rerender = nextRender;
    },
  };
}

function compileComponent(path, dependencies, globals = {}) {
  const javascript = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: {
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: path,
  }).outputText;
  const compiledModule = { exports: {} };
  const names = ["require", "module", "exports", ...Object.keys(globals)];
  const values = [
    (specifier) => {
      assert.ok(specifier in dependencies, `Unexpected runtime import: ${specifier}`);
      return dependencies[specifier];
    },
    compiledModule,
    compiledModule.exports,
    ...Object.values(globals),
  ];
  new Function(...names, javascript)(...values);
  return compiledModule.exports.default;
}

function buyerReceiptFixture(responses, packageCount, method = "SHIPPING") {
  const runtime = createHookRuntime();
  let fetchCalls = 0;
  let refreshCalls = 0;
  let tree;
  const Component = compileComponent(
    "src/components/BuyerReceiptConfirmationForm.tsx",
    {
      react: runtime.react,
      "react/jsx-runtime": jsxRuntime,
      "next/navigation": { useRouter: () => ({ refresh: () => { refreshCalls += 1; } }) },
      "@/components/ConfirmButton": { __esModule: true, default: "confirm-button" },
      "@/lib/apiError": { readApiErrorMessage: async () => "This order could not be updated." },
    },
    {
      fetch: async () => responses[Math.min(fetchCalls++, responses.length - 1)],
    },
  );
  const render = () => {
    runtime.beginRender(render);
    tree = Component({ orderId: "order-1", method, packageCount });
  };
  render();
  return {
    get fetchCalls() { return fetchCalls; },
    get refreshCalls() { return refreshCalls; },
    get form() { return tree; },
    get button() { return tree.props.children[0]; },
  };
}

test("receipt confirmation covers every package without changing the single-box prompt", () => {
  assert.equal(buyerReceiptFixture([], 2).button.props.confirm, "Have you received every package in this order?");
  assert.equal(buyerReceiptFixture([], 0).button.props.confirm, "Confirm that you received this order?");
});

test("buyer receipt confirmation remains locked after success until the refreshed tree replaces it", async () => {
  const fixture = buyerReceiptFixture([Response.json({ ok: true, orderId: "order-1", action: "delivered" })]);
  const event = { preventDefault() {} };

  await fixture.form.props.onSubmit(event);
  assert.equal(fixture.fetchCalls, 1);
  assert.equal(fixture.refreshCalls, 1);
  assert.equal(fixture.button, false);
  assert.match(JSON.stringify(fixture.form), /Receipt confirmed/);

  await fixture.form.props.onSubmit(event);
  assert.equal(fixture.fetchCalls, 1, "a stale pre-refresh form must not submit twice");
  assert.equal(fixture.refreshCalls, 1);
});

test("a changed order requires a fresh receipt check before another confirmation", async () => {
  const fixture = buyerReceiptFixture([{ status: 409, ok: false }]);
  const submit = fixture.form.props.onSubmit;
  await submit({ preventDefault() {} });
  await submit({ preventDefault() {} });
  assert.equal(fixture.button, false);
  assert.match(JSON.stringify(fixture.form), /Check order status/);
  assert.equal(fixture.fetchCalls, 1);
  assert.equal(fixture.refreshCalls, 0);
});

test("buyer receipt confirmation unlocks after rate limiting so the buyer can retry", async () => {
  const fixture = buyerReceiptFixture([
    { status: 429, ok: false },
    Response.json({ ok: true, orderId: "order-1", action: "delivered" }),
  ]);
  const event = { preventDefault() {} };

  await fixture.form.props.onSubmit(event);
  assert.equal(fixture.button.props.disabled, false);
  await fixture.form.props.onSubmit(event);
  assert.equal(fixture.fetchCalls, 2);
  assert.equal(fixture.refreshCalls, 1);
});

function imageRecropFixture({ fileFromUrl, isUploading = false, progress = 0 }) {
  const runtime = createHookRuntime();
  let tree;
  let imageUrl = "https://example.test/image.jpg";
  const Component = compileComponent("src/components/ImageRecropButton.tsx", {
    react: runtime.react,
    "react/jsx-runtime": jsxRuntime,
    "@/components/ImageCropModal": { __esModule: true, default: "crop-modal" },
    "@/hooks/useR2Upload": {
      useR2Upload: () => ({ startUpload: async () => [], isUploading, progress }),
    },
    "@/lib/imageFileFromUrl": { fileFromUrl },
    "@/lib/uploadedFileUrl": { uploadedFileUrl: () => null },
  });
  const render = () => {
    runtime.beginRender(render);
    tree = Component({
      imageUrl,
      endpoint: "galleryImage",
      cropAspect: 1.5,
      filename: "gallery-2.jpg",
      onCropped() {},
      label: "Adjust",
      ariaLabel: "Adjust gallery image 2",
    });
  };
  render();
  return {
    get button() { return tree.props.children[0]; },
    get modal() { return tree.props.children[2] || null; },
    replaceImage(url) {
      imageUrl = url;
      render();
    },
  };
}

test("an image replaced while its crop source loads never opens the obsolete crop", async () => {
  let resolveFile;
  const fixture = imageRecropFixture({ fileFromUrl: () => new Promise((resolve) => { resolveFile = resolve; }) });
  const open = fixture.button.props.onClick();
  fixture.replaceImage("https://example.test/newer.jpg");
  assert.equal(fixture.button.props["aria-label"], "Adjust gallery image 2", "the newer image is not busy");
  resolveFile({ name: "old" });
  await open;
  assert.equal(fixture.modal, null);
});

test("image recrop accessible names retain image context and expose busy progress", async () => {
  const uploading = imageRecropFixture({
    fileFromUrl: async () => ({}),
    isUploading: true,
    progress: 47,
  });
  assert.equal(uploading.button.props["aria-label"], "Adjust gallery image 2: Uploading 47%");

  let resolveFile;
  const filePromise = new Promise((resolve) => { resolveFile = resolve; });
  const loading = imageRecropFixture({ fileFromUrl: () => filePromise });
  const open = loading.button.props.onClick();
  assert.equal(loading.button.props["aria-label"], "Adjust gallery image 2: Loading...");
  resolveFile({});
  await open;
});

test("receipt redirects and mismatched responses cannot imply delivery or resubmit", async () => {
  for (const response of [{ type: "opaqueredirect", status: 0 }, new Response(null, { status: 408 }),
    Response.json({}, { status: 503 }),
    Response.json({ ok: true, orderId: "other", action: "delivered" }),
    Response.json({ ok: true, orderId: "order-1", action: "picked_up" }), new Response("sign in")]) {
    const fixture = buyerReceiptFixture([response], 2);
    const submit = fixture.form.props.onSubmit;
    await submit({ preventDefault() {} });
    await submit({ preventDefault() {} });
    assert.equal(fixture.fetchCalls, 1);
    assert.equal(fixture.refreshCalls, 0);
    assert.match(JSON.stringify(fixture.form), /Check order status/);
    assert.doesNotMatch(JSON.stringify(fixture.form), /Receipt confirmed/);
  }
  const pickup = buyerReceiptFixture([Response.json({ ok: true, orderId: "order-1", action: "picked_up" })], 0, "PICKUP");
  await pickup.form.props.onSubmit({ preventDefault() {} });
  assert.equal(pickup.refreshCalls, 1);
});

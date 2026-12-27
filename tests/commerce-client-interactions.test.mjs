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

function buyerReceiptFixture(responses) {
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
    tree = Component({ orderId: "order-1", method: "SHIPPING" });
  };
  render();
  return {
    get fetchCalls() { return fetchCalls; },
    get refreshCalls() { return refreshCalls; },
    get form() { return tree; },
    get button() { return tree.props.children[0]; },
  };
}

test("buyer receipt confirmation remains locked after success until the refreshed tree replaces it", async () => {
  const fixture = buyerReceiptFixture([{ type: "opaqueredirect", ok: false }]);
  const event = { preventDefault() {} };

  await fixture.form.props.onSubmit(event);
  assert.equal(fixture.fetchCalls, 1);
  assert.equal(fixture.refreshCalls, 1);
  assert.equal(fixture.button.props.disabled, true);
  assert.equal(fixture.button.props.children, "Confirming…");

  await fixture.form.props.onSubmit(event);
  assert.equal(fixture.fetchCalls, 1, "a stale pre-refresh form must not submit twice");
  assert.equal(fixture.refreshCalls, 1);
});

test("buyer receipt confirmation unlocks after an API failure so the buyer can retry", async () => {
  const fixture = buyerReceiptFixture([
    { type: "basic", ok: false },
    { type: "opaqueredirect", ok: false },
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
  let formBusy;
  let imageUrl = "https://example.test/image.jpg";
  const Component = compileComponent("src/components/ImageRecropButton.tsx", {
    "@/hooks/useFormUploadBusy": {
      useFormUploadBusy(busy) { formBusy = busy; return runtime.react.useRef(null); },
    },
    react: runtime.react,
    "react/jsx-runtime": jsxRuntime,
    "@/components/ImageCropModal": { __esModule: true, default: "crop-modal" },
    "@/hooks/useR2Upload": {
      useR2Upload: () => ({ startUpload: async () => [], isUploading, progress }),
    },
    "@/lib/imageFileFromUrl": { fileFromUrl },
    "@/lib/uploadedFileUrl": { uploadedFileUrl: () => null },
  }, { document: { querySelector: () => null } });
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
    get formBusy() { return formBusy; },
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

test("recropping holds the form from loading through editing and releases it on cancel or error", async () => {
  const f = imageRecropFixture({ fileFromUrl: async () => ({ name: "photo.jpg" }) });
  assert.equal(f.formBusy, false);
  const opening = f.button.props.onClick();
  assert.equal(f.formBusy, true);
  await opening;
  assert.equal(f.formBusy, true);
  f.modal.props.onCancel();
  assert.equal(f.formBusy, false);
  const failure = imageRecropFixture({ fileFromUrl: async () => { throw new Error("offline"); } });
  await failure.button.props.onClick();
  assert.equal(failure.formBusy, false);
  const upload = imageRecropFixture({ isUploading: true });
  assert.equal(upload.formBusy, true);
});

function noteFixture(confirmClear = true) {
  const state = createHookRuntime();
  let tree, respond, dirty;
  const sent = [], prompts = [];
  const Form = compileComponent("src/components/SellerNotesForm.tsx", {
    react: { ...state.react, useTransition: () => [false, (fn) => fn()] },
    "react/jsx-runtime": jsxRuntime,
    "@/hooks/useUnsavedChangesGuard": {
      useUnsavedChangesGuard(options) {
        dirty = options.isDirty;
        return { armHistoryGuard() {} };
      },
    },
  }, {
    window: { confirm(message) { prompts.push(message); return confirmClear; } },
    fetch: (_url, options) => {
      sent.push(JSON.parse(options.body));
      return new Promise((resolve, reject) => {
        respond = value => value instanceof Error ? reject(value) : resolve(value);
      });
    },
    setTimeout() {},
  });
  function render() {
    state.beginRender(render);
    tree = Form({ orderId: "sample", initialNotes: "Existing packaging note", initialVersion: "a".repeat(64) });
  }
  render();
  return {
    sent, prompts,
    get input() { return tree.props.children[1].props; },
    get buttons() { return tree.props.children[2].props.children; },
    get message() { return this.buttons.find(child => child?.props?.role === "status"); },
    get link() { return this.buttons.find(child => child?.type === "a"); },
    get dirty() { return dirty?.(); },
    type(value) {
      if (!this.input.disabled && !this.input.readOnly) this.input.onChange({ target: { value } });
    },
    async finish(response) {
      respond(response);
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

function noteReceipt(sellerNotes, overrides = {}) {
  return Response.json({ ok: true, orderId: "sample", action: "edit_notes", notesVersion: "b".repeat(64), sellerNotes, ...overrides });
}

test("clearing saved order notes keeps the separate unsaved draft", async () => {
  const f = noteFixture();
  f.type("Do not bend");
  f.buttons[1].props.onClick();
  assert.deepEqual(f.sent, [{ action: "edit_notes", noteEntry: null, notesVersion: "a".repeat(64) }]);
  await f.finish(noteReceipt(null));
  assert.equal(f.input.value, "Do not bend");
  assert.equal(f.dirty, true);
  assert.match(f.prompts[0], /saved seller notes/i);
  assert.match(f.message.props.children, /cleared/i);
  assert.equal(f.buttons[0].props.disabled, false);
  f.buttons[0].props.onClick();
  assert.equal(f.sent[1].notesVersion, "b".repeat(64));
  await f.finish(noteReceipt("Do not bend", { notesVersion: "c".repeat(64) }));
  assert.equal(f.input.value, "");
  assert.equal(f.dirty, false);
});

test("an add response never erases text entered while it was pending", async () => {
  const f = noteFixture();
  f.type("Label the box");
  const add = f.buttons[0].props.onClick;
  add();
  assert.match(f.sent[0].noteEntry, /Label the box$/);
  assert.doesNotMatch(f.sent[0].noteEntry, /Existing packaging note/);
  assert.equal(f.input.readOnly, true);
  f.type("Mark fragile too");
  add();
  assert.equal(f.sent.length, 1);
  assert.equal(f.input.value, "Label the box");
  await f.finish(noteReceipt("Existing packaging note\n\nLabel the box"));
  assert.equal(f.input.value, "");
  assert.equal(f.message.props.children, "Note added");
  assert.equal(Boolean(f.input.readOnly), false);
});

test("cancelled clear and refused writes preserve the unsaved text", async () => {
  const f = noteFixture(false);
  f.type("Ask before packing");
  f.buttons[1].props.onClick();
  assert.deepEqual(f.sent, []);
  f.buttons[0].props.onClick();
  await f.finish(Response.json({ error: "Unable to save." }, { status: 400 }));
  assert.equal(f.input.value, "Ask before packing");
  assert.equal(f.buttons[0].props.disabled, false);
  assert.equal(f.dirty, true);
});

test("stale or ambiguous changes keep the draft for comparison and never retry automatically", async () => {
  for (const response of [
    Response.json({ error: "Copy your draft and reload." }, { status: 409 }),
    Response.json({}, { status: 500 }),
    new Error("offline"),
    Response.redirect("https://example.test/sign-in", 303),
    new Response("<html>Sign in</html>"),
    noteReceipt("updated", { notesVersion: "a".repeat(64) }),
    noteReceipt("updated", { orderId: "other" }),
    noteReceipt(null),
  ]) {
    const f = noteFixture();
    f.type("Keep my draft");
    const add = f.buttons[0].props.onClick;
    add();
    await f.finish(response);
    assert.equal(f.input.value, "Keep my draft");
    assert.equal(f.input.readOnly, true);
    assert.equal(f.message, undefined);
    assert.equal(f.link.props.href, "/dashboard/sales/sample#seller-notes");
    assert.equal(f.link.props.target, "_blank");
    assert.equal(f.dirty, true);
    add();
    assert.equal(f.sent.length, 1);
  }
});

test("an explicitly aborted note save stays editable, with no automatic client replay", async () => {
  const f = noteFixture();
  f.type("Keep upright");
  f.buttons[0].props.onClick();
  await f.finish(Response.json({ error: "Try again.", code: "NOTES_BUSY" }, { status: 409 }));
  assert.equal(f.input.value, "Keep upright");
  assert.equal(f.dirty, true);
  assert.equal(f.sent.length, 1);
  assert.equal(f.buttons[0].props.disabled, false);
  f.buttons[0].props.onClick();
  assert.equal(f.sent[1].notesVersion, f.sent[0].notesVersion);
  await f.finish(noteReceipt("Existing packaging note\n\nKeep upright"));
  assert.equal(f.input.value, "");
});

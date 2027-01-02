import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("the crop preview fills the finished frame and saves clear areas as white", async t => {
  const size = { width: 900, height: 700 };
  // Mid-opening: the dialog is drawn at 97% while its layout size is final.
  const frame = {
    offsetWidth: 500, offsetHeight: 500,
    getBoundingClientRect: () => ({ width: 485, height: 485 }),
  };
  const refs = [{}, frame, { photo: true }];
  const states = ["blob:photo", size, 1, { x: 0, y: 0 }, null, false, null, true, 0];
  const calls = [];
  const canvas = {
    getContext: () => ({
      fillRect(...box) { calls.push(["fill", this.fillStyle, ...box]); },
      drawImage(_image, ...box) { calls.push(["draw", ...box.slice(4)]); },
    }),
    toBlob: (done, type) => done(new Blob(["jpeg"], { type })),
  };
  const before = globalThis.document;
  globalThis.document = { body: {}, createElement: () => canvas };
  t.after(() => { if (before === undefined) delete globalThis.document; else globalThis.document = before; });
  let saved;
  const { default: Crop } = loadWithStubs("src/components/ImageCropModal.tsx", {
    react: {
      ...React,
      useId: () => "crop", useEffect() {},
      useRef: () => ({ current: refs.shift() }),
      useState: () => [states.shift(), () => {}],
    },
    "react-dom": { createPortal: node => node },
  });
  const view = Crop({ file: {}, onCancel() {}, onConfirm: blob => { saved = blob; } });
  const all = node => Array.isArray(node) ? node.flatMap(all)
    : node?.props ? [node, ...all(node.props.children)] : [];
  const photo = all(view).find(node => node.type === "img");
  const scale = Number(photo.props.style.transform.match(/scale\(([\d.]+)\)/)[1]);
  assert.ok(size.height * scale >= frame.offsetHeight - 0.01, "no gap above or below the photo");
  await all(view).find(node => node.props.children === "Use this crop").props.onClick();
  assert.equal(saved.type, "image/jpeg");
  assert.deepEqual(calls, [["fill", "#fff", 0, 0, 700, 700], ["draw", 0, 0, 700, 700]]);
});

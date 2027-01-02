import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("only re-encoded uploads get a white background before drawing at the resized dimensions", async t => {
  const { shrinkLargeImageForRouteUpload: shrink } = loadWithStubs("src/hooks/useR2Upload.ts", {
    "@/lib/uploadRules": { IMAGE_UPLOAD_TYPES: ["image/png"], IMAGE_UPLOAD_ENDPOINTS: [] },
  });
  const calls = [];
  const context = {
    fillRect(...bounds) { calls.push(["fill", this.fillStyle, ...bounds]); },
    drawImage(_image, ...bounds) { calls.push(["draw", ...bounds]); },
  };
  const canvas = {
    getContext: () => context,
    toBlob: (callback, type) => callback(new Blob(["jpeg"], { type })),
  };
  for (const [name, value] of Object.entries({
    document: { createElement: () => canvas },
    Image: class { naturalWidth = 3200; naturalHeight = 1600; set src(_url) { this.onload(); } },
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else delete globalThis[name];
    });
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  const small = new File(["tiny"], "small.png", { type: "image/png" });
  assert.equal(await shrink(small), small);
  assert.deepEqual(calls, []);
  const large = new File([new Uint8Array(4194305)], "large.png", { type: "image/png" });
  assert.equal((await shrink(large)).type, "image/jpeg");
  assert.deepEqual(calls, [["fill", "#fff", 0, 0, 2000, 1000], ["draw", 0, 0, 2000, 1000]]);
});

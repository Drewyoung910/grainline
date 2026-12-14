import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFileSync(new URL(path, root), "utf8");

describe("shared search treatment", () => {
  it("gives blog search the same deliberate field and full-row result treatment", () => {
    const blog = source("src/components/BlogSearchBar.tsx");
    assert.match(blog, /field-shell [^"]*rounded-full border border-\[#2C1F1A\]\/16 bg-white|rounded-full border border-\[#2C1F1A\]\/16 bg-white[^"]*field-shell/);
    assert.doesNotMatch(blog, /focus-within:border/, "the shared field glow is the only focus edge");
    assert.match(blog, /rounded-lg bg-white\/95 p-1\.5/);
    assert.match(blog, /w-full rounded-xl px-3\.5 py-2\.5 text-left/);
    assert.doesNotMatch(blog, /group-focus-visible:ring-2/);
  });
});

import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const React = nodeRequire("react");
const { renderToStaticMarkup } = nodeRequire("react-dom/server");

// Runs the real SearchBar with only the Next.js router and images stubbed.
function loadSearchBar() {
  const cache = new Map();
  const stubs = {
    "next/navigation": {
      useRouter: () => ({ push() {} }),
      usePathname: () => "/browse",
      useSearchParams: () => new URLSearchParams(),
    },
    "@/components/MediaImage": { default: () => null },
  };
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const loaded = { exports: {} };
    cache.set(file, loaded);
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    });
    const localRequire = (name) => {
      if (stubs[name]) return stubs[name];
      if (!name.startsWith("@/") && !name.startsWith(".")) return nodeRequire(name);
      const base = name.startsWith("@/")
        ? path.resolve("src", name.slice(2))
        : path.resolve(path.dirname(file), name);
      const match = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.tsx`, `${base}/index.ts`]
        .find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
      assert.ok(match, `could not resolve ${name}`);
      return load(match);
    };
    new Function("require", "module", "exports", outputText)(localRequire, loaded, loaded.exports);
    return loaded.exports;
  }
  return load(path.resolve("src/components/SearchBar.tsx")).default;
}

function renderedValue(props) {
  const html = renderToStaticMarkup(React.createElement(loadSearchBar(), props));
  return /<input[^>]*\svalue="([^"]*)"/.exec(html)?.[1];
}

test("the phone search starts with the page's query, so learning it later can't close the panel", () => {
  const previous = globalThis.window;
  globalThis.window = { location: { pathname: "/browse", search: "?q=walnut&category=FURNITURE" } };
  try {
    assert.equal(renderedValue({ autoFocus: true }), "walnut");
    // The desktop box is in the server HTML, which has no query string, so its
    // first browser render has to match that and learn the query afterwards.
    assert.equal(renderedValue({}), "");
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test("the phone search still renders where there is no window", () => {
  assert.equal(renderedValue({ autoFocus: true }), "");
});

test("a phone search mounting for Browse never starts with another route's query", () => {
  const previous = globalThis.window;
  globalThis.window = { location: new URL("https://grainline.test/messages?q=inbox+words") };
  try {
    assert.equal(renderedValue({ autoFocus: true }), "");
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

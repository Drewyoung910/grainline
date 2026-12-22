import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const source = (path) => readFileSync(path, "utf8");
const Link = ({ href, children, ...props }) => React.createElement("a", { href, ...props }, children);

for (const [path, fallbackHref, expectedCopy] of [
  ["src/app/browse/error.tsx", "/", "We couldn’t load these results"],
  ["src/app/listing/[id]/error.tsx", "/browse", "We couldn’t load this listing"],
]) {
  test(`${path} keeps production recovery copy independent of internal exception text`, () => {
    const Boundary = loadWithStubs(path, {
      "next/link": { default: Link },
      "@sentry/nextjs": { captureException() {} },
    }).default;
    const markup = renderToStaticMarkup(React.createElement(Boundary, {
      error: Object.assign(new Error("Can't reach database at private-host.example"), { digest: "opaque-ref" }),
      reset() {},
      retry() {},
    }));

    assert.match(markup, new RegExp(expectedCopy));
    assert.match(markup, new RegExp(`href="${fallbackHref}"`));
    assert.match(markup, /Reference: opaque-ref/);
    assert.doesNotMatch(markup, /private-host|database/);

    const text = source(path);
    assert.match(text, /retry \? retry\(\) : reset\(\)/);
    assert.doesNotMatch(text, /isDbDown|includes\("Can't reach database"\)/);
  });
}

test("listing loading state exposes busy semantics without announcing decorative skeletons", () => {
  const loading = source("src/app/listing/[id]/loading.tsx");
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /aria-label="Loading listing"/);
  assert.match(loading, /aria-hidden="true"/);
});

test("map fallback remains usable when its fixed-height host has long content", () => {
  const fallback = source("src/components/MapFallback.tsx");
  assert.match(fallback, /overflow-y-auto/);
  assert.match(fallback, /\bshrink-0\b/);
  assert.match(fallback, /\[overflow-wrap:anywhere\]/);
});

test("small disclosure and badge copy match their actual interaction and metric", () => {
  const description = source("src/components/DescriptionExpander.tsx");
  assert.match(description, /min-h-11/);
  assert.match(description, /underline-offset-4/);

  const guild = source("src/components/GuildBadge.tsx");
  assert.match(guild, /a high reply rate/);
  assert.doesNotMatch(guild, /quick replies/);
});

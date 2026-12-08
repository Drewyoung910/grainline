import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

test("offline recovery names its actual Home destination instead of promising to retry the requested page", () => {
  const root = process.env.SHOP_SECTION_NAV_SOURCE_ROOT ?? process.cwd();
  const OfflinePage = loadWithStubs(resolve(root, "src/app/offline/page.tsx"), { "next/link": { default: "a" } }).default;
  const html = renderToStaticMarkup(OfflinePage());
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
  assert.equal(links.length, 1);
  assert.equal(links[0][1], "/");
  assert.equal(links[0][2].trim(), "Go home");
  assert.match(html, /offline/); assert.match(html, /Check your connection/);
});

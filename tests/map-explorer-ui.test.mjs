import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const explorer = readFileSync("src/components/MakersMapExplorer.tsx", "utf8");

test("the shop row returns to its first card after the new order has rendered", () => {
  assert.match(explorer, /useLayoutEffect\(\(\) => \{\s*listRef\.current\?\.scrollTo\(\{ top: 0, left: 0, behavior: "instant" \}\);\s*updateFade\(\);\s*\}, \[visibleIds, updateFade\]\)/);
  const callback = explorer.slice(explorer.indexOf("const onVisiblePointsChange"), explorer.indexOf("React.useLayoutEffect"));
  assert.doesNotMatch(callback, /scrollTo\(/);
});

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const BASELINE_TESTS = [
  "tests/categories.test.mjs",
  "tests/client-async-guardrails.test.mjs",
  "tests/header-favorite-cart-review-regressions.test.mjs",
  "tests/header-filters-global-css-fixes.test.mjs",
  "tests/post-launch-ui-followups.test.mjs",
  "tests/prelaunch-ui-correctness.test.mjs",
];

export function changedPaths(base, head) {
  if (!base || !head) throw new Error("Both --base and --head are required");
  return execFileSync("git", ["diff", "--name-only", "-z", `${base}...${head}`])
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
}

function sourceReferences(sourcePath) {
  const withoutExtension = sourcePath.replace(/\.(?:css|ts|tsx)$/u, "");
  const alias = withoutExtension.startsWith("src/")
    ? `@/${withoutExtension.slice("src/".length)}`
    : withoutExtension;
  return [sourcePath, withoutExtension, alias];
}

export function selectFastTests(paths, root = process.cwd()) {
  const testsDirectory = path.join(root, "tests");
  const testPaths = readdirSync(testsDirectory)
    .filter(name => name.endsWith(".test.mjs"))
    .map(name => `tests/${name}`);
  const selected = new Set(BASELINE_TESTS.filter(testPath => existsSync(path.join(root, testPath))));

  for (const changedPath of paths) {
    if (changedPath.startsWith("tests/") && changedPath.endsWith(".test.mjs")) {
      selected.add(changedPath);
    }
  }

  const references = paths
    .filter(changedPath => changedPath.startsWith("src/"))
    .flatMap(sourceReferences);
  if (references.length > 0) {
    for (const testPath of testPaths) {
      const source = readFileSync(path.join(root, testPath), "utf8");
      if (references.some(reference => source.includes(reference))) selected.add(testPath);
    }
  }

  return [...selected].sort();
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = changedPaths(argument("--base"), argument("--head"));
  const tests = selectFastTests(paths);
  if (tests.length === 0) throw new Error("Fast CI selected no tests");
  console.log(JSON.stringify({ changedPaths: paths, selectedTests: tests }, null, 2));
  const result = spawnSync(
    process.execPath,
    [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--experimental-strip-types",
      "--test",
      "--test-concurrency=1",
      ...tests,
    ],
    { stdio: "inherit", env: process.env },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

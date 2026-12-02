import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const LOW_RISK_ROUTE_ROOTS = new Set([
  "about",
  "accessibility",
  "become-a-maker",
  "blog",
  "browse",
  "help",
  "legal",
  "listing",
  "makers",
  "map",
  "not-available",
  "offline",
  "privacy",
  "security",
  "seller-handbook",
  "sellers",
  "tag",
  "terms",
  "why-grainline",
  "why-sell-on-grainline",
]);

const LOW_RISK_TEST_NAME =
  /(?:accessibility|account-management|browse|categories|client-async-guardrails|filter|header|listing-edit-action|listing-package-input|responsive|ui|visual)/u;

const LOW_RISK_APP_COMPONENT =
  /^src\/app\/(?:account\/(?:following|saved)|dashboard\/listings)(?:\/.*)?\.(?:ts|tsx)$/u;

const LOW_RISK_PURE_LIB = new Set([
  "src/lib/categories.ts",
  "src/lib/listingPackageInput.ts",
]);

function isPresentationRoute(path) {
  const match = path.match(
    /^src\/app\/([^/]+)\/(?:.*\/)?(?:error|layout|loading|not-found|page)\.tsx$/u,
  );
  return match !== null && LOW_RISK_ROUTE_ROOTS.has(match[1]);
}

export function isLowRiskCiPath(path) {
  if (/^(?:[^/]+\.md|docs\/.*\.md)$/u.test(path)) return true;
  if (/^public\/.*\.(?:avif|gif|ico|jpe?g|json|png|svg|txt|webmanifest|webp)$/u.test(path)) {
    return true;
  }
  if (/^src\/.*\.css$/u.test(path)) return true;
  if (/^src\/components\/(?!admin\/).+\.(?:ts|tsx)$/u.test(path)) return true;
  if (/^src\/app\/(?!admin\/|api\/).+\/_components\/.+\.(?:ts|tsx)$/u.test(path)) {
    return true;
  }
  if (LOW_RISK_APP_COMPONENT.test(path)) return true;
  if (LOW_RISK_PURE_LIB.has(path)) return true;
  if (isPresentationRoute(path)) return true;
  if (/^tests\/[^/]+\.test\.mjs$/u.test(path)) {
    return LOW_RISK_TEST_NAME.test(path);
  }
  return false;
}

export function classifyCiPaths(paths, eventName = "pull_request") {
  if (eventName !== "pull_request") {
    return { runFullChain: true, reason: "non_pull_request", blockedPaths: [] };
  }
  if (paths.length === 0) {
    return { runFullChain: true, reason: "empty_diff", blockedPaths: [] };
  }
  const blockedPaths = paths.filter(path => !isLowRiskCiPath(path));
  return {
    runFullChain: blockedPaths.length > 0,
    reason: blockedPaths.length > 0 ? "sensitive_or_unknown_path" : "low_risk_ui_only",
    blockedPaths,
  };
}

export function changedPaths(base, head) {
  if (!base || !head) throw new Error("Both --base and --head are required");
  const output = execFileSync("git", ["diff", "--name-only", "-z", `${base}...${head}`]);
  return output.toString("utf8").split("\0").filter(Boolean);
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const eventName = argument("--event") ?? process.env.GITHUB_EVENT_NAME ?? "pull_request";
  const paths = eventName === "pull_request"
    ? changedPaths(argument("--base"), argument("--head"))
    : [];
  const result = classifyCiPaths(paths, eventName);
  console.error(JSON.stringify({ ...result, changedCount: paths.length }));
  process.stdout.write(`run_full_chain=${result.runFullChain}\n`);
  process.stdout.write(`reason=${result.reason}\n`);
}

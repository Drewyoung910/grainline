import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import yaml from "js-yaml";

const workflowDirectory = ".github/workflows";
const reviewedPins = new Map([
  ["actions/github-script", "ed597411d8f924073f98dfc5c65a23a2325f34cd"],
  ["actions/upload-artifact", "043fb46d1a93c77aae656e7c1c64a875d1fc6a0a"],
]);

function findReviewedActionUses(value, matches = []) {
  if (Array.isArray(value)) {
    for (const item of value) findReviewedActionUses(item, matches);
    return matches;
  }
  if (value === null || typeof value !== "object") return matches;

  for (const [key, item] of Object.entries(value)) {
    if (key === "uses" && typeof item === "string") {
      for (const action of reviewedPins.keys()) {
        const prefix = `${action}@`;
        if (item.startsWith(prefix)) {
          matches.push({ action, reference: item.slice(prefix.length) });
        }
      }
    }
    findReviewedActionUses(item, matches);
  }
  return matches;
}

test("the workflow parser includes quoted action references", () => {
  const parsed = yaml.load(`
jobs:
  quoted:
    steps:
      - uses: "actions/github-script@unreviewed-script-pin"
      - uses: 'actions/upload-artifact@unreviewed-artifact-pin'
`);
  assert.deepEqual(findReviewedActionUses(parsed), [
    { action: "actions/github-script", reference: "unreviewed-script-pin" },
    {
      action: "actions/upload-artifact",
      reference: "unreviewed-artifact-pin",
    },
  ]);
});

test("every GitHub Script and artifact upload uses the reviewed Node 24 pin", () => {
  const counts = new Map([...reviewedPins.keys()].map((action) => [action, 0]));
  const workflowFiles = readdirSync(workflowDirectory)
    .filter((name) => /\.ya?ml$/u.test(name))
    .sort();

  for (const name of workflowFiles) {
    const source = readFileSync(join(workflowDirectory, name), "utf8");
    const parsed = yaml.load(source);
    for (const { action, reference } of findReviewedActionUses(parsed)) {
      const pin = reviewedPins.get(action);
      counts.set(action, counts.get(action) + 1);
      assert.equal(reference, pin, `${name} must pin ${action} to ${pin}`);
    }
  }

  for (const [action, count] of counts) {
    assert.ok(count > 0, `expected at least one ${action} use`);
  }
});

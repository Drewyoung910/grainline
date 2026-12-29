import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { caseSources, HELD, TARGET } from "./pending-order-case-ledger.mjs";

// Stage exactly the installed sources for the first grant audit. Only the
// pending Case is returned before deploy. Cleanup can run after a partial move.
export function stageCase(command, state, temp, root = process.cwd()) {
  const holding = join(temp, "pending-order-case-held");
  const original = name => join(root, "prisma", "migrations", name);
  const held = name => join(holding, name);
  function restore(name) {
    assert.ok(!existsSync(original(name)));
    renameSync(held(name), original(name));
  }
  if (command === "restore") {
    for (const name of [...HELD, TARGET]) if (existsSync(held(name))) restore(name);
    caseSources(root);
    return;
  }
  if (command === "target") {
    assert.equal(state, "pending");
    const sql = join(held(TARGET), "migration.sql");
    assert.ok(lstatSync(held(TARGET)).isDirectory() && lstatSync(sql).isFile(), "Case source changed");
    assert.equal(createHash("sha256").update(readFileSync(sql)).digest("hex"),
      "237c2dfc2aeaaf9cb50e243e47cd0eef6628bca27f974ba0f4eba275ce1662ee", "Case source changed");
    restore(TARGET);
    return;
  }
  assert.equal(command, "stage");
  assert.ok(state === "pending" || state === "applied");
  caseSources(root);
  mkdirSync(holding, { mode: 0o700 });
  for (const name of state === "pending" ? [...HELD, TARGET] : HELD) {
    renameSync(original(name), held(name));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  stageCase(process.argv[2], process.env.STATE, process.env.RUNNER_TEMP);
}

// Staging does not decide whether a database may be changed.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { HELD } from "./pending-order-case-ledger.mjs";
import { checkedPrefix, successor } from "./support-export-posture.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const lock = "migration_lock.toml";
const lockHash = "99836963713b4f5b269ad49af0ed3d7b0b2e336115c2f92dc9ac683d139d0900";

function read(dir, main) {
  assert.equal(realpathSync(dir), dir);
  assert.ok(lstatSync(dir).isDirectory());
  if (main) {
    assert.ok(lstatSync(join(dir, lock)).isFile());
    assert.equal(sha(readFileSync(join(dir, lock))), lockHash);
  }
  const rows = [];
  for (const name of readdirSync(dir)) {
    if (main && name === lock) continue;
    const sub = join(dir, name);
    assert.ok(lstatSync(sub).isDirectory());
    assert.deepEqual(readdirSync(sub), ["migration.sql"]);
    const sql = join(sub, "migration.sql");
    assert.ok(lstatSync(sql).isFile());
    rows.push([name, sha(readFileSync(sql))]);
  }
  return rows;
}

export function supportExportSources(root = process.cwd()) {
  const sources = new Map(
    read(resolve(root, "prisma/migrations"), true).sort(([a], [b]) => a.localeCompare(b, "en")),
  );
  checkedPrefix(sources);
  return sources;
}

export function supportExportStage(command, root, temp) {
  const source = resolve(root, "prisma/migrations");
  const held = resolve(temp, "support-export");
  assert.ok(!held.startsWith(resolve(root) + sep));
  assert.ok(!source.startsWith(held + sep));
  assert.equal(realpathSync(temp), resolve(temp));
  const pending = [...HELD, successor];
  function check(expected) {
    const visible = read(source, true);
    const hidden = read(held, false);
    const sources = new Map([...visible, ...hidden].sort(([a], [b]) => a.localeCompare(b, "en")));
    assert.equal(visible.length + hidden.length, 483);
    checkedPrefix(sources);
    const names = hidden.map(([n]) => n).sort();
    if (expected) assert.deepEqual(names, expected);
    else assert.ok(names.every((n) => pending.includes(n)));
    return { names, sources };
  }
  function move(from, to, name) {
    assert.ok(pending.includes(name) && !readdirSync(to).includes(name));
    renameSync(join(from, name), join(to, name));
  }
  if (command === "verify") return check(HELD).sources;
  if (command === "stage") {
    mkdirSync(held, { mode: 0o700 });
    check([]);
    for (const name of pending) move(source, held, name);
    return check(pending).sources;
  }
  if (command === "target") {
    check(pending);
    move(held, source, successor);
    return check(HELD).sources;
  }
  assert.equal(command, "restore");
  // Also recover a partial move. Never accept an unrelated withheld file.
  for (const name of check(null).names) move(held, source, name);
  return check([]).sources;
}

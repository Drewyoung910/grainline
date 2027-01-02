// Only source visibility changes here. The installed ledger is checked separately.
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { sha256 } from "../tools/database-full-chain/scenarios/migration-chain.mjs";
import { HELD } from "./pending-order-case-ledger.mjs";
import { checkedPrefix } from "./staff-ticket-posture.mjs";
import { lookupName, lookupChecksum } from "./refund-lookup-posture.mjs";

const lock = "migration_lock.toml";
const lockHash = "99836963713b4f5b269ad49af0ed3d7b0b2e336115c2f92dc9ac683d139d0900";
const pending = [...HELD, lookupName].sort();

function hash(file) {
  assert.ok(lstatSync(file).isFile());
  return sha256(readFileSync(file));
}

function files(dir, main) {
  assert.equal(realpathSync(dir), dir);
  if (main) assert.equal(hash(join(dir, lock)), lockHash);
  return readdirSync(dir).filter((name) => !main || name !== lock).map((name) => {
    const sub = join(dir, name);
    assert.ok(lstatSync(sub).isDirectory());
    assert.deepEqual(readdirSync(sub), ["migration.sql"]);
    return [name, hash(join(sub, "migration.sql"))];
  });
}

function manifest(rows) {
  assert.equal(rows.length, 485);
  const ordered = rows.sort(([a], [b]) => a.localeCompare(b, "en"));
  assert.deepEqual(ordered.at(-1), [lookupName, lookupChecksum]);
  checkedPrefix(new Map(ordered.slice(0, -1)));
  return new Map(ordered);
}

export function lookupSources(root = process.cwd()) {
  return manifest(files(resolve(root, "prisma/migrations"), true));
}

export function stageLookup(command, root, temp) {
  const source = resolve(root, "prisma/migrations");
  const held = resolve(temp, "refund-lookup");
  assert.equal(realpathSync(temp), resolve(temp));
  assert.ok(!held.startsWith(resolve(root) + sep) && !resolve(root).startsWith(held + sep));
  assert.notEqual(held, resolve(root));

  function check(expected) {
    const hidden = files(held, false);
    const names = hidden.map(([n]) => n).sort();
    if (expected) assert.deepEqual(names, expected);
    else assert.ok(names.every((name) => pending.includes(name)));
    return { names, sources: manifest([...files(source, true), ...hidden]) };
  }
  function move(from, to, name) {
    assert.ok(pending.includes(name) && !readdirSync(to).includes(name));
    renameSync(join(from, name), join(to, name));
  }
  if (command === "stage") {
    mkdirSync(held, { mode: 0o700 });
    check([]);
    for (const name of pending) move(source, held, name);
    return check(pending).sources;
  }
  if (command === "target") {
    check(pending);
    move(held, source, lookupName);
    return check(HELD).sources;
  }
  if (command === "verify") return check(HELD).sources;
  assert.equal(command, "restore");
  for (const name of check(null).names) move(held, source, name);
  return check([]).sources;
}

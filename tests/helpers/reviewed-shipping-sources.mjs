import assert from "node:assert/strict";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { listMigrationArtifacts, sha256 } from "../../tools/database-full-chain/scenarios/migration-chain.mjs";

// Only synthetic historical test workspaces may strip these exact successors.
export const shippingMigrations = Object.freeze([
  "20261231100000_prepare_order_label_dispatch_journal",
  "20261231110000_prepare_order_label_quote_snapshot",
]);
const manifests = [
  "165080222c0c43680ad83f0e05e9b576fe2f2ed355c2628c0efce6204e9d4da7",
  "7a73e13423e439da119abc0a15fa27eeb0e8ef7e588623dcded728389560ae89",
  "0ceeb814c4faab95d7519ec021e78f1405957c8f76a4b37d6f58d8a851f62ac4",
];

export function reviewedRefundSources(all) {
  assert.equal(all.length, 478);
  const before = all.slice(0, -shippingMigrations.length);
  assert.deepEqual(all.slice(before.length).map(m => m.name), shippingMigrations);
  for (const [index, expected] of manifests.entries()) {
    const artifacts = all.slice(0, before.length + index);
    const source = artifacts.map(m => `${m.name} ${m.checksum}\n`).join("");
    assert.equal(sha256(source), expected);
  }
  return before;
}

export function isolateShippingFixtures(root) {
  reviewedRefundSources(listMigrationArtifacts(root));
  for (const name of shippingMigrations) {
    renameSync(join(root, "prisma", "migrations", name), join(root, name));
  }
}

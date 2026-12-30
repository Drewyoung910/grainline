import assert from "node:assert/strict";
import { sha256 } from "../../tools/database-full-chain/scenarios/migration-chain.mjs";

export const refundHistoryMigration = "20261230123000_prepare_order_refund_history_readers";

// Historical release readers still require their original exact source sets.
export const providerMigration = "20261230130000_separate_provider_deletion_requests";
export function reviewedRefundSources(all) {
  assert.equal(all.length, 477);
  assert.equal(all.at(-1).name, providerMigration);
  assert.equal(all.at(-1).checksum, "031401e7d445eaae448f6755ccab15e34be47e089754080e0a3a91b00d88b3ac");
  const manifest = all.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(manifest), "eb5d39f01e1e9a465ddb29883b2b474af7f7c1f70cb4d83360cce5503bd6ea0c");
  return all.slice(0, -1);
}

export function reviewedShopSources(current) {
  const all = reviewedRefundSources(current);
  assert.equal(all.length, 476);
  assert.equal(all.at(-1).name, refundHistoryMigration);
  assert.equal(all.at(-1).checksum, "8e4259365df668b2597974886aa917512867798790db047e58cf6144456e7dde");
  const manifest = all.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(manifest), "165080222c0c43680ad83f0e05e9b576fe2f2ed355c2628c0efce6204e9d4da7");
  return all.slice(0, -1);
}

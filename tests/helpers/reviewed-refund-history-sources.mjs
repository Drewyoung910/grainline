import { reviewedRefundSources, reviewedShippingSources } from "./reviewed-shipping-sources.mjs";
import assert from "node:assert/strict";
import { sha256 } from "../../tools/database-full-chain/scenarios/migration-chain.mjs";

export const refundHistoryMigration = "20261230123000_prepare_order_refund_history_readers";

// Historical release readers still require their original exact source sets.
export function reviewedShopSources(current) {
  const all = reviewedRefundSources(reviewedShippingSources(current));
  assert.equal(all.length, 476);
  assert.equal(all.at(-1).name, refundHistoryMigration);
  assert.equal(all.at(-1).checksum, "8e4259365df668b2597974886aa917512867798790db047e58cf6144456e7dde");
  const manifest = all.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(manifest), "165080222c0c43680ad83f0e05e9b576fe2f2ed355c2628c0efce6204e9d4da7");
  return all.slice(0, -1);
}

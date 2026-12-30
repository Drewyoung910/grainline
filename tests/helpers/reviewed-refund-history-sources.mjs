import assert from "node:assert/strict";
import { sha256 } from "../../tools/database-full-chain/scenarios/migration-chain.mjs";

export const refundHistoryMigration = "20261230123000_prepare_order_refund_history_readers";

// Historical release readers still require their original exact source sets.
export function reviewedShopSources(all) {
  assert.equal(all.length, 476);
  assert.equal(all.at(-1).name, refundHistoryMigration);
  assert.equal(all.at(-1).checksum, "18408eff3fd6b246545e3052eb07b46eb987cd4254b9f467aa8b5f431e84b2c4");
  const manifest = all.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(manifest), "a8539b49707f028ca85a956931786edac92df669ff651ecc4ff281148c4c66ca");
  return all.slice(0, -1);
}

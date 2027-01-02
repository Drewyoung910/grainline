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

export const featuredMigration = "20261231113000_retain_featured_listing_choices";

export const mailMigration = "20261231114500_correct_direct_message_email_recipient_throttle";

export const preferenceMigration = "20261231115000_prepare_review_reply_preferences";

export const noticeMigration = "20261231115100_enable_review_reply_notice";

export const supportExportMigration = "20261231115200_isolate_internal_support_exports";

export const staffTicketMigration = "20261231115300_read_staff_support_ticket";

// Validate the entire current checkout before exposing any historical prefix.
export const refundLookupMigration = "20261231115400_shortcut_empty_refund_history";
export function reviewedStaffTicketSources(all) {
  assert.equal(all.length, 485);
  const next = all.at(-1);
  assert.equal(next.name, refundLookupMigration);
  assert.equal(next.checksum, "f3b7255dd16bfef52c409328eefacf0e8941302028f42eacd68bd3757f0e2ac7");
  assert.equal(sha256(next.sql), next.checksum);
  const inventory = all.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(inventory), "2d6711e2fb0cf359de6619f47616861016696bdff2b38da88270893af3db5806");
  return all.slice(0, -1);
}

export function reviewedSupportExportSources(allSources) {
  const checkoutSources = reviewedStaffTicketSources(allSources);
  assert.equal(checkoutSources.length, 484);
  const staff = checkoutSources.at(-1);
  assert.equal(staff.name, staffTicketMigration);
  assert.equal(staff.checksum, "8b049fb37c1be8a17ede5ea5d38c98d89874cceb9c58eb5dae05ff1b447a6f5c");
  assert.equal(sha256(staff.sql), staff.checksum);
  const staffManifest = checkoutSources.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(staffManifest), "ca3a5fe8269168a23b3d915b93f51b2dd224fbd71ea0cd6af93d0f67ee8924fe");

  const completeSources = checkoutSources.slice(0, -1);
  assert.equal(completeSources.length, 483);
  const reader = completeSources.at(-1);
  assert.equal(reader.name, supportExportMigration);
  assert.equal(reader.checksum, "549901a5ee5dabee02c9db6b5a50b78f6c30a8cadbf7b6194810e13f965ff048");
  assert.equal(sha256(reader.sql), reader.checksum);
  const catalog = completeSources.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(catalog), "c62e82bfe803be16d101235519d28ea40be7366594132c1746add1fe1bbc822f");

  const sources = completeSources.slice(0, -1);
  assert.equal(sources.length, 482);
  const notice = sources.at(-1);
  assert.equal(notice.name, noticeMigration);
  assert.equal(notice.checksum, "d66d601bd17c814436a1c9a4fe84e2a1fa039ab89370a55d1b1af053efa2afc2");
  assert.equal(sha256(notice.sql), notice.checksum);
  const full = sources.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(full), "29cf88f4f2f4511dac8c4bf2b9dc1b84b8d876e2b8cc8c5b7bb2836a038bf82e");

  const files = sources.slice(0, -1);
  assert.equal(files.length, 481);
  const preference = files.at(-1);
  assert.equal(preference.name, preferenceMigration);
  assert.equal(preference.checksum, "45d67981c486783fd16fd97f83d29bdf4a1d0d79b408db9cdc901d1d9e837ef0");
  assert.equal(sha256(preference.sql), preference.checksum);
  const checkout = files.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(checkout), "7f3635027cdfdf932fd5b9d51b32f13393c98d7edad41581c212a3dd795d73d0");

  const all = files.slice(0, -1);
  assert.equal(all.length, 480);
  const mail = all.at(-1);
  assert.equal(mail.name, mailMigration);
  assert.equal(mail.checksum, "3713eb53e4ef8c2cc4e97f21fa6caca0b9490b6a126c12e3088820556bb21c5e");
  assert.equal(sha256(mail.sql), mail.checksum);
  const complete = all.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(complete), "612ffea58a4d972a3a0810ccfb961c28f6a530f0635c5fc9f3e634cc063f817f");

  const current = all.slice(0, -1);
  assert.equal(current.length, 479);
  assert.equal(current.at(-1).name, featuredMigration);
  assert.equal(current.at(-1).checksum, "105cadca93e48fd2a5f4ad2de4b79f0b5bc96c40787e840713390b6de06b06c6");
  const manifest = current.map(m => `${m.name} ${m.checksum}\n`).join("");
  assert.equal(sha256(manifest), "a6c247a632909cc40b3f702cbeffb3b1c6e89a6358d6ca5b913efbbe8b716fc0");
  for (const { sql, checksum } of current) assert.equal(sha256(sql), checksum);
  return completeSources;
}

export function reviewedNoticeSources(all) {
  return reviewedSupportExportSources(all).slice(0, -1);
}

export function reviewedPreferenceSources(current) {
  return reviewedNoticeSources(current).slice(0, -1);
}

export function reviewedMailSources(sources) {
  return reviewedPreferenceSources(sources).slice(0, -1);
}

export function reviewedFeaturedSources(files) {
  return reviewedMailSources(files).slice(0, -1);
}

export function reviewedShippingSources(all) {
  const shipping = reviewedFeaturedSources(all).slice(0, -1);
  reviewedRefundSources(shipping);
  return shipping;
}

export function reviewedSuccessors(migrationRoot) {
  reviewedShippingSources(listMigrationArtifacts(process.cwd(), { migrationRoot }));
  return [...shippingMigrations, featuredMigration, mailMigration, preferenceMigration, noticeMigration, supportExportMigration, staffTicketMigration, refundLookupMigration];
}

export function isolateShippingFixtures(root) {
  for (const name of reviewedSuccessors(join(root, "prisma", "migrations"))) {
    renameSync(join(root, "prisma", "migrations", name), join(root, name));
  }
}

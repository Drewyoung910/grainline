import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";
import * as batch from "../src/lib/cronBatchState.ts";
import * as metrics from "../src/lib/metricsState.ts";
import * as statuses from "../src/lib/httpStatus.ts";
import { cronRunPartialIssueSummary } from "../src/lib/cronRunPartialIssues.ts";

async function check(job, scenarios) {
  const monthly = job === "guild-metrics";
  const sellers = Object.keys(scenarios).map(id => ({ id }));
  const notices = [], lookups = [], sends = [], alerts = [], decisions = [];
  let saved;
  const apply = id => {
    decisions.push(id);
    const { action } = scenarios[id];
    if (action === "failed") throw new Error("decision failed");
    return { action, sellerUserId: id, auditId: "audit-" + id,
      applied: action === "MEMBER_REVOKED", reason: "synthetic" };
  };
  const { GET } = loadWithStubs("src/app/api/cron/" + job + "/route.ts", {
    "next/server": { NextResponse: Response },
    "@sentry/nextjs": { captureException: (_, { tags }) => alerts.push(tags) },
    "@/lib/cronAuth": { verifyCronRequest: () => true },
    "@/lib/cronMonitor": { withSentryCronMonitor: (_, __, run) => run() },
    "@/lib/cronRun": {
      beginCronRun: () => ({ acquired: true }),
      completeCronRun: (_, result) => { saved = result; },
      failCronRun: (_, error) => { throw error; },
    },
    "@/lib/httpStatus": statuses,
    "@/lib/cronBatchState": batch,
    "@/lib/db": { prisma: { $executeRaw: async () => 0 } },
    "@/lib/metrics": { ...metrics, calculateSellerMetrics: async () => ({
      ...metrics.GUILD_MASTER_REQUIREMENTS, reviewCount: 24, calculatedAt: new Date(),
    }) },
    "@/lib/sellerGuildPrivateAccess": {
      sellerGuildMemberCronBatch: () => sellers,
      sellerGuildMetricsCronBatch: () => sellers,
      applySellerGuildMemberRevocation: apply,
      applySellerGuildMetrics: ({ sellerProfileId }) => apply(sellerProfileId),
    },
    "@/lib/notifications": { createNotification: ({ userId }) => { notices.push(userId); } },
    "@/lib/notificationSources": { NOTIFICATION_SOURCE_TYPES: { GUILD_SYSTEM_ACTION: "guild_system_action" } },
    "@/lib/userEmailDeliveryAccess": { userEmailDeliveryRecipient: async (_, { userId, preferenceKey }) => {
      lookups.push([userId, preferenceKey]);
      const { mail } = scenarios[userId];
      if (mail === "lookup") throw new Error("lookup unavailable");
      return mail === "off" ? null : { name: userId, email: "example@example.invalid" };
    } },
    "@/lib/email": Object.fromEntries(
      ["sendGuildMemberRevokedEmail", "sendGuildMasterWarningEmail", "sendGuildMasterRevokedEmail"].map(method =>
        [method, async ({ seller }) => {
          sends.push(seller.displayName);
          if (scenarios[seller.displayName].mail === "send") throw new Error("send failed");
        }]),
    ),
  });
  const response = await GET(new Request("https://example.test/api/cron/" + job));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), saved);
  assert.deepEqual(decisions.sort(), sellers.map(s => s.id).sort());
  assert.doesNotMatch(JSON.stringify(saved), /private|audit-|lookup unavailable|example@/);
  const source = monthly ? "cron_guild_metrics" : "cron_guild_member_check";
  const report = cronRunPartialIssueSummary(saved, job);
  return { saved, report, source, notices, lookups, sends, alerts };
}

for (const [job, action, field] of [
  ["guild-member-check", "MEMBER_REVOKED", "revokedMember"],
  ["guild-metrics", "MASTER_WARNED", "warned"],
  ["guild-metrics", "MASTER_REVOKED", "revokedMaster"],
]) {
  test(action + " is counted after a recipient lookup failure, with exactly one partial issue", async () => {
    const { saved, report, source, notices, lookups, sends, alerts } = await check(job, {
      private1: { action, mail: "lookup" },
    });
    assert.equal(saved[field], 1);
    if (job === "guild-metrics") assert.equal(saved.processed, 1);
    assert.equal(saved.failed, 1);
    assert.equal(saved.recipientLookupFailed, 1);
    assert.deepEqual(report, { count: 1, keys: ["failed"] });
    assert.deepEqual(notices, ["private1"]);
    assert.deepEqual(lookups, [["private1", "EMAIL_VERIFICATION_REJECTED"]]);
    assert.deepEqual(sends, []);
    assert.deepEqual(alerts.map(x => x.source), [source]);
  });
}

test("mixed Guild decisions preserve failed decisions, optional mail and independent counts", async () => {
  const { saved, report, notices, lookups, sends, alerts } = await check("guild-metrics", {
    private1: { action: "MASTER_WARNED", mail: "lookup" },
    private2: { action: "MASTER_REVOKED", mail: "lookup" },
    private3: { action: "failed" },
    private4: { action: "MASTER_WARNED", mail: "off" },
    private5: { action: "MASTER_REVOKED", mail: "send" },
    private6: { action: "MASTER_CONTINUED" },
    private7: { action: "MASTER_WARNED" },
  });
  assert.equal(saved.failed, 3);
  assert.equal(saved.recipientLookupFailed, 2);
  assert.equal(report.count, 3);
  assert.equal(saved.processed, 6);
  assert.equal(saved.warned, 3);
  assert.equal(saved.revokedMaster, 2);
  assert.deepEqual(notices.sort(), ["private1", "private2", "private4", "private5", "private7"]);
  assert.deepEqual(lookups.map(([id]) => id).sort(), notices);
  assert.deepEqual(sends.sort(), ["private5", "private7"]);
  assert.equal(alerts.length, 4);
});

test("opt-outs and a skipped Member revocation retain the ordinary summary", async () => {
  const { saved, report, sends, alerts } = await check("guild-member-check", {
    private1: { action: "MEMBER_REVOKED", mail: "off" },
    private2: { action: "NOOP" },
  });
  assert.deepEqual(saved, { revokedMember: 1, failed: 0 });
  assert.equal(report.count, 0);
  assert.deepEqual(sends, []);
  assert.deepEqual(alerts, []);
});

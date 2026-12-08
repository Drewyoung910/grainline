import assert from "node:assert/strict";
import { test } from "node:test";

const { formatInboxTime } = await import("../src/lib/inboxTime.ts");

test("inbox time stamps count calendar days across a daylight-saving change", () => {
  const zone = "America/Chicago";
  // 00:30 CDT on March 9, 2026, the day after clocks sprang forward.
  const now = new Date("2026-03-09T05:30:00Z");
  // Noon CDT on March 8: the previous calendar day.
  assert.equal(formatInboxTime(new Date("2026-03-08T17:00:00Z"), zone, now), "Yesterday");
  // 23:45 CST on March 7: two calendar days back.
  assert.equal(formatInboxTime(new Date("2026-03-08T05:45:00Z"), zone, now), "Sat");
  // Earlier the same day.
  assert.equal(formatInboxTime(new Date("2026-03-09T05:10:00Z"), zone, now), "12:10 AM");
});

test("inbox time stamps use a weekday within the week, then a date", () => {
  const zone = "UTC";
  const now = new Date("2026-12-07T12:00:00Z");
  assert.equal(formatInboxTime(new Date("2026-12-01T09:00:00Z"), zone, now), "Tue");
  assert.equal(formatInboxTime(new Date("2026-11-30T09:00:00Z"), zone, now), "Nov 30");
  assert.equal(formatInboxTime(new Date("2025-11-30T09:00:00Z"), zone, now), "Nov 30, 2025");
});

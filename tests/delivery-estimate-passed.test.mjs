import assert from "node:assert/strict";
import test from "node:test";
import { deliveryEstimatePassed } from "../src/lib/deliveryEstimate.ts";

test("an estimate counts as passed only after its calendar day", () => {
  const estimate = new Date("2026-11-10T00:00:00Z");
  assert.equal(deliveryEstimatePassed(estimate, new Date("2026-11-20T15:00:00Z")), true);
  assert.equal(deliveryEstimatePassed(estimate, new Date("2026-11-10T23:00:00Z")), false);
  assert.equal(deliveryEstimatePassed(estimate, new Date("2026-11-05T00:00:00Z")), false);
  assert.equal(deliveryEstimatePassed(null, new Date()), false);
  assert.equal(deliveryEstimatePassed(estimate, null), false);
  assert.equal(deliveryEstimatePassed("not a date", new Date()), false);
});

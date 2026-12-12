import assert from "node:assert/strict";
import test from "node:test";
import { isMissingDatabaseFunction } from "../src/lib/databaseErrors.ts";

test("recognizes an unapplied database function only", () => {
  assert.equal(isMissingDatabaseFunction({ code: "42883" }), true);
  assert.equal(isMissingDatabaseFunction({ meta: { code: "42883" } }), true);
  // Shape observed from Prisma 7 with the pg driver adapter.
  assert.equal(isMissingDatabaseFunction({
    name: "PrismaClientKnownRequestError",
    code: "P2010",
    meta: { driverAdapterError: { cause: { code: "42883", originalCode: "42883" } } },
    message: "Raw query failed.",
  }), true);
  assert.equal(isMissingDatabaseFunction(new Error(
    "Raw query failed. Code: `42883`. Message: `function public.grainline_order_seller_group_counts(text) does not exist`",
  )), true);
  for (const error of [null, "42883", { code: "42501" }, new Error("permission denied for function"), { code: "P2010" }]) {
    assert.equal(isMissingDatabaseFunction(error), false);
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";

const { checkoutReceiptSessionGroups } = await import("../src/lib/checkoutSuccessState.ts");
const { namesEditedSinceSubmit } = await import("../src/lib/formDraftChange.ts");

test("only confirmed same-checkout sessions reach the paid receipt", () => {
  const groups = checkoutReceiptSessionGroups("cs_primary", [
    { id: "cs_same", status: "same" },
    { id: "cs_old", status: "unknown" },
    { id: "cs_foreign", status: "foreign" },
  ]);
  // An unknown session (Stripe couldn't be asked) must not add an older
  // order to this checkout's total; it waits as "still confirming".
  assert.deepEqual(groups.sessionIds, ["cs_primary", "cs_same"]);
  assert.equal(groups.unconfirmedCount, 1);
  assert.deepEqual(checkoutReceiptSessionGroups("cs_primary", []), { sessionIds: ["cs_primary"], unconfirmedCount: 0 });
});

test("a save restores only the fields edited after submitting", () => {
  const submitted = [["city", "Submitted"], ["title", "Same"], ["revision", "r1"], ["tag", "a"], ["tag", "b"]];
  const latest = [["city", "Boston newer"], ["title", "Same"], ["revision", "r1"], ["tag", "a"], ["tag", "b"], ["gift", "on"]];
  assert.deepEqual([...namesEditedSinceSubmit(submitted, latest)].sort(), ["city", "gift"]);
  assert.equal(namesEditedSinceSubmit(submitted, submitted).size, 0);
  // Reordering a repeated field counts as a change.
  assert.deepEqual([...namesEditedSinceSubmit([["tag", "a"], ["tag", "b"]], [["tag", "b"], ["tag", "a"]])], ["tag"]);
});

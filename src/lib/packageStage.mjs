// No environment switch. Release only after every writer and reader of
// package labels is compatible and the database preparation is verified.
// After activation, roll back only to paused. Prepared still permits
// pre-launch combined quotes and must never be used to pause live issuance.
/** @param {"legacy" | "prepared" | "active" | "paused"} stage */
export function packageSwitches(stage) {
  if (!["legacy", "prepared", "active", "paused"].includes(stage)) {
    throw new Error("Unknown shipping release stage");
  }
  return Object.freeze({
    PACKAGE_FULFILLMENT: stage !== "legacy",
    PER_UNIT_SHIPPING: stage === "active",
    PACKAGE_QUOTES_PAUSED: stage === "paused",
  });
}

export const packageStage = packageSwitches("legacy");

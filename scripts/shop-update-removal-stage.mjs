import { pathToFileURL } from "node:url";
import { stageShop } from "./pending-order-case-stage.mjs";

// The older Case entry point stays bound to its original 474-source inventory.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  stageShop(process.argv[2], process.env.STATE, process.env.RUNNER_TEMP);
}

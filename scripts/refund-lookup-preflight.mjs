import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkedPrefix, readStaffTicket } from "./staff-ticket-posture.mjs";
import { inspectLookup, lookupChecksum, lookupName } from "./refund-lookup-posture.mjs";

const digest = (data) => createHash("sha256").update(data).digest("hex");
const hash = /^(?!0{64}$)[a-f0-9]{64}$/u;

// Supply the independently reviewed 1153 postflight digest from the release source.
// Check the entire installed snapshot while its original reader body is still present.
// Only the catalog comparison in compareLookup allows that body to change afterward.
export async function beforeLookup(client, sources, root, approvedTicket, approvedSupport) {
  assert.match(approvedTicket, hash);
  assert.match(approvedSupport, hash);
  assert.equal(sources.size, 485);
  assert.deepEqual([...sources].at(-1), [lookupName, lookupChecksum]);
  const parent = new Map(sources);
  parent.delete(lookupName);
  checkedPrefix(parent);

  const before = await inspectLookup(client, "before");
  const ticket = await readStaffTicket(client, parent, root, "after", approvedSupport);
  const canonical = JSON.stringify(ticket, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
      : value,
  );
  assert.equal(digest(canonical), approvedTicket, "installed 1153 predecessor changed");
  return before;
}

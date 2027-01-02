import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const page = readFileSync("src/app/admin/verification/page.tsx", "utf8");

// Run the page's actual actions against a synthetic transition. A rejected
// confirmation must stop before opening the staff reader or contacting a maker.
function actions(calls) {
  const snippets = page.match(/^(?:async )?function (?:confirmedRevocationTarget|revokeMember|revokeMaster)\([\s\S]*?^\}/gm);
  const { outputText } = ts.transpileModule(snippets.join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  const stubs = {
    requireStaff: async () => { calls.push("staff"); return { id: "staff-id" }; },
    getOrderStaffReadClient: () => calls.push("reader"),
    applySellerGuildStaffTransition: async (_, request) => {
      calls.push(request);
      return { applied: true, auditId: "audit-id", sellerUserId: null };
    },
    revalidatePath: path => calls.push(path),
  };
  return new Function(...Object.keys(stubs), outputText + "\nreturn { revokeMember, revokeMaster };")(...Object.values(stubs));
}

for (const level of ["Member", "Master"]) {
  const other = level === "Master" ? "Member" : "Master";
  const target = level + ":maker-a";
  test(`Guild ${level} removal refuses missing, mismatched and duplicate confirmations`, async () => {
    const calls = [];
    const revoke = actions(calls)["revoke" + level];
    for (const [ids, confirmations] of [
      [["maker-a"], []],
      [[], [target]],
      [["maker-a"], ["on"]],
      [["maker-b"], [target]],
      [["maker-a"], [other + ":maker-a"]],
      [["maker-a"], [target, target]],
      [["maker-a", "maker-b"], [target]],
    ]) {
      calls.length = 0;
      const data = new FormData();
      for (const id of ids) data.append("sellerProfileId", id);
      for (const value of confirmations) data.append("confirmRevocation", value);
      const result = await revoke(null, data);
      assert.deepEqual(calls, ["staff"]);
      assert.equal(result.ok, false);
      assert.ok(result.error);
    }
  });

  test(`confirmed Guild ${level} removal sends only that transition to the existing staff reader`, async () => {
    const calls = [];
    const data = new FormData();
    data.set("sellerProfileId", "maker-a");
    data.set("confirmRevocation", target);
    const revoke = actions(calls)["revoke" + level];
    assert.deepEqual(await revoke(null, data), { ok: true });
    assert.deepEqual(calls, ["staff", "reader", {
      actorId: "staff-id",
      operation: "REVOKE_GUILD_" + level.toUpperCase(),
      sellerProfileId: "maker-a",
    }, "/admin/verification"]);
  });
}

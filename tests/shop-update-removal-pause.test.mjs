import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import yaml from "js-yaml";

import { shopPauseActive, changeShopPause } from "../scripts/shop-update-removal-pause.mjs";

const wf = yaml.load(readFileSync(".github/workflows/shop-update-removal-production.yml", "utf8"), { schema: yaml.JSON_SCHEMA });
const { apply, transition } = wf.jobs;

test("pause and release use the full main gate and never migrate", () => {
  assert.equal(transition?.environment, "Production");
  assert.deepEqual(transition.env, apply.env);
  const s = transition.steps;
  assert.deepEqual(s.slice(0, 5), apply.steps.slice(0, 5));
  assert.equal(s.length, 8);
  for (const k of ["uses","with","env"]) assert.deepEqual(s[5][k], apply.steps[11][k]);
  assert.ok(!JSON.stringify(transition).includes("migrate deploy"));
  assert.deepEqual(s[6].env, { ...apply.steps[5].env, SHOP_TRANSITION: "$" + "{{ inputs.confirmation }}" });
  assert.equal(s[6].run, "node scripts/shop-update-removal-inspect.mjs transition");
  assert.equal(s[7].uses, apply.steps[17].uses);
  assert.equal(s[7].with["if-no-files-found"], "error");
  assert.equal(s[7].if, "always()");
  for (const step of s) assert.equal(step["continue-on-error"], undefined);
  assert.equal(transition.if.trim().replace(/\s+/g, " "), [
    "github.repository == 'Drewyoung910/grainline' && github.ref == 'refs/heads/main' &&",
    "github.event_name == 'workflow_dispatch' && github.run_attempt == 1 &&",
    "inputs.writers_drained == false && (inputs.confirmation == 'pause-staff-shop-removal' ||",
    "inputs.confirmation == 'resume-staff-shop-removal' || inputs.confirmation == 'cancel-staff-shop-pause')",
  ].join(" "));
});

test("unpaused migration fails in both preflight and postflight", () => {
  const src = readFileSync("scripts/shop-update-removal-inspect.mjs", "utf8");
  assert.match(src, /assert\.equal\(await shopPauseActive\(client, config\.releaseCommit\), true/);
  assert.ok(src.indexOf("shopPauseActive(client, config.releaseCommit)") < src.indexOf("appendFileSync(process.env.GITHUB_OUTPUT"));
});

const release = "8".repeat(40);
const off = { present: false, routine: false, installed: false, release: null, authority: true, valid: null };
const on = { present: true, routine: true, installed: true, release, authority: true, valid: true };

function fixture(reads, reject) {
  const sql = [];
  return { sql, async query(command, params) {
    sql.push(command);
    if (reject && reject.test(command)) throw new Error("contention");
    if (command.includes("pg_trigger")) {
      assert.match(params[0], /IF NEW.action = 'DELETE_BROADCAST' THEN/);
      assert.match(params[0], /RETURN NEW;/);
      return { rows: reads.shift() };
    }
  }};
}

test("partial, differently owned or altered pauses are refused", async () => {
  for (const rows of [[], [on, on], [{...on, installed:false}], [{...off,routine:true}],
    [{...on,valid:false}], [{...on,release:"a".repeat(40)}], [{...off,authority:false}]]) {
    await assert.rejects(shopPauseActive(fixture([rows]), release));
  }
});

test("locks drain both write sites before installing a release-bound insert-only pause", async () => {
  const db = fixture([[off], [on]]);
  const result = await changeShopPause(db, release, "pending", "pause-staff-shop-removal");
  assert.deepEqual(result, { active:true, changed:true });
  assert.match(db.sql[3], /"SellerBroadcast".*NOWAIT/);
  assert.match(db.sql[4], /"AdminAuditLog".*NOWAIT/);
  assert.match(db.sql[6], /BEFORE INSERT ON public."AdminAuditLog" FOR EACH ROW/);
  assert.match(db.sql[6], /SECURITY INVOKER SET search_path = pg_catalog/);
  assert.match(db.sql[6], /REVOKE ALL ON FUNCTION .* FROM PUBLIC/);
  assert.ok(db.sql[7].endsWith("'" + release + "'"));
  assert.equal(db.sql.at(-1), "COMMIT");
  assert.doesNotMatch(db.sql.join("\n"), /\b(?:GRANT|UPDATE|CASCADE|TRUNCATE)\b/);
});

test("no mutations on contention or after a mismatched readback", async () => {
  for (const db of [fixture([], /LOCK TABLE/),fixture([[off],[off]]),fixture([[{...on,valid:false}]])]) {
    await assert.rejects(changeShopPause(db, release, "pending", "pause-staff-shop-removal"));
    assert.equal(db.sql.at(-1), "ROLLBACK");
    assert.ok(!db.sql.includes("COMMIT"));
  }
});

test("restore after applying, cancel only before, refuse wrong stage and allow exact replay", async () => {
  for (const [state, command] of [["applied","resume-staff-shop-removal"],["pending","cancel-staff-shop-pause"]]) {
    const inactive = fixture([]);
    await assert.rejects(changeShopPause(inactive, release, state === "pending" ? "applied" : "pending", command));
    await assert.rejects(changeShopPause(inactive, release, state, "unknown"));
    await assert.rejects(changeShopPause(inactive, release + " ", state, command));
    assert.deepEqual(inactive.sql, []);
    for (const changed of [true,false]) {
      const db = fixture([[changed ? on : off], [off]]);
      assert.deepEqual(await changeShopPause(db, release, state, command), {active:false,changed});
      assert.equal(db.sql.filter(s => s.includes("DROP TRIGGER")).length, Number(changed));
      assert.equal(db.sql.at(-1), "COMMIT");
      assert.doesNotMatch(db.sql.join("\n"), /CASCADE|IF EXISTS/);
    }
  }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import test from "node:test";
import ts from "typescript";

import {
  accountDeletionScope,
  proofConfig,
} from "../scripts/admin-audit-log-account-deletion-concurrency-proof.mjs";

const ci = readFileSync(".github/workflows/ci.yml", "utf8");
const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
const proofSource = readFileSync(
  "scripts/admin-audit-log-account-deletion-concurrency-proof.mjs",
  "utf8",
);

test("AdminAuditLog concurrency proof accepts only its disposable loopback database", () => {
  assert.deepEqual(
    proofConfig({
      ADMIN_AUDIT_LOG_CONCURRENCY_PROOF_DATABASE_URL:
        "postgresql://ci:ci@127.0.0.1:5432/grainline_ci",
    }),
    {
      connectionString: "postgresql://ci:ci@127.0.0.1:5432/grainline_ci",
      connectionTimeoutMillis: 5_000,
    },
  );
  for (const value of [
    "postgresql://ci:ci@localhost:5432/grainline_ci",
    "postgresql://ci:ci@127.0.0.1:5432/not_grainline_ci",
    "postgresql://not_ci:ci@127.0.0.1:5432/grainline_ci",
    "postgresql://ci:ci@127.0.0.1:5432/grainline_ci?sslmode=disable",
  ]) {
    assert.throws(
      () => proofConfig({ ADMIN_AUDIT_LOG_CONCURRENCY_PROOF_DATABASE_URL: value }),
      /proof requires|proof rejects/u,
    );
  }
});

test("AdminAuditLog concurrency proof supplies exact target and reference scopes", () => {
  assert.deepEqual(accountDeletionScope("proof-user"), {
    targetIds: ["proof-user"],
    referenceValues: ["proof-user", "clerk-proof-user"],
  });
  assert.throws(() => accountDeletionScope(""));
});

test("AdminAuditLog concurrency proof uses the sealed redaction authority generation", () => {
  assert.match(
    proofSource,
    /planVersion: 3,\s+authorityVersion: 1,/u,
  );
});

test("PostgreSQL 17 CI runs the concurrency proof after the full migrated chain", () => {
  const jobStart = ci.indexOf("production-postgres17:");
  const fullChain = ci.indexOf(
    "Prove full migration chain and behavior on PostgreSQL 17",
    jobStart,
  );
  const concurrency = ci.indexOf(
    "Prove AdminAuditLog account-deletion concurrency on PostgreSQL 17",
    jobStart,
  );
  assert.ok(jobStart >= 0 && fullChain > jobStart && concurrency > fullChain);
  assert.match(
    ci.slice(concurrency),
    /ADMIN_AUDIT_LOG_CONCURRENCY_PROOF_DATABASE_URL: postgresql:\/\/ci:ci@127\.0\.0\.1:5432\/grainline_ci[\s\S]*npm run audit:admin-audit-log-concurrency/u,
  );
  assert.equal(
    packageJson.scripts["audit:admin-audit-log-concurrency"],
    "node scripts/admin-audit-log-account-deletion-concurrency-proof.mjs",
  );
});

function competingUndoChild(outcome) {
  const tree = ts.createSourceFile("proof.mjs", proofSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let operation;
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "competingUndoProof") operation = node.getText(tree);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.ok(operation);
  // Exercise the real proof function in strict Node, with no database imports
  // or inherited credentials. The loser answers before COMMIT's client
  // acknowledgement; a deferred rejection handler crashes the predecessor.
  return spawnSync(process.execPath, ["--unhandled-rejections=strict", "--input-type=module", "-"], {
    encoding: "utf8", timeout: 5_000, env: {},
    input: `
      import assert from "node:assert/strict";
      const prefix = "fixture-";
      let clients = 0, barriers = 0, commitIssued = false, commitAcknowledged = false, earlyLoser = false;
      const pg = { Client: class {
        constructor() { this.index = clients++; }
        query(sql) {
          if (sql.includes("grainline_admin_audit_undo_claim")) {
            if (this.index === 0) return Promise.resolve({ rows: [{ id: "winner" }] });
            return new Promise((resolve, reject) => setImmediate(() => {
              earlyLoser = commitIssued && !commitAcknowledged;
              if (${JSON.stringify(outcome)} === "fulfilled") resolve({ rows: [{ id: "unexpected-second-winner" }] });
              else reject(Object.assign(new Error("Competing undo denied"), { code: ${JSON.stringify(outcome)} }));
            }));
          }
          if (sql === "COMMIT") {
            commitIssued = true;
            return new Promise((resolve) => setTimeout(() => { commitAcknowledged = true; resolve({ rows: [] }); }, 30));
          }
          return Promise.resolve({ rows: [] });
        }
        async end() {}
      } };
      const configure = async (client) => client.index;
      const beginRuntime = async () => {};
      const seedUser = async (_controller, suffix) => prefix + suffix;
      const waitBlocked = async () => { barriers += 1; };
      const controller = { query: async (sql) => ({ rows: sql.includes("undo_count") ? [{ undone: true, undo_count: 1 }] : [] }) };
      ${operation}
      const passed = await competingUndoProof({}, controller, {});
      assert.equal(barriers, 1);
      assert.equal(earlyLoser, true);
      console.log(JSON.stringify({ passed, earlyLoser }));
    `,
  });
}

test("the expected losing Undo rejection is observed before waiting for commit acknowledgement", () => {
  const child = competingUndoChild("55000");
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { passed: true, earlyLoser: true });
});

test("the competing Undo proof still fails on a different SQLSTATE", () => {
  const child = competingUndoChild("42501");
  assert.equal(child.status, 1, child.stderr);
  assert.match(child.stderr, /42501/);
});

test("the competing Undo proof still fails if both requests succeed", () => {
  const child = competingUndoChild("fulfilled");
  assert.equal(child.status, 1, child.stderr);
  assert.match(child.stderr, /AssertionError|Missing expected rejection/);
});

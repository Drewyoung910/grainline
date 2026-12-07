import assert from "node:assert/strict";
import test from "node:test";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

// An unsubscribe link is checked before its transaction starts. If a newer
// email opt-in commits in between, the recheck inside the transaction (after
// its locks) must refuse the link and roll back every change.
function load({ supersededInside }) {
  const writes = [];
  let committed = false;
  const tx = {
    $queryRaw: async () => [{ superseded: supersededInside }],
  };
  const mod = loadWithStubs("src/lib/unsubscribe.ts", {
    "@/lib/db": {
      prisma: {
        $queryRaw: async () => [{ superseded: false }],
        $transaction: async (run) => {
          const result = await run(tx); // throws to roll back
          committed = true;
          return result;
        },
      },
    },
    "@/lib/emailSuppression": { emailSuppressionAddressKeys: (email) => [email] },
    "@/lib/emailServiceAccess": {
      applyEmailUnsubscribe: async () => { writes.push("newsletter+suppression"); return 1; },
      newsletterTokenSuperseded: async (client) => (client === tx ? supersededInside : false),
    },
    "@/lib/notificationPreferenceKeys": { VALID_EMAIL_PREFERENCE_KEYS: ["EMAIL_NEW_MESSAGE"] },
    "@/lib/emailPreferencePolicy": { isOptionalEmailPreferenceKey: () => true },
    "@/lib/unsubscribeToken": { normalizeUnsubscribeEmail: (email) => email.trim().toLowerCase() },
    "@/lib/userSignedUnsubscribeAccess": {
      disableUserSignedUnsubscribeEmailPreferences: async () => { writes.push("preferences"); return 1; },
      userSignedUnsubscribeTokenSuperseded: async (client) => (client === tx ? supersededInside : false),
    },
  });
  return { mod, writes, isCommitted: () => committed };
}

test("a newer opt-in that lands mid-request rolls the stale unsubscribe back", async () => {
  const { mod, isCommitted } = load({ supersededInside: true });
  await assert.rejects(
    mod.unsubscribeEmail("buyer@example.com", { issuedAt: String(Date.now() - 60_000) }),
    (error) => error instanceof mod.StaleUnsubscribeTokenError,
  );
  assert.equal(isCommitted(), false);
});

test("a current link still unsubscribes", async () => {
  const { mod, writes, isCommitted } = load({ supersededInside: false });
  const result = await mod.unsubscribeEmail("buyer@example.com", { issuedAt: String(Date.now()) });
  assert.equal(result.ok, true);
  assert.deepEqual(writes, ["preferences", "newsletter+suppression"]);
  assert.equal(isCommitted(), true);
});

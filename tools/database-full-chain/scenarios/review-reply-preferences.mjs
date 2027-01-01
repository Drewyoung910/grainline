import assert from "node:assert/strict";
import { applyFullMigrationChain } from "./migration-chain.mjs";

// Exercise the new source alone, after the separate mail receipt is settled.
export async function proveReviewReplyPreferences(client, chain, preferences) {
  const { root, name, checksum } = preferences;
  const prior = async () => (await client.query(`
    SELECT to_jsonb(m)::text AS receipt FROM public._prisma_migrations m WHERE migration_name <> $1 ORDER BY id
  `, [name])).rows;
  const receipts = async () => (await client.query(`
    SELECT checksum, finished_at >= started_at AND rolled_back_at IS NULL AND logs IS NULL
      AND applied_steps_count = 1 AS ok FROM public._prisma_migrations WHERE migration_name = $1
  `, [name])).rows;
  const labels = async () => (await client.query(`
    SELECT enumlabel FROM pg_catalog.pg_enum WHERE enumtypid = 'public."NotificationType"'::regtype ORDER BY enumsortorder
  `)).rows;
  const routines = async () => (await client.query(`
    SELECT oid, proowner, proacl, prosecdef, proconfig,
           CASE WHEN proname IN ('grainline_conversation_enqueue_message_email', 'grainline_email_service_ops_health')
                THEN pg_get_functiondef(oid) END AS mail
    FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN (
      'grainline_conversation_enqueue_message_email', 'grainline_email_service_ops_health',
      'grainline_notification_preferences_valid', 'grainline_user_owner_notification_preference_update'
    ) ORDER BY oid
  `)).rows;
  const validate = async (reply) => {
    const { rows } = await client.query(`
      SELECT public.grainline_notification_preferences_valid('{"NEW_MESSAGE":false}'::jsonb) AS original,
             public.grainline_notification_preferences_valid('{"NEW_MESSAGE":true,"REVIEW_REPLY":false}'::jsonb) AS reply,
             public.grainline_notification_preferences_valid('{"REVIEW_REPLY":"false"}'::jsonb) AS invalid,
             public.grainline_notification_preferences_valid('{"EMAIL_REVIEW_REPLY":true}'::jsonb) AS email
    `);
    assert.deepEqual(rows, [{ original: true, reply, invalid: false, email: false }]);
  };

  const history = await prior();
  assert.equal(history.length, 480);
  assert.deepEqual(await receipts(), []);
  const original = await labels();
  const before = await routines();
  assert.equal(before.length, 4);
  await validate(false);
  const result = await applyFullMigrationChain({ ...chain, migrationRoot: root });
  assert.deepEqual(result.applied, [name]);
  assert.deepEqual(result.roleConvergenceRetries, []);
  assert.deepEqual(result.deviations, []);
  assert.deepEqual(await receipts(), [{ checksum, ok: true }]);
  assert.deepEqual(await prior(), history);
  assert.deepEqual(await labels(), [...original, { enumlabel: "REVIEW_REPLY" }]);
  assert.deepEqual(await routines(), before);
  await validate(true);
}

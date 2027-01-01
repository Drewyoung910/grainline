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

// Keep the sender separate. Exercise only the guarded replacement and its
// receipt, without creating a notification or invoking the private core.
export async function proveReviewReplyNotice(client, chain, notice) {
  const { root, name, checksum } = notice;
  const prior = async () => (await client.query(`
    SELECT to_jsonb(m)::text AS receipt FROM public._prisma_migrations m WHERE migration_name <> $1 ORDER BY id
  `, [name])).rows;
  const receipts = async () => (await client.query(`
    SELECT checksum, finished_at >= started_at AND rolled_back_at IS NULL AND logs IS NULL
      AND applied_steps_count = 1 AS ok FROM public._prisma_migrations WHERE migration_name = $1
  `, [name])).rows;
  const routines = async () => (await client.query(`
    SELECT proname, oid, proowner, proacl, prosecdef, proconfig,
           has_function_privilege('grainline_app_runtime', oid, 'EXECUTE') AS app,
           encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') AS body
      FROM pg_catalog.pg_proc
     WHERE pronamespace = 'public'::regnamespace AND proname IN (
       'grainline_notification_create_core', 'grainline_notification_create_social_event',
       'grainline_notification_preferences_valid', 'grainline_user_owner_notification_preference_update',
       'grainline_conversation_enqueue_message_email', 'grainline_email_service_ops_health'
     ) ORDER BY oid
  `)).rows;

  const history = await prior();
  assert.equal(history.length, 481);
  assert.deepEqual(await receipts(), []);
  const expected = await routines();
  assert.equal(expected.length, 6);
  const core = expected.find(row => row.proname === "grainline_notification_create_core");
  assert.equal(core.app, false);
  assert.equal(core.body, "271848aa27a144a0cca81616eac7398f7d2a4e342a867cb7e6f65155dd0ae5e5");
  assert.equal(expected.find(row => row.proname === "grainline_notification_create_social_event").app, true);

  const result = await applyFullMigrationChain({ ...chain, migrationRoot: root });
  assert.deepEqual(result.applied, [name]);
  assert.deepEqual(result.roleConvergenceRetries, []);
  assert.deepEqual(result.deviations, []);
  assert.deepEqual(await receipts(), [{ checksum, ok: true }]);
  assert.deepEqual(await prior(), history);
  core.body = "dd491449529ead63191dc3a84cf41c4d5fdce8956d5140fa263e557af3a2e40e";
  assert.deepEqual(await routines(), expected);
}

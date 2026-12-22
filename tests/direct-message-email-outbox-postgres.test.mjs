import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrationPath =
  process.env.DIRECT_MESSAGE_EMAIL_OUTBOX_MIGRATION_PATH
  ?? "prisma/migrations/20261201020000_enqueue_direct_message_email_outbox/migration.sql";
const migration = readFileSync(migrationPath, "utf8");
const recipientThrottleCorrection = readFileSync(
  process.env.DIRECT_MESSAGE_EMAIL_RECIPIENT_THROTTLE_MIGRATION_PATH
    ?? "prisma/migrations/20261222050000_correct_direct_message_email_recipient_throttle/migration.sql",
  "utf8",
);

async function createDatabase() {
  const database = new PGlite();
  await database.exec(`
    CREATE ROLE grainline_app_runtime LOGIN NOINHERIT;
    CREATE ROLE grainline_staff_read_runtime LOGIN NOINHERIT;

    CREATE TABLE public."User" (
      id text PRIMARY KEY,
      email text NOT NULL UNIQUE,
      banned boolean NOT NULL DEFAULT false,
      "deletedAt" timestamp(3) without time zone,
      "notificationPreferences" jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE TABLE public."Conversation" (
      id text PRIMARY KEY,
      "userAId" text NOT NULL,
      "userBId" text NOT NULL,
      "lastMessageEmailSentAt" timestamp(3) without time zone
    );
    CREATE TABLE public."Message" (
      id text PRIMARY KEY,
      "conversationId" text NOT NULL,
      "senderId" text NOT NULL,
      "recipientId" text NOT NULL,
      kind text,
      body text,
      "isSystemMessage" boolean NOT NULL DEFAULT false,
      "createdAt" timestamp(3) without time zone NOT NULL
    );
    CREATE TABLE public."DirectUpload" (
      id text PRIMARY KEY,
      status text NOT NULL,
      "storageClass" text NOT NULL,
      "publicUrl" text,
      endpoint text NOT NULL
    );
    CREATE TABLE public."MessageAttachment" (
      id text PRIMARY KEY,
      "messageId" text NOT NULL,
      "uploaderId" text NOT NULL,
      "directUploadId" text NOT NULL
    );
    CREATE TABLE public."DirectUploadReference" (
      "directUploadId" text NOT NULL,
      "sourceType" text NOT NULL,
      "sourceId" text NOT NULL,
      "releasedAt" timestamp(3) without time zone
    );
    CREATE TABLE public."EmailOutbox" (
      id text PRIMARY KEY,
      "recipientEmail" text NOT NULL,
      "userId" text,
      "preferenceKey" text,
      "templateName" text NOT NULL,
      "templateVersion" integer NOT NULL,
      subject text NOT NULL,
      html text NOT NULL,
      lane text NOT NULL,
      "dedupKey" text NOT NULL UNIQUE
    );

    REVOKE ALL ON TABLE
      public."User", public."Conversation", public."Message", public."EmailOutbox"
      FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

    CREATE FUNCTION public.grainline_email_outbox_enqueue_legacy(
      p_id text,
      p_recipient_email text,
      p_user_id text,
      p_preference_key text,
      p_template_name text,
      p_template_version integer,
      p_source_type text,
      p_source_id text,
      p_subject text,
      p_html text,
      p_dedup_key text
    )
    RETURNS TABLE ("jobId" text, created boolean, outcome text)
    LANGUAGE plpgsql
    VOLATILE
    SECURITY DEFINER
    SET search_path = pg_catalog
    AS $stub_enqueue$
    DECLARE
      recipient record;
      inserted_id text;
    BEGIN
      IF p_source_type IS NOT NULL OR p_source_id IS NOT NULL
         OR public.grainline_email_outbox_effective_lane(
              p_template_name,
              NULL
            ) IS NULL THEN
        RAISE EXCEPTION 'invalid stub outbox identity';
      END IF;
      SELECT account_user.*
        INTO recipient
        FROM public."User" AS account_user
       WHERE account_user.id = p_user_id
         AND account_user.email = p_recipient_email
         AND account_user.banned = false
         AND account_user."deletedAt" IS NULL;
      IF NOT FOUND THEN
        RETURN QUERY SELECT NULL::text, false, 'recipient_ineligible'::text;
        RETURN;
      END IF;
      IF recipient."notificationPreferences" -> p_preference_key
           = 'false'::jsonb THEN
        RETURN QUERY SELECT NULL::text, false, 'optional_preference_disabled'::text;
        RETURN;
      END IF;
      INSERT INTO public."EmailOutbox" (
        id, "recipientEmail", "userId", "preferenceKey", "templateName",
        "templateVersion", subject, html, lane, "dedupKey"
      ) VALUES (
        p_id, p_recipient_email, p_user_id, p_preference_key, p_template_name,
        p_template_version, p_subject, p_html,
        public.grainline_email_outbox_effective_lane(p_template_name, NULL),
        p_dedup_key
      )
      ON CONFLICT ("dedupKey") DO NOTHING
      RETURNING id INTO inserted_id;
      IF inserted_id IS NOT NULL THEN
        RETURN QUERY SELECT inserted_id, true, 'ready'::text;
        RETURN;
      END IF;
      SELECT outbox.id INTO inserted_id
        FROM public."EmailOutbox" AS outbox
       WHERE outbox."dedupKey" = p_dedup_key;
      RETURN QUERY SELECT inserted_id, false, 'ready'::text;
    END
    $stub_enqueue$;

    REVOKE ALL ON FUNCTION public.grainline_email_outbox_enqueue_legacy(
      text,text,text,text,text,integer,text,text,text,text,text
    ) FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

    INSERT INTO public."User" (
      id, email, "notificationPreferences"
    ) VALUES
      ('actor', 'actor@example.com', '{}'),
      ('recipient', 'recipient@example.com', '{}'),
      ('opted_out', 'out@example.com', '{"EMAIL_NEW_MESSAGE":false}');
    INSERT INTO public."Conversation" (
      id, "userAId", "userBId", "lastMessageEmailSentAt"
    ) VALUES
      ('conversation-1', 'actor', 'recipient', NULL),
      ('conversation-2', 'actor', 'opted_out', NULL),
      ('conversation-3', 'actor', 'recipient', NULL);
    INSERT INTO public."Message" (
      id, "conversationId", "senderId", "recipientId", "createdAt"
    ) VALUES
      ('11111111-1111-4111-8111-111111111111', 'conversation-1', 'actor', 'recipient', '2026-12-01 12:00:00'),
      ('22222222-2222-4222-8222-222222222222', 'conversation-1', 'actor', 'recipient', '2026-12-01 12:01:00'),
      ('aaaaaaaa-1111-4111-8111-111111111111', 'conversation-1', 'recipient', 'actor', '2026-12-01 12:02:00'),
      ('bbbbbbbb-1111-4111-8111-111111111111', 'conversation-1', 'actor', 'recipient', '2026-12-01 12:03:00'),
      ('33333333-3333-4333-8333-333333333333', 'conversation-1', 'actor', 'recipient', '2026-12-01 12:06:00'),
      ('44444444-4444-4444-8444-444444444444', 'conversation-2', 'actor', 'opted_out', '2026-12-01 12:12:00'),
      ('55555555-5555-4555-8555-555555555555', 'conversation-3', 'actor', 'recipient', '2026-12-01 12:20:00');
  `);
  await database.exec(migration);
  await database.exec(recipientThrottleCorrection);
  return database;
}

function enqueueSql({ actor = "actor", message, outbox, email = "recipient@example.com" }) {
  return `
    SELECT * FROM public.grainline_conversation_enqueue_message_email(
      '${actor}', '${message}', '${outbox}', '${email}',
      'New message', '<p>Open the conversation</p>'
    )
  `;
}

test("message email authority preserves throttle, eligibility and source binding", async () => {
  const database = await createDatabase();
  try {
    assert.deepEqual(
      (await database.query(
        "SELECT public.grainline_email_outbox_effective_lane('new_message', NULL) AS lane",
      )).rows,
      [{ lane: "OPTIONAL" }],
    );
    await database.exec("SET ROLE grainline_app_runtime");

    const first = (await database.query(enqueueSql({
      message: "11111111-1111-4111-8111-111111111111",
      outbox: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    }))).rows[0];
    assert.deepEqual(first, {
      jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      created: true,
      outcome: "ready",
    });

    const throttled = (await database.query(enqueueSql({
      message: "22222222-2222-4222-8222-222222222222",
      outbox: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    }))).rows[0];
    assert.deepEqual(throttled, { jobId: null, created: false, outcome: "throttled" });

    const reply = (await database.query(enqueueSql({
      actor: "recipient",
      message: "aaaaaaaa-1111-4111-8111-111111111111",
      outbox: "abababab-abab-4bab-8bab-abababababab",
      email: "actor@example.com",
    }))).rows[0];
    assert.deepEqual(reply, {
      jobId: "abababab-abab-4bab-8bab-abababababab",
      created: true,
      outcome: "ready",
    });

    const sameRecipientStillThrottled = (await database.query(enqueueSql({
      message: "bbbbbbbb-1111-4111-8111-111111111111",
      outbox: "bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc",
    }))).rows[0];
    assert.deepEqual(sameRecipientStillThrottled, {
      jobId: null,
      created: false,
      outcome: "throttled",
    });

    const later = (await database.query(enqueueSql({
      message: "33333333-3333-4333-8333-333333333333",
      outbox: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    }))).rows[0];
    assert.equal(later.outcome, "ready");

    const optedOut = (await database.query(enqueueSql({
      message: "44444444-4444-4444-8444-444444444444",
      outbox: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      email: "out@example.com",
    }))).rows[0];
    assert.deepEqual(optedOut, {
      jobId: null,
      created: false,
      outcome: "optional_preference_disabled",
    });

    const forged = (await database.query(enqueueSql({
      actor: "recipient",
      message: "33333333-3333-4333-8333-333333333333",
      outbox: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    }))).rows[0];
    assert.deepEqual(forged, { jobId: null, created: false, outcome: "source_ineligible" });

    const mismatchedRecipient = (await database.query(enqueueSql({
      message: "55555555-5555-4555-8555-555555555555",
      outbox: "99999999-9999-4999-8999-999999999999",
      email: "actor@example.com",
    }))).rows[0];
    assert.deepEqual(mismatchedRecipient, {
      jobId: null,
      created: false,
      outcome: "recipient_ineligible",
    });

    await assert.rejects(
      database.query('SELECT * FROM public."EmailOutbox"'),
      /permission denied for table EmailOutbox/,
    );
    await database.exec("RESET ROLE");

    const state = (await database.query(`
      SELECT id, "lastMessageEmailSentAt" FROM public."Conversation"
      ORDER BY id
    `)).rows;
    assert.equal(
      state[0].lastMessageEmailSentAt.getTime(),
      new Date(2026, 11, 1, 12, 6).getTime(),
    );
    assert.equal(state[1].lastMessageEmailSentAt, null);
    assert.equal(state[2].lastMessageEmailSentAt, null);
    assert.equal((await database.query('SELECT * FROM public."EmailOutbox"')).rows.length, 3);
  } finally {
    await database.close();
  }
});

test("rolling back the source transaction removes the durable intent and throttle", async () => {
  const database = await createDatabase();
  try {
    await database.exec("SET ROLE grainline_app_runtime; BEGIN");
    const result = (await database.query(enqueueSql({
      message: "55555555-5555-4555-8555-555555555555",
      outbox: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    }))).rows[0];
    assert.equal(result.outcome, "ready");
    await database.exec("ROLLBACK; RESET ROLE");

    assert.deepEqual(
      (await database.query(`
        SELECT "lastMessageEmailSentAt" FROM public."Conversation"
        WHERE id = 'conversation-3'
      `)).rows,
      [{ lastMessageEmailSentAt: null }],
    );
    assert.deepEqual(
      (await database.query(`
        SELECT id FROM public."EmailOutbox"
        WHERE id = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
      `)).rows,
      [],
    );
  } finally {
    await database.close();
  }
});

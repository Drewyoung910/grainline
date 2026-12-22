-- Keep the five-minute direct-message email throttle per recipient. A shared
-- Conversation timestamp allowed one participant's email to suppress the
-- other participant's reply email. The durable EmailOutbox already records
-- the exact source Message and recipient, so no new mutable throttle state is
-- needed. Continue advancing the legacy timestamp for deploy compatibility.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.grainline_conversation_enqueue_message_email(
  p_actor_id text,
  p_message_id text,
  p_outbox_id text,
  p_recipient_email text,
  p_subject text,
  p_html text
)
RETURNS TABLE (
  "jobId" text,
  created boolean,
  outcome text
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $grainline_conversation_enqueue_message_email$
DECLARE
  source_message record;
  locked_conversation record;
  enqueue_result record;
  recipient_throttled boolean;
BEGIN
  IF p_actor_id IS NULL
     OR p_actor_id !~ '^[A-Za-z0-9._:-]{1,128}$'
     OR p_message_id IS NULL
     OR pg_catalog.char_length(p_message_id) NOT BETWEEN 1 AND 191
     OR p_outbox_id IS NULL
     OR pg_catalog.char_length(p_outbox_id) NOT BETWEEN 1 AND 191
     OR p_recipient_email IS NULL
     OR p_recipient_email IS DISTINCT FROM
          pg_catalog.lower(pg_catalog.btrim(p_recipient_email))
     OR pg_catalog.char_length(p_recipient_email) NOT BETWEEN 3 AND 254
     OR pg_catalog.strpos(p_recipient_email, '@') <= 1
     OR p_subject IS NULL
     OR pg_catalog.char_length(p_subject) > 300
     OR p_html IS NULL
     OR pg_catalog.char_length(p_html) > 200000 THEN
    RAISE EXCEPTION 'message email-outbox input is invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT
    message."conversationId",
    message."recipientId",
    message."createdAt"
    INTO source_message
    FROM public."Message" AS message
   WHERE message.id = p_message_id
     AND message."senderId" = p_actor_id
     AND (message.kind IS NULL OR (
       message.kind = 'file'
       AND message.body = 'Sent an attachment'
       AND EXISTS (
         SELECT
           FROM public."MessageAttachment" AS attachment
           JOIN public."DirectUpload" AS upload
             ON upload.id = attachment."directUploadId"
           JOIN public."DirectUploadReference" AS reference
             ON reference."directUploadId" = upload.id
          WHERE attachment."messageId" = message.id
            AND attachment."uploaderId" = p_actor_id
            AND upload.status = 'CLAIMED'
            AND upload."storageClass" = 'PRIVATE'
            AND upload."publicUrl" IS NULL
            AND upload.endpoint = 'messagePrivateImage'
            AND reference."sourceType" = 'MESSAGE_ATTACHMENT'
            AND reference."sourceId" = attachment.id
            AND reference."releasedAt" IS NULL
       )
     ))
     AND message."isSystemMessage" = false;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::text, false, 'source_ineligible'::text;
    RETURN;
  END IF;

  SELECT conversation.id
    INTO locked_conversation
    FROM public."Conversation" AS conversation
   WHERE conversation.id = source_message."conversationId"
     AND p_actor_id IN (conversation."userAId", conversation."userBId")
     AND source_message."recipientId" IN (
       conversation."userAId",
       conversation."userBId"
     )
     AND source_message."recipientId" <> p_actor_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::text, false, 'source_ineligible'::text;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT
      FROM public."Message" AS previous_message
      JOIN public."EmailOutbox" AS previous_outbox
        ON previous_outbox."dedupKey" = 'new-message:' || previous_message.id
       AND previous_outbox."userId" = source_message."recipientId"
       AND previous_outbox."preferenceKey" = 'EMAIL_NEW_MESSAGE'
       AND previous_outbox."templateName" = 'new_message'
     WHERE previous_message."conversationId" = source_message."conversationId"
       AND previous_message."recipientId" = source_message."recipientId"
       AND previous_message."createdAt"
             >= source_message."createdAt" - interval '5 minutes'
       AND previous_message."isSystemMessage" = false
  ) INTO recipient_throttled;
  IF recipient_throttled THEN
    RETURN QUERY SELECT NULL::text, false, 'throttled'::text;
    RETURN;
  END IF;

  SELECT *
    INTO enqueue_result
    FROM public.grainline_email_outbox_enqueue_legacy(
      p_outbox_id,
      p_recipient_email,
      source_message."recipientId"::text,
      'EMAIL_NEW_MESSAGE',
      'new_message',
      1,
      NULL,
      NULL,
      p_subject,
      p_html,
      'new-message:' || p_message_id
    );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'message email-outbox enqueue returned no row';
  END IF;

  IF enqueue_result."jobId" IS NOT NULL THEN
    UPDATE public."Conversation" AS conversation
       SET "lastMessageEmailSentAt" = source_message."createdAt"
     WHERE conversation.id = source_message."conversationId";
  END IF;

  RETURN QUERY SELECT
    enqueue_result."jobId"::text,
    enqueue_result.created::boolean,
    enqueue_result.outcome::text;
END
$grainline_conversation_enqueue_message_email$;

COMMIT;

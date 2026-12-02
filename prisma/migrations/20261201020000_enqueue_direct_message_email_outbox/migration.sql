-- Commit an optional new-message email intent with the source Message. The
-- existing application remains compatible: this only adds a template lane and
-- a new authority while retaining the predecessor throttle-only function.

BEGIN;

CREATE OR REPLACE FUNCTION public.grainline_email_outbox_effective_lane(
  p_template_name text,
  p_lane text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $grainline_email_outbox_effective_lane$
BEGIN
  IF p_lane IN ('TRANSACTIONAL', 'OPTIONAL') THEN
    RETURN p_lane;
  END IF;
  IF p_template_name IN (
    'order_confirmed_buyer',
    'order_confirmed_seller',
    'refund_issued',
    'case_opened',
    'case_message',
    'case_resolved',
    'order_shipped',
    'ready_for_pickup'
  ) THEN
    RETURN 'TRANSACTIONAL';
  END IF;
  IF p_template_name IN (
    'welcome',
    'first_listing_congrats',
    'first_sale_congrats',
    'back_in_stock',
    'followed_maker_new_listing',
    'seller_broadcast',
    'new_message'
  ) THEN
    RETURN 'OPTIONAL';
  END IF;
  RETURN NULL;
END
$grainline_email_outbox_effective_lane$;

REVOKE ALL ON FUNCTION public.grainline_email_outbox_effective_lane(text, text)
  FROM PUBLIC;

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
     AND message.kind IS NULL
     AND message."isSystemMessage" = false;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::text, false, 'source_ineligible'::text;
    RETURN;
  END IF;

  SELECT
    conversation.id,
    conversation."lastMessageEmailSentAt"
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

  IF locked_conversation."lastMessageEmailSentAt" IS NOT NULL
     AND locked_conversation."lastMessageEmailSentAt"
           >= source_message."createdAt" - interval '5 minutes' THEN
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

REVOKE ALL ON FUNCTION
  public.grainline_conversation_enqueue_message_email(text,text,text,text,text,text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
GRANT EXECUTE ON FUNCTION
  public.grainline_conversation_enqueue_message_email(text,text,text,text,text,text)
  TO grainline_app_runtime;

COMMIT;

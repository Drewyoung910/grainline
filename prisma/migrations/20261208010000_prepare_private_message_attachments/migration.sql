-- Additive private-message attachment preparation. No legacy public objects or
-- Message bodies are rewritten. Public message uploads remain disabled.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE public."MessageAttachment" (
  id TEXT PRIMARY KEY,
  "messageId" TEXT NOT NULL UNIQUE REFERENCES public."Message"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "uploaderId" TEXT NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "directUploadId" TEXT NOT NULL UNIQUE REFERENCES public."DirectUpload"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "originalName" VARCHAR(200),
  "contentType" VARCHAR(100) NOT NULL CHECK ("contentType" IN ('image/jpeg','image/png','image/webp')),
  "byteSize" INTEGER NOT NULL CHECK ("byteSize" BETWEEN 1 AND 8388608),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "MessageAttachment_uploaderId_idx" ON public."MessageAttachment"("uploaderId");
ALTER TABLE public."MessageAttachment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."MessageAttachment" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."MessageAttachment" FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime, grainline_account_deletion_runtime;

CREATE FUNCTION public.grainline_message_attachment_send(
  p_actor_id text, p_conversation_id text, p_upload_id text,
  p_original_name text, p_context_listing_id text
)
RETURNS TABLE ("messageId" text, "recipientId" text, "sentAt" timestamp(3), "firstResponseSet" boolean)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_message_attachment_send$
DECLARE
  sent record;
  upload public."DirectUpload"%ROWTYPE;
  attachment_id text := pg_catalog.gen_random_uuid()::text;
  actor_segment text;
BEGIN
  IF p_upload_id IS NULL OR pg_catalog.char_length(p_upload_id) NOT BETWEEN 1 AND 191
     OR (p_original_name IS NOT NULL AND (pg_catalog.char_length(p_original_name) > 200 OR p_original_name ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'invalid private attachment input' USING ERRCODE='22023';
  END IF;
  -- Reuse the accepted user-pair/block/listing/conversation locking protocol.
  -- Invalid lifecycle input below rolls this Message and parent changes back.
  SELECT * INTO STRICT sent FROM public.grainline_message_send_ordinary(
    pg_catalog.gen_random_uuid()::text, p_actor_id, p_conversation_id,
    'Sent an attachment', NULL, p_context_listing_id
  );
  SELECT pg_catalog.left(pg_catalog.regexp_replace(actor."clerkId", '[^A-Za-z0-9_-]', '_', 'g'),128)
    INTO actor_segment FROM public."User" actor WHERE actor.id=p_actor_id;
  SELECT * INTO upload FROM public."DirectUpload" candidate WHERE candidate.id=p_upload_id FOR UPDATE;
  IF NOT FOUND OR upload."userId" IS DISTINCT FROM p_actor_id
     OR upload.endpoint IS DISTINCT FROM 'messagePrivateImage'
     OR upload."storageClass" IS DISTINCT FROM 'PRIVATE' OR upload."publicUrl" IS NOT NULL
     OR upload.status IS DISTINCT FROM 'VERIFIED' OR upload."verifiedAt" IS NULL
     OR upload."claimedAt" IS NOT NULL OR upload."claimedById" IS NOT NULL OR upload."claimedByType" IS NOT NULL
     OR upload."cleanupLeaseId" IS NOT NULL OR upload."deletedAt" IS NOT NULL
     OR upload."cleanupAfter" IS NULL OR upload."cleanupAfter" <= public.grainline_direct_upload_utc_now()
     OR upload."contentType" NOT IN ('image/jpeg','image/png','image/webp')
     OR upload."expectedSize" NOT BETWEEN 1 AND 8388608
     OR pg_catalog.split_part(upload.key,'/',1) IS DISTINCT FROM 'messagePrivateImage'
     OR pg_catalog.split_part(upload.key,'/',2) IS DISTINCT FROM actor_segment
     OR pg_catalog.split_part(upload.key,'/',3) IS DISTINCT FROM p_conversation_id
     OR pg_catalog.split_part(upload.key,'/',4) = '' OR pg_catalog.split_part(upload.key,'/',5) <> ''
     OR EXISTS (SELECT FROM public."DirectUploadReference" reference WHERE reference."directUploadId"=upload.id AND reference."releasedAt" IS NULL) THEN
    RAISE EXCEPTION 'private attachment is not claimable' USING ERRCODE='42501';
  END IF;
  UPDATE public."Message" SET kind='file' WHERE id=sent."messageId";
  INSERT INTO public."MessageAttachment" (id,"messageId","uploaderId","directUploadId","originalName","contentType","byteSize","createdAt")
    VALUES (attachment_id,sent."messageId",p_actor_id,upload.id,NULLIF(pg_catalog.btrim(p_original_name),''),upload."contentType",upload."expectedSize",sent."sentAt");
  PERFORM public.grainline_direct_upload_reference_core(upload.id,'MESSAGE_ATTACHMENT',attachment_id);
  RETURN QUERY SELECT sent."messageId",sent."recipientId",sent."sentAt",sent."firstResponseSet";
END
$grainline_message_attachment_send$;

-- A bounded projection for one already-authorized history/stream page. No key,
-- public URL or signed URL is exposed to the browser or account export.
CREATE FUNCTION public.grainline_message_attachment_metadata(p_actor_id text,p_conversation_id text,p_message_ids text[])
RETURNS TABLE (id text,"messageId" text,"originalName" text,"contentType" text,"byteSize" integer)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_message_attachment_metadata$
BEGIN
  IF p_message_ids IS NULL OR pg_catalog.cardinality(p_message_ids)>201
     OR p_conversation_id IS NULL OR pg_catalog.char_length(p_conversation_id) NOT BETWEEN 1 AND 191
     OR NOT public.grainline_direct_upload_actor_valid(p_actor_id) THEN
    RAISE EXCEPTION 'invalid private attachment read' USING ERRCODE='22023';
  END IF;
  PERFORM pg_catalog.set_config('app.user_id',p_actor_id,true);
  RETURN QUERY SELECT attachment.id,attachment."messageId",attachment."originalName"::text,attachment."contentType"::text,attachment."byteSize"
    FROM public."MessageAttachment" attachment
    JOIN public."Message" message ON message.id=attachment."messageId"
    JOIN public."DirectUpload" upload ON upload.id=attachment."directUploadId"
    WHERE message.id=ANY(p_message_ids) AND message."conversationId"=p_conversation_id
      AND message.kind='file' AND message.body='Sent an attachment'
      AND (p_actor_id IN (message."senderId",message."recipientId") OR public.grainline_conversation_staff_report_visible(p_conversation_id))
      AND upload.status='CLAIMED' AND upload."storageClass"='PRIVATE' AND upload."publicUrl" IS NULL
      AND upload.endpoint='messagePrivateImage' AND upload."userId"=attachment."uploaderId"
      AND upload."contentType"=attachment."contentType" AND upload."expectedSize"=attachment."byteSize"
      AND upload."deletedAt" IS NULL
      AND EXISTS (SELECT FROM public."DirectUploadReference" reference WHERE reference."directUploadId"=upload.id
        AND reference."sourceType"='MESSAGE_ATTACHMENT' AND reference."sourceId"=attachment.id AND reference."releasedAt" IS NULL);
END
$grainline_message_attachment_metadata$;

CREATE FUNCTION public.grainline_message_attachment_read(p_actor_id text,p_conversation_id text,p_attachment_id text)
RETURNS TABLE (key text,"contentType" text)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_message_attachment_read$
DECLARE parent_id text;
BEGIN
  SELECT attachment."messageId" INTO parent_id FROM public."MessageAttachment" attachment WHERE attachment.id=p_attachment_id;
  IF parent_id IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT upload.key::text,metadata."contentType"
    FROM public.grainline_message_attachment_metadata(p_actor_id,p_conversation_id,ARRAY[parent_id]) metadata
    JOIN public."MessageAttachment" attachment ON attachment.id=metadata.id
    JOIN public."DirectUpload" upload ON upload.id=attachment."directUploadId"
    WHERE metadata.id=p_attachment_id;
END
$grainline_message_attachment_read$;

CREATE FUNCTION public.grainline_message_attachment_release()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_message_attachment_release$
BEGIN
  PERFORM public.grainline_direct_upload_release_core(OLD."directUploadId",'MESSAGE_ATTACHMENT',OLD.id,'MESSAGE_ATTACHMENT_REMOVED');
  RETURN OLD;
END
$grainline_message_attachment_release$;
CREATE TRIGGER grainline_message_attachment_release AFTER DELETE ON public."MessageAttachment"
  FOR EACH ROW EXECUTE FUNCTION public.grainline_message_attachment_release();

CREATE FUNCTION public.grainline_message_attachment_redact()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = pg_catalog
AS $grainline_message_attachment_redact$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.kind IS DISTINCT FROM OLD.kind THEN
    DELETE FROM public."MessageAttachment" WHERE "messageId"=NEW.id;
  END IF;
  RETURN NEW;
END
$grainline_message_attachment_redact$;
CREATE TRIGGER grainline_message_attachment_redact AFTER UPDATE OF body,kind ON public."Message"
  FOR EACH ROW EXECUTE FUNCTION public.grainline_message_attachment_redact();

REVOKE ALL ON FUNCTION public.grainline_message_attachment_send(text,text,text,text,text),
  public.grainline_message_attachment_metadata(text,text,text[]),public.grainline_message_attachment_read(text,text,text),
  public.grainline_message_attachment_release(),public.grainline_message_attachment_redact() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.grainline_message_attachment_release(),public.grainline_message_attachment_redact()
  FROM grainline_app_runtime,grainline_staff_read_runtime,grainline_account_deletion_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_message_attachment_send(text,text,text,text,text),
  public.grainline_message_attachment_metadata(text,text,text[]),public.grainline_message_attachment_read(text,text,text)
  TO grainline_app_runtime;
-- The shared activation deliberately withheld this recorder until its private
-- Message consumer existed. Expose this exact already-reviewed operation only.
GRANT EXECUTE ON FUNCTION public.grainline_direct_upload_record_private_message(text,text,text,text,integer)
  TO grainline_app_runtime;
-- Preserve the accepted atomic optional-email protocol for image-only sends.
-- Only eligibility expands: a fixed private file with its current claimed link.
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
     AND (message.kind IS NULL OR (
       message.kind='file' AND message.body='Sent an attachment'
       AND EXISTS (SELECT FROM public."MessageAttachment" attachment
         JOIN public."DirectUpload" upload ON upload.id=attachment."directUploadId"
         JOIN public."DirectUploadReference" reference ON reference."directUploadId"=upload.id
         WHERE attachment."messageId"=message.id AND attachment."uploaderId"=p_actor_id
           AND upload.status='CLAIMED' AND upload."storageClass"='PRIVATE'
           AND upload."publicUrl" IS NULL AND upload.endpoint='messagePrivateImage'
           AND reference."sourceType"='MESSAGE_ATTACHMENT' AND reference."sourceId"=attachment.id
           AND reference."releasedAt" IS NULL)
     ))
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

COMMIT;

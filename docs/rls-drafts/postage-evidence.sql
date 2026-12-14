-- Disposable PG17 only. No provider credentials or release catalog entry.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='5s';
SET LOCAL search_path=pg_catalog;
DO $check$
BEGIN
  IF current_database()<>'grainline_ci' OR session_user<>'ci' OR current_user<>'ci'
     OR coalesce(current_setting('grainline.disposable_lab',true),'') NOT IN ('label_claims','refund_ordering')
     OR current_setting('server_version_num')::int / 10000 <> 17 THEN
    RAISE EXCEPTION 'Disposable postage rehearsal required';
  END IF;
END
$check$;

-- No FK to the tracking row. Account cleanup must be free to delete it.
CREATE TABLE public."PostageEvidence" (
  parcel uuid PRIMARY KEY,
  "orderId" text NOT NULL REFERENCES public."Order"(id) ON DELETE RESTRICT,
  "voidedAt" timestamptz NOT NULL,
  cents integer CHECK (cents BETWEEN 0 AND 500000),
  currency text NOT NULL,
  purchase bytea NOT NULL UNIQUE,
  deduction bytea UNIQUE,
  transfer bytea,
  charge bytea,
  refund bytea UNIQUE,
  credit bytea UNIQUE,
  repayment bytea UNIQUE,
  "matchedAt" timestamptz,
  "acknowledgedAt" timestamptz,
  "challengedAt" timestamptz,
  challenge text CHECK (challenge IN ('different_pair','credit_changed','repayment_changed')),
  CHECK (("challengedAt" IS NULL) = (challenge IS NULL)),
  CHECK (challenge IS NULL OR "matchedAt" IS NOT NULL),
  CHECK (num_nonnulls(refund,credit,repayment,"matchedAt") IN (0,4)),
  CHECK ("matchedAt" IS NULL OR (deduction IS NOT NULL AND transfer IS NOT NULL AND charge IS NOT NULL
    AND currency='usd' AND cents IS NOT NULL AND cents>0)),
  CHECK ("acknowledgedAt" IS NULL OR "matchedAt" IS NOT NULL)
);
CREATE INDEX ON public."PostageEvidence" ("orderId");
ALTER TABLE public."PostageEvidence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PostageEvidence" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public."PostageEvidence" FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- Capture the original identifiers as digests only, before tracking cleanup.
CREATE FUNCTION public.grainline_capture_postage_void() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $capture$
BEGIN
  INSERT INTO public."PostageEvidence" (parcel,"orderId","voidedAt",cents,currency,purchase,deduction,transfer,charge)
    SELECT NEW.id,NEW."orderId",NEW."voidedAt",NEW.cents,o.currency,
      sha256(convert_to(NEW."transactionId",'UTF8')),sha256(convert_to(NEW."reversalId",'UTF8')),
      sha256(convert_to(o."stripeTransferId",'UTF8')),sha256(convert_to(o."stripeChargeId",'UTF8'))
    FROM public."Order" o WHERE o.id=NEW."orderId";
  RETURN NEW;
END
$capture$;
REVOKE ALL ON FUNCTION public.grainline_capture_postage_void() FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;
CREATE TRIGGER grainline_capture_postage_void AFTER UPDATE OF "voidedAt" ON public."OrderPackage"
  FOR EACH ROW WHEN (OLD."voidedAt" IS NULL AND NEW."voidedAt" IS NOT NULL)
  EXECUTE FUNCTION public.grainline_capture_postage_void();

INSERT INTO public."PostageEvidence" (parcel,"orderId","voidedAt",cents,currency,purchase,deduction,transfer,charge)
  SELECT p.id,p."orderId",p."voidedAt",p.cents,o.currency,
    sha256(convert_to(p."transactionId",'UTF8')),sha256(convert_to(p."reversalId",'UTF8')),
    sha256(convert_to(o."stripeTransferId",'UTF8')),sha256(convert_to(o."stripeChargeId",'UTF8'))
  FROM public."OrderPackage" p JOIN public."Order" o ON o.id=p."orderId"
  WHERE p."voidedAt" IS NOT NULL;

-- Resolve only the intersection of two independent financial records. No
-- reverse lookup by amount or order, and no access to names or addresses.
CREATE FUNCTION public.grainline_postage_resolve(purchase_id text, reversal_id text)
RETURNS TABLE ("orderId" text, "packageId" uuid, "transferId" text, "chargeId" text, cents integer, currency text)
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog AS $resolve$
  SELECT e."orderId",e.parcel,o."stripeTransferId"::text,o."stripeChargeId"::text,e.cents,e.currency
    FROM public."PostageEvidence" e JOIN public."Order" o ON e."orderId"=o.id
    WHERE e.purchase=sha256(convert_to(purchase_id,'UTF8'))
      AND e.deduction=sha256(convert_to(reversal_id,'UTF8'))
      AND e.transfer=sha256(convert_to(o."stripeTransferId",'UTF8'))
      AND e.charge=sha256(convert_to(o."stripeChargeId",'UTF8'))
      AND e.challenge IS NULL AND e.cents>0 AND e.currency='usd';
$resolve$;
REVOKE ALL ON FUNCTION public.grainline_postage_resolve(text,text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- Synthetic stand-in for a verified provider receipt writer. No app or staff
-- authority to attest a payment. Only a complete pair is eligible for review.
CREATE FUNCTION public.grainline_postage_record_pair(
  target text, box uuid, purchase_id text, reversal_id text, original_transfer text,
  amount integer, denomination text, credit_id text, repayment_id text, refund_id text
) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog AS $pair$
DECLARE
  receipt public."PostageEvidence"%ROWTYPE;
  f bytea := sha256(convert_to(refund_id,'UTF8'));
  c bytea := sha256(convert_to(credit_id,'UTF8'));
  r bytea := sha256(convert_to(repayment_id,'UTF8'));
BEGIN
  IF EXISTS (SELECT FROM unnest(ARRAY[purchase_id,reversal_id,original_transfer,credit_id,repayment_id,refund_id]) x
             WHERE x IS NULL OR x !~ '^[A-Za-z0-9._:-]{1,255}$')
    OR repayment_id=original_transfer OR credit_id=purchase_id OR refund_id IN (purchase_id,credit_id)
    OR amount IS NULL OR amount<=0 OR denomination IS DISTINCT FROM 'usd' THEN RETURN 'conflict'; END IF;
  PERFORM FROM public."Order" WHERE id=target FOR UPDATE;
  SELECT * INTO receipt FROM public."PostageEvidence" WHERE "orderId"=target AND parcel=box FOR UPDATE;
  IF NOT FOUND OR receipt.cents IS DISTINCT FROM amount OR receipt.currency<>denomination
    OR receipt.purchase IS DISTINCT FROM sha256(convert_to(purchase_id,'UTF8'))
    OR receipt.deduction IS DISTINCT FROM sha256(convert_to(reversal_id,'UTF8'))
    OR receipt.transfer IS DISTINCT FROM sha256(convert_to(original_transfer,'UTF8')) THEN RETURN 'conflict'; END IF;
  IF receipt.challenge IS NOT NULL THEN RETURN 'challenged'; END IF;
  IF NOT EXISTS (SELECT FROM public.grainline_postage_resolve(purchase_id,reversal_id) x
    WHERE x."packageId"=box AND x."orderId"=target) THEN RETURN 'conflict'; END IF;
  IF receipt."matchedAt" IS NOT NULL THEN
    IF receipt.refund=f AND receipt.credit=c AND receipt.repayment=r THEN RETURN 'replay'; END IF;
    UPDATE public."PostageEvidence" SET "challengedAt"=clock_timestamp(),challenge='different_pair'
      WHERE parcel=box;
    RETURN 'challenged';
  END IF;
  BEGIN
    UPDATE public."PostageEvidence" SET refund=f,credit=c,repayment=r,"matchedAt"=clock_timestamp() WHERE parcel=box;
  EXCEPTION WHEN unique_violation THEN RETURN 'conflict';
  END;
  RETURN 'recorded';
END
$pair$;
REVOKE ALL ON FUNCTION public.grainline_postage_record_pair(text,uuid,text,text,text,integer,text,text,text,text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- A verified adverse change to an existing receipt is sticky, even after
-- acknowledgment. Keep the first reason, both unique IDs and the old audit.
CREATE FUNCTION public.grainline_postage_challenge(target text, box uuid, reason text, reference_id text)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog AS $challenge$
DECLARE
  receipt public."PostageEvidence"%ROWTYPE;
BEGIN
  IF reason IS NULL OR reason NOT IN ('credit_changed','repayment_changed')
     OR reference_id IS NULL THEN RETURN 'conflict'; END IF;
  PERFORM FROM public."Order" WHERE id=target FOR UPDATE;
  SELECT * INTO receipt FROM public."PostageEvidence" WHERE "orderId"=target AND parcel=box FOR UPDATE;
  IF NOT FOUND OR receipt."matchedAt" IS NULL OR sha256(convert_to(reference_id,'UTF8')) IS DISTINCT FROM
    (CASE WHEN reason='credit_changed' THEN receipt.credit ELSE receipt.repayment END)
    THEN RETURN 'conflict'; END IF;
  IF receipt.challenge IS NULL THEN
    UPDATE public."PostageEvidence" SET "challengedAt"=clock_timestamp(),challenge=reason WHERE parcel=box;
  END IF;
  RETURN 'challenged';
END
$challenge$;
REVOKE ALL ON FUNCTION public.grainline_postage_challenge(text,uuid,text,text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- This acknowledges a single evidence pair. It cannot dismiss the order,
-- change a balance, or authorize a refund. No raw references in the audit.
CREATE FUNCTION public.grainline_postage_review(actor text,target text,box uuid,seen text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $review$
DECLARE
  receipt public."PostageEvidence"%ROWTYPE;
  token text;
  stamp text;
BEGIN
  IF session_user<>'grainline_staff_read_runtime' THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM public."User" WHERE id=actor AND role='ADMIN' AND NOT banned AND "deletedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT xmin::text INTO stamp FROM public."Order" WHERE id=target FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"state":"unavailable"}'; END IF;
  SELECT * INTO receipt FROM public."PostageEvidence" WHERE "orderId"=target AND parcel=box FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"state":"unavailable"}'; END IF;
  IF receipt."matchedAt" IS NULL THEN RETURN '{"state":"pending"}'; END IF;
  IF receipt.challenge IS NOT NULL THEN RETURN '{"state":"challenged"}'; END IF;
  IF receipt."acknowledgedAt" IS NOT NULL THEN RETURN '{"state":"acknowledged"}'; END IF;
  token := encode(sha256(convert_to(jsonb_build_array(actor,target,box,stamp,receipt.cents,
    receipt.purchase,receipt.deduction,receipt.transfer,receipt.charge,receipt.refund,receipt.credit,receipt.repayment)::text,'UTF8')),'hex');
  IF seen IS NULL THEN
    RETURN jsonb_build_object('state','matched','version',token,'cents',receipt.cents,'currency',receipt.currency);
  END IF;
  IF seen<>token THEN RETURN '{"state":"stale"}'; END IF;
  UPDATE public."PostageEvidence" SET "acknowledgedAt"=clock_timestamp() WHERE parcel=box;
  INSERT INTO public."AdminAuditLog" (id,"adminId",action,"targetType","targetId",metadata,undone,"createdAt")
    VALUES ('postage:'||box::text,actor,'ACKNOWLEDGE_POSTAGE_PAIR','ORDER',target,
      jsonb_build_object('packageId',box,'version',token,'cents',receipt.cents),false,clock_timestamp() AT TIME ZONE 'UTC');
  RETURN '{"state":"recorded"}';
END
$review$;
REVOKE ALL ON FUNCTION public.grainline_postage_review(text,text,uuid,text) FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_postage_review(text,text,uuid,text) TO grainline_staff_read_runtime;
COMMIT;

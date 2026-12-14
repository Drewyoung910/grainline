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
  "openedVersion" uuid,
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
  "acknowledgedDigest" bytea,
  CHECK (("acknowledgedAt" IS NULL) = ("acknowledgedDigest" IS NULL)),
  "challengedAt" timestamptz,
  challenge text CHECK (challenge IN ('different_pair','credit_changed','repayment_changed')),
  CHECK (("challengedAt" IS NULL) = (challenge IS NULL)),
  "creditChanged" boolean NOT NULL DEFAULT false,
  "pairChanged" boolean NOT NULL DEFAULT false,
  "reversedCents" integer NOT NULL DEFAULT 0,
  "correctionReversal" bytea,
  correction bytea,
  "correctedCents" integer,
  "comparedAt" timestamptz,
  CHECK (num_nonnulls("correctionReversal",correction,"correctedCents","comparedAt") IN (0,4)),
  CHECK ("correctedCents" IS NULL OR "correctedCents" BETWEEN 1 AND "reversedCents"),
  CHECK ("reversedCents" BETWEEN 0 AND coalesce(cents,0)),
  CHECK (("challengedAt" IS NOT NULL) = ("creditChanged" OR "pairChanged" OR "reversedCents">0)),
  CHECK ("challengedAt" IS NULL OR "matchedAt" IS NOT NULL),
  CHECK (num_nonnulls(refund,credit,repayment,"matchedAt") IN (0,4)),
  CHECK ("matchedAt" IS NULL OR (deduction IS NOT NULL AND transfer IS NOT NULL AND charge IS NOT NULL
    AND currency='usd' AND cents IS NOT NULL AND cents>0)),
  CHECK ("acknowledgedAt" IS NULL OR "matchedAt" IS NOT NULL)
);
CREATE UNIQUE INDEX postage_one_active_review ON public."PostageEvidence" ("orderId") WHERE "openedVersion" IS NOT NULL;
CREATE INDEX ON public."PostageEvidence" ("orderId");
ALTER TABLE public."PostageEvidence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PostageEvidence" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public."PostageEvidence" FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- One namespace for evidence references across packages and roles. An
-- ordinary repayment cannot also serve as a corrective transfer or vice versa.
CREATE TABLE public."PostageReference" (
  digest bytea PRIMARY KEY,
  parcel uuid NOT NULL REFERENCES public."PostageEvidence"(parcel) ON DELETE RESTRICT
);
ALTER TABLE public."PostageReference" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PostageReference" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public."PostageReference" FROM PUBLIC,grainline_app_runtime,grainline_staff_read_runtime;
CREATE FUNCTION public.grainline_postage_claim_refs() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $refs$
BEGIN
  INSERT INTO public."PostageReference"(digest,parcel)
    SELECT digest,NEW.parcel FROM unnest(ARRAY[
      CASE WHEN TG_OP='INSERT' THEN NEW.deduction END,
      CASE WHEN NEW.repayment IS DISTINCT FROM OLD.repayment THEN NEW.repayment END,
      CASE WHEN NEW.correction IS DISTINCT FROM OLD.correction THEN NEW.correction END,
      CASE WHEN NEW."correctionReversal" IS DISTINCT FROM OLD."correctionReversal" THEN NEW."correctionReversal" END
    ]) AS r(digest) WHERE digest IS NOT NULL ORDER BY digest;
  RETURN NEW;
END
$refs$;
REVOKE ALL ON FUNCTION public.grainline_postage_claim_refs() FROM PUBLIC,grainline_app_runtime,grainline_staff_read_runtime;
CREATE TRIGGER grainline_postage_claim_refs AFTER INSERT OR UPDATE OF repayment,correction,"correctionReversal"
  ON public."PostageEvidence" FOR EACH ROW EXECUTE FUNCTION public.grainline_postage_claim_refs();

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

-- One binding rule for provider evidence and staff decisions. Tracking
-- cleanup can remove a package, but cannot substitute a different payment.
-- A retained package must still identify the very same voided label.
CREATE VIEW public.grainline_postage_bindings WITH (security_invoker=true) AS
  SELECT e.parcel,e."orderId",f.fingerprint,
    ((e."acknowledgedAt" IS NULL OR e."acknowledgedDigest"=f.fingerprint)
     AND e.charge=sha256(convert_to(o."stripeChargeId",'UTF8'))
     AND e.transfer=sha256(convert_to(o."stripeTransferId",'UTF8'))
     AND e.currency=o.currency
     AND (p.id IS NULL OR (p."orderId"=e."orderId" AND p."voidedAt"=e."voidedAt"
       AND p.cents=e.cents AND e.purchase=sha256(convert_to(p."transactionId",'UTF8'))
       AND e.deduction=sha256(convert_to(p."reversalId",'UTF8'))))) IS TRUE AS valid
  FROM public."PostageEvidence" e JOIN public."Order" o ON o.id=e."orderId"
  LEFT JOIN public."OrderPackage" p ON p.id=e.parcel
  -- Bind only the original facts, independent of session timezone or bytea
  -- display format. Later challenges and correction history are separate.
  CROSS JOIN LATERAL (SELECT sha256(convert_to(jsonb_build_array(
    e."orderId",e.parcel,extract(epoch FROM e."voidedAt"),e.cents,e.currency,
    encode(e.purchase,'hex'),encode(e.deduction,'hex'),encode(e.transfer,'hex'),encode(e.charge,'hex'),
    encode(e.refund,'hex'),encode(e.credit,'hex'),encode(e.repayment,'hex'))::text,'UTF8')) AS fingerprint) f;
REVOKE ALL ON public.grainline_postage_bindings FROM PUBLIC,grainline_app_runtime,grainline_staff_read_runtime;

-- Resolve only the intersection of two independent financial records. No
-- reverse lookup by amount or order, and no access to names or addresses.
CREATE FUNCTION public.grainline_postage_resolve(purchase_id text, reversal_id text)
RETURNS TABLE ("orderId" text, "packageId" uuid, "transferId" text, "chargeId" text, cents integer, currency text)
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog AS $resolve$
  SELECT e."orderId",e.parcel,o."stripeTransferId"::text,o."stripeChargeId"::text,e.cents,e.currency
    FROM public."PostageEvidence" e JOIN public."Order" o ON e."orderId"=o.id
    WHERE e.purchase=sha256(convert_to(purchase_id,'UTF8'))
      AND e.deduction=sha256(convert_to(reversal_id,'UTF8'))
      AND EXISTS (SELECT FROM public.grainline_postage_bindings b WHERE b.parcel=e.parcel AND b.valid)
      AND e."challengedAt" IS NULL AND e.cents>0 AND e.currency='usd';
$resolve$;
REVOKE ALL ON FUNCTION public.grainline_postage_resolve(text,text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- Synthetic stand-in for a verified provider receipt writer. No app or staff
-- authority to attest a payment. Only a complete pair is eligible for review.
CREATE FUNCTION public.grainline_postage_record_pair(
  target text, box uuid, purchase_id text, reversal_id text, original_transfer text, original_charge text,
  amount integer, denomination text, credit_id text, repayment_id text, refund_id text
) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog AS $pair$
DECLARE
  receipt public."PostageEvidence"%ROWTYPE;
  f bytea := sha256(convert_to(refund_id,'UTF8'));
  c bytea := sha256(convert_to(credit_id,'UTF8'));
  r bytea := sha256(convert_to(repayment_id,'UTF8'));
BEGIN
  IF EXISTS (SELECT FROM unnest(ARRAY[purchase_id,reversal_id,original_transfer,original_charge,credit_id,repayment_id,refund_id]) x
             WHERE x IS NULL OR x !~ '^[A-Za-z0-9._:-]{1,255}$')
    OR repayment_id=original_transfer OR credit_id=purchase_id OR refund_id IN (purchase_id,credit_id)
    OR amount IS NULL OR amount<=0 OR denomination IS DISTINCT FROM 'usd' THEN RETURN 'conflict'; END IF;
  PERFORM FROM public."Order" WHERE id=target FOR UPDATE;
  SELECT * INTO receipt FROM public."PostageEvidence" WHERE "orderId"=target AND parcel=box FOR UPDATE;
  IF NOT FOUND OR receipt.cents IS DISTINCT FROM amount OR receipt.currency<>denomination
    OR receipt.purchase IS DISTINCT FROM sha256(convert_to(purchase_id,'UTF8'))
    OR receipt.deduction IS DISTINCT FROM sha256(convert_to(reversal_id,'UTF8'))
    OR NOT EXISTS (SELECT FROM public."Order" o JOIN public.grainline_postage_bindings b ON b."orderId"=o.id
      WHERE o.id=target AND b.parcel=box AND b.valid
      AND o."stripeTransferId"=original_transfer AND o."stripeChargeId"=original_charge) THEN RETURN 'conflict'; END IF;
  IF receipt."matchedAt" IS NOT NULL THEN
    IF receipt.refund=f AND receipt.credit=c AND receipt.repayment=r THEN
      RETURN CASE WHEN receipt."challengedAt" IS NULL THEN 'replay' ELSE 'challenged' END;
    END IF;
    UPDATE public."PostageEvidence" SET "challengedAt"=coalesce("challengedAt",clock_timestamp()),
      challenge=coalesce(challenge,'different_pair'),"pairChanged"=true
      WHERE parcel=box AND NOT "pairChanged";
    UPDATE public."Order" SET "reviewNeeded"=true WHERE id=target AND NOT "reviewNeeded";
    RETURN 'challenged';
  END IF;
  BEGIN
    UPDATE public."PostageEvidence" SET refund=f,credit=c,repayment=r,"matchedAt"=clock_timestamp() WHERE parcel=box;
  EXCEPTION WHEN unique_violation THEN RETURN 'conflict';
  END;
  RETURN 'recorded';
END
$pair$;
REVOKE ALL ON FUNCTION public.grainline_postage_record_pair(text,uuid,text,text,text,text,integer,text,text,text,text)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- A verified adverse change to an existing receipt is sticky, even after
-- acknowledgment. Keep the first timestamp, every discrepancy and the old audit.
-- Match the original receipt even if the current order or package changed.
-- A later mismatch must never prevent a genuine adverse report from raising a hold.
CREATE FUNCTION public.grainline_postage_challenge(
  target text, box uuid, reason text, amount integer, refs jsonb, reversed_cents integer, credited_cents integer
) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog AS $challenge$
DECLARE
  receipt public."PostageEvidence"%ROWTYPE;
BEGIN
  IF reason IS NULL OR reason NOT IN ('credit_changed','repayment_changed')
    OR jsonb_typeof(refs) IS DISTINCT FROM 'object' THEN RETURN 'conflict'; END IF;
  IF EXISTS (SELECT FROM jsonb_each(refs) x WHERE jsonb_typeof(x.value)<>'string'
    OR x.value#>>'{}' !~ '^[A-Za-z0-9._:-]{1,255}$') THEN RETURN 'conflict'; END IF;
  PERFORM FROM public."Order" WHERE id=target FOR UPDATE;
  SELECT * INTO receipt FROM public."PostageEvidence" WHERE "orderId"=target AND parcel=box FOR UPDATE;
  IF NOT FOUND OR receipt."matchedAt" IS NULL OR receipt.cents IS DISTINCT FROM amount
    THEN RETURN 'conflict'; END IF;
  IF reason='repayment_changed' THEN
    IF credited_cents IS NOT NULL OR reversed_cents IS NULL OR reversed_cents NOT BETWEEN 1 AND receipt.cents
      OR refs - ARRAY['transferId','chargeId','reversalId','repaymentId'] <> '{}'::jsonb
      OR receipt.transfer IS DISTINCT FROM sha256(convert_to(refs->>'transferId','UTF8'))
      OR receipt.charge IS DISTINCT FROM sha256(convert_to(refs->>'chargeId','UTF8'))
      OR receipt.deduction IS DISTINCT FROM sha256(convert_to(refs->>'reversalId','UTF8'))
      OR receipt.repayment IS DISTINCT FROM sha256(convert_to(refs->>'repaymentId','UTF8'))
      THEN RETURN 'conflict'; END IF;
    -- Provider snapshots are cumulative. Replaying an older snapshot cannot shrink the discrepancy.
    UPDATE public."PostageEvidence" SET "challengedAt"=coalesce("challengedAt",clock_timestamp()),
      challenge=coalesce(challenge,reason),"reversedCents"=reversed_cents WHERE parcel=box AND "reversedCents"<reversed_cents;
  ELSE
    IF reversed_cents IS NOT NULL OR credited_cents IS NULL
      OR credited_cents NOT BETWEEN 0 AND 500000 OR credited_cents=receipt.cents
      OR refs - ARRAY['transactionId','refundId','creditId'] <> '{}'::jsonb
      OR receipt.purchase IS DISTINCT FROM sha256(convert_to(refs->>'transactionId','UTF8'))
      OR receipt.refund IS DISTINCT FROM sha256(convert_to(refs->>'refundId','UTF8'))
      OR receipt.credit IS DISTINCT FROM sha256(convert_to(refs->>'creditId','UTF8'))
      THEN RETURN 'conflict'; END IF;
    UPDATE public."PostageEvidence" SET "challengedAt"=coalesce("challengedAt",clock_timestamp()),
      challenge=coalesce(challenge,reason),"creditChanged"=true WHERE parcel=box AND NOT "creditChanged";
  END IF;
  UPDATE public."Order" SET "reviewNeeded"=true WHERE id=target AND NOT "reviewNeeded";
  RETURN 'challenged';
END
$challenge$;
REVOKE ALL ON FUNCTION public.grainline_postage_challenge(text,uuid,text,integer,jsonb,integer,integer)
  FROM PUBLIC, grainline_app_runtime, grainline_staff_read_runtime;

-- Owner-only rehearsal. Recheck the entire void inventory after network
-- reads. No transfer, staff acknowledgment or release of any order hold.
CREATE FUNCTION public.grainline_postage_record_corrections(target text, original_transfer text,
  original_charge text, snapshot jsonb) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog AS $corrections$
DECLARE
  receipt public."PostageEvidence"%ROWTYPE;
  item jsonb;
  observed integer := 0;
  supplied integer;
  changed boolean := false;
  found_correction boolean := false;
  replacement bytea;
  reversal bytea;
BEGIN
  IF jsonb_typeof(snapshot) IS DISTINCT FROM 'object' THEN RETURN 'conflict'; END IF;
  -- The decision covers the entire order, independent of staff page size.
  SELECT count(*) INTO supplied FROM jsonb_object_keys(snapshot);
  IF supplied NOT BETWEEN 1 AND 4950 THEN RETURN 'conflict'; END IF;
  PERFORM FROM public."Order" WHERE id=target AND "reviewNeeded"
    AND "stripeTransferId"=original_transfer AND "stripeChargeId"=original_charge FOR UPDATE;
  IF NOT FOUND THEN RETURN 'conflict'; END IF;
  IF EXISTS (SELECT FROM public.grainline_postage_bindings WHERE "orderId"=target AND NOT valid)
    THEN RETURN 'conflict'; END IF;
  FOR receipt IN SELECT * FROM public."PostageEvidence" WHERE "orderId"=target ORDER BY parcel FOR UPDATE LOOP
    observed := observed+1;
    item := snapshot->(receipt.parcel::text);
    IF observed>supplied OR jsonb_typeof(item) IS DISTINCT FROM 'object' OR receipt."matchedAt" IS NULL
      OR receipt.deduction IS DISTINCT FROM sha256(convert_to(item->>'reversalId','UTF8'))
      OR receipt.repayment IS DISTINCT FROM sha256(convert_to(item->>'repaymentId','UTF8'))
      OR item->'cents' IS DISTINCT FROM to_jsonb(receipt.cents)
      OR item->'reversedCents' IS DISTINCT FROM to_jsonb(receipt."reversedCents") THEN
      RAISE EXCEPTION USING ERRCODE='P7101';
    END IF;
    IF receipt."reversedCents"=0 THEN
      IF item ?| ARRAY['correctionId','repaymentReversalId'] THEN RAISE EXCEPTION USING ERRCODE='P7101'; END IF;
      CONTINUE;
    END IF;
    found_correction := true;
    IF coalesce(item->>'correctionId','') !~ '^tr_[A-Za-z0-9]{1,252}$'
      OR coalesce(item->>'repaymentReversalId','') !~ '^trr_[A-Za-z0-9]{1,251}$'
      OR item->>'correctionId'=original_transfer THEN RAISE EXCEPTION USING ERRCODE='P7101'; END IF;
    replacement := sha256(convert_to(item->>'correctionId','UTF8'));
    reversal := sha256(convert_to(item->>'repaymentReversalId','UTF8'));
    IF receipt.correction IS NULL THEN
      UPDATE public."PostageEvidence" SET correction=replacement,"correctionReversal"=reversal,
        "correctedCents"=receipt."reversedCents","comparedAt"=clock_timestamp() WHERE parcel=receipt.parcel;
      changed := true;
    ELSIF receipt.correction<>replacement OR receipt."correctionReversal"<>reversal
      OR receipt."correctedCents"<>receipt."reversedCents" THEN RAISE EXCEPTION USING ERRCODE='P7101';
    END IF;
  END LOOP;
  IF NOT found_correction OR observed<>supplied THEN
    RAISE EXCEPTION USING ERRCODE='P7101';
  END IF;
  RETURN CASE WHEN changed THEN 'recorded' ELSE 'replay' END;
EXCEPTION WHEN unique_violation OR SQLSTATE 'P7101' THEN RETURN 'conflict';
END
$corrections$;
REVOKE ALL ON FUNCTION public.grainline_postage_record_corrections(text,text,text,jsonb)
  FROM PUBLIC,grainline_app_runtime,grainline_staff_read_runtime;

-- This acknowledges a single evidence pair. It cannot dismiss the order,
-- change a balance, or authorize a refund. No raw references in the audit.
CREATE FUNCTION public.grainline_postage_review(actor text,target text,box uuid,seen text DEFAULT NULL,
  credit_digest text DEFAULT NULL, repayment_digest text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $review$
DECLARE
  receipt public."PostageEvidence"%ROWTYPE;
  token text;
  fingerprint bytea;
  stamp text;
BEGIN
  IF session_user<>'grainline_staff_read_runtime' THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM public."User" WHERE id=actor AND role='ADMIN' AND NOT banned AND "deletedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT xmin::text INTO stamp FROM public."Order" WHERE id=target AND "reviewNeeded" FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"state":"unavailable"}'; END IF;
  SELECT * INTO receipt FROM public."PostageEvidence" WHERE "orderId"=target AND parcel=box FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"state":"unavailable"}'; END IF;
  IF receipt."matchedAt" IS NULL THEN RETURN '{"state":"pending"}'; END IF;
  IF receipt."challengedAt" IS NOT NULL THEN RETURN '{"state":"challenged"}'; END IF;
  SELECT b.fingerprint INTO fingerprint FROM public.grainline_postage_bindings b WHERE b.parcel=box AND b.valid;
  IF NOT FOUND THEN RETURN '{"state":"mismatch"}'; END IF;
  IF receipt."acknowledgedAt" IS NOT NULL THEN RETURN '{"state":"acknowledged"}'; END IF;
  token := encode(sha256(convert_to(jsonb_build_array(actor,stamp,encode(fingerprint,'hex'))::text,'UTF8')),'hex');
  IF seen IS NULL THEN
    RETURN jsonb_build_object('state','matched','version',token,'cents',receipt.cents,'currency',receipt.currency);
  END IF;
  IF seen<>token THEN RETURN '{"state":"stale"}'; END IF;
  -- Require both independently supplied references, even for equal-priced siblings.
  IF credit_digest IS DISTINCT FROM encode(receipt.credit,'hex')
     OR repayment_digest IS DISTINCT FROM encode(receipt.repayment,'hex') THEN
    RETURN '{"state":"mismatch"}';
  END IF;
  UPDATE public."PostageEvidence" SET "acknowledgedAt"=clock_timestamp(),"acknowledgedDigest"=fingerprint
    WHERE parcel=box;
  INSERT INTO public."AdminAuditLog" (id,"adminId",action,"targetType","targetId",metadata,undone,"createdAt")
    VALUES ('postage:'||box::text,actor,'ACKNOWLEDGE_POSTAGE_PAIR','ORDER',target,
      jsonb_build_object('packageId',box,'version',token,'cents',receipt.cents),false,clock_timestamp() AT TIME ZONE 'UTC');
  RETURN '{"state":"recorded"}';
END
$review$;
REVOKE ALL ON FUNCTION public.grainline_postage_review(text,text,uuid,text,text,text) FROM PUBLIC, grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_postage_review(text,text,uuid,text,text,text) TO grainline_staff_read_runtime;
-- Invalidate the active marker on any order update. Only the wrapper below
-- can establish a fresh marker after the void action has completed.
CREATE FUNCTION public.grainline_postage_invalidate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $invalidate$
BEGIN
  UPDATE public."PostageEvidence" SET "openedVersion"=NULL
    WHERE "orderId"=NEW.id AND "openedVersion" IS NOT NULL;
  RETURN NEW;
END
$invalidate$;
REVOKE ALL ON FUNCTION public.grainline_postage_invalidate() FROM PUBLIC,grainline_app_runtime,grainline_staff_read_runtime;
CREATE TRIGGER grainline_postage_invalidate AFTER UPDATE ON public."Order"
  FOR EACH ROW WHEN (OLD."reviewNeeded") EXECUTE FUNCTION public.grainline_postage_invalidate();

-- Only this wrapper can establish that a new hold came from package voiding.
-- A pre-existing flag, a later order write or a legacy void stays manual.
CREATE FUNCTION public.grainline_postage_void(actor text,target text,box uuid,note text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $void$
DECLARE
  clean boolean;
  result text;
BEGIN
  IF session_user<>'grainline_staff_read_runtime' THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM public."User" WHERE id=actor AND role IN ('ADMIN','EMPLOYEE')
    AND NOT banned AND "deletedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM public."Order" WHERE id=target FOR UPDATE;
  SELECT NOT o."reviewNeeded" OR EXISTS (
    SELECT FROM public."PostageEvidence" e WHERE e."orderId"=target AND e."openedVersion" IS NOT NULL
  ) INTO clean FROM public."Order" o WHERE o.id=target FOR UPDATE;
  result := public.grainline_order_staff_package_void(actor,target,box,note);
  IF result='updated' AND clean THEN
    UPDATE public."PostageEvidence" e SET "openedVersion"=gen_random_uuid()
      FROM public."Order" o WHERE o.id=target AND o."reviewNeeded" AND e."orderId"=target AND e.parcel=box;
  END IF;
  RETURN result;
END
$void$;
REVOKE ALL ON FUNCTION public.grainline_postage_void(text,text,uuid,text) FROM PUBLIC,grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_postage_void(text,text,uuid,text) TO grainline_staff_read_runtime;

-- Separate confirmation after all individual receipts have been acknowledged.
-- Do not modify any claim, transfer, refund guard or shipping history.
CREATE FUNCTION public.grainline_postage_close(actor text,target text,seen text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $close$
DECLARE
  stamp uuid;
  token text;
  boxes integer;
BEGIN
  IF session_user<>'grainline_staff_read_runtime' THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM public."User" WHERE id=actor AND role='ADMIN' AND NOT banned AND "deletedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF current_setting('transaction_isolation')<>'read committed' THEN RETURN '{"state":"held"}'; END IF;
  PERFORM FROM public."Order" WHERE id=target AND "reviewNeeded" FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"state":"unchanged"}'; END IF;
  SELECT "openedVersion" INTO stamp FROM public."PostageEvidence"
    WHERE "orderId"=target AND "openedVersion" IS NOT NULL;
  IF stamp IS NULL OR NOT EXISTS (
    SELECT FROM public."Order" o WHERE o.id=target
      AND o."labelClawbackGeneration">0 AND o."labelClawbackStatus"='REVERSED'
      AND o."stripeTransferId" IS NOT NULL AND o."stripeChargeId" IS NOT NULL
      AND o."refundClaimId" IS NULL AND o."caseResolutionClaimId" IS NULL
      AND o."blockedCheckoutRefundRequiredAt" IS NULL AND o."sellerRefundId" IS NULL
      AND coalesce(o."sellerRefundAmountCents",0)=0 AND o."sellerRefundLockedAt" IS NULL
      AND NOT o."paymentRefundBlocked" AND NOT o."paymentOpenDisputeBlocked"
      AND NOT EXISTS (SELECT FROM public."Case" WHERE "orderId"=target)
      AND NOT EXISTS (SELECT FROM public."OrderDisputeRecovery" WHERE "orderId"=target)
      AND NOT EXISTS (SELECT FROM public."RefundInspection" WHERE "orderId"=target)
      AND NOT EXISTS (SELECT FROM public."RefundObservation" WHERE "orderId"=target)
      AND NOT EXISTS (SELECT FROM public."OrderPaymentEvent" WHERE "orderId"=target AND "eventType" IN ('REFUND','DISPUTE'))
      AND NOT EXISTS (SELECT FROM public.grainline_postage_bindings WHERE "orderId"=target AND NOT valid)
      AND NOT EXISTS (
        SELECT FROM public."OrderPackage" p WHERE p."orderId"=target AND p."voidedAt" IS NOT NULL
          AND NOT EXISTS (SELECT FROM public."PostageEvidence" e WHERE e.parcel=p.id AND e."orderId"=target))
  ) THEN RETURN '{"state":"held"}'; END IF;
  SELECT count(*),encode(sha256(convert_to(jsonb_build_array(actor,target,stamp,
    jsonb_agg(encode("acknowledgedDigest",'hex') ORDER BY parcel))::text,'UTF8')),'hex')
    INTO boxes,token FROM public."PostageEvidence" WHERE "orderId"=target
    HAVING count(*) BETWEEN 1 AND 4950 AND bool_and("acknowledgedAt" IS NOT NULL AND "challengedAt" IS NULL);
  IF NOT FOUND THEN RETURN '{"state":"held"}'; END IF;
  IF seen IS NULL THEN RETURN jsonb_build_object('state','ready','version',token,'boxes',boxes); END IF;
  IF seen<>token THEN RETURN '{"state":"stale"}'; END IF;
  UPDATE public."Order" SET "reviewNeeded"=false WHERE id=target;
  INSERT INTO public."AdminAuditLog" (id,"adminId",action,"targetType","targetId",metadata,undone,"createdAt")
    VALUES ('postage-close:'||token,actor,'CLOSE_POSTAGE_REVIEW','ORDER',target,
      jsonb_build_object('version',token,'boxes',boxes),false,clock_timestamp() AT TIME ZONE 'UTC');
  RETURN '{"state":"closed"}';
END
$close$;
REVOKE ALL ON FUNCTION public.grainline_postage_close(text,text,text) FROM PUBLIC,grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_postage_close(text,text,text) TO grainline_staff_read_runtime;
-- Bounded preview for the isolated staff UI. Package ordinals match the
-- staff order page. Never renumber a missing package after tracking cleanup.
CREATE FUNCTION public.grainline_postage_panel(actor text,target text,requested_page integer DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $panel$
DECLARE
  item record;
  preview jsonb;
  entries jsonb := '[]'::jsonb;
  closing jsonb;
  total integer;
  page_number integer;
  page_size CONSTANT integer := 100;
BEGIN
  IF session_user<>'grainline_staff_read_runtime' THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM public."User" WHERE id=actor AND role='ADMIN' AND NOT banned AND "deletedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM public."Order" WHERE id=target AND "reviewNeeded" FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Keep count and page selection under the existing order lock.
  -- Order readers allow up to 4,950 packages. The cart write cap is 200.
  SELECT count(*) INTO total FROM public."PostageEvidence" WHERE "orderId"=target;
  IF total=0 THEN RETURN NULL; END IF;
  IF total>4950 OR requested_page IS NULL OR requested_page NOT BETWEEN 1 AND 50 THEN
    RAISE invalid_parameter_value;
  END IF;
  page_number := least(requested_page,1+(total-1)/page_size);
  FOR item IN
    SELECT e.parcel,p.ordinal,e.cents,e.currency,e."creditChanged",e."pairChanged",e."reversedCents",e."correctedCents"
      FROM public."PostageEvidence" e LEFT JOIN (
        SELECT id,row_number() OVER (ORDER BY "itemId",unit) AS ordinal
          FROM public."OrderPackage" WHERE "orderId"=target
      ) p ON p.id=e.parcel
      WHERE e."orderId"=target ORDER BY p.ordinal NULLS LAST,e.parcel
      LIMIT page_size OFFSET ((page_number-1)*page_size)
  LOOP
    preview := public.grainline_postage_review(actor,target,item.parcel);
    entries := entries || (jsonb_build_object('parcel',item.parcel,'ordinal',item.ordinal,
      'cents',item.cents,'currency',item.currency,'state',preview->>'state','version',preview->>'version')
      || CASE WHEN preview->>'state'='challenged' THEN jsonb_build_object('issues', jsonb_build_object(
        'creditChanged',item."creditChanged",'pairChanged',item."pairChanged",'reversedCents',item."reversedCents",
        'comparedCents',item."correctedCents"))
        ELSE '{}'::jsonb END);
  END LOOP;
  -- Only the last page can offer closure. The decision and its version
  -- still cover every receipt on the order, including other pages.
  IF page_number*page_size >= total THEN
    closing := public.grainline_postage_close(actor,target);
  END IF;
  RETURN jsonb_build_object('page',page_number,'total',total,'entries',entries,'closeVersion',closing->>'version');
END
$panel$;
REVOKE ALL ON FUNCTION public.grainline_postage_panel(text,text,integer) FROM PUBLIC,grainline_app_runtime;
GRANT EXECUTE ON FUNCTION public.grainline_postage_panel(text,text,integer) TO grainline_staff_read_runtime;
COMMIT;

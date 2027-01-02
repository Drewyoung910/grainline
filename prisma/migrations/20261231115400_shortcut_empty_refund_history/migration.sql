-- Avoid the refund timeline only for orders with no refund evidence or claim.
-- The fallback query is the complete unchanged prior verdict and amount calculation.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = pg_catalog;

DO $access$
BEGIN
  IF NOT (
WITH owner_role AS (
  SELECT r.oid
  FROM pg_catalog.pg_roles r
  WHERE session_user = current_user AND current_user = r.rolname AND r.rolcanlogin
    AND ((r.rolname = 'ci' AND current_database() = 'grainline_ci' AND r.rolsuper)
         OR (r.rolname = 'neondb_owner' AND NOT r.rolsuper AND r.rolbypassrls))
), protected(rel) AS (
  VALUES ('Order'), ('OrderItem'), ('OrderPaymentEvent'), ('StripeWebhookEvent'), ('SellerProfile'), ('User')
), matching AS (
  SELECT c.oid FROM protected t JOIN pg_catalog.pg_class c
    ON c.relname = t.rel AND c.relnamespace = 'public'::regnamespace
    JOIN owner_role o ON o.oid=c.relowner
   WHERE c.relrowsecurity AND c.relforcerowsecurity
     AND NOT EXISTS (SELECT FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid)
     AND NOT EXISTS (SELECT FROM pg_catalog.pg_roles r
       WHERE r.rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
       AND pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
)
SELECT (SELECT count(*) FROM matching)=6 AND
 (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('grainline_app_runtime','grainline_staff_read_runtime')
   AND rolcanlogin AND NOT (rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolsuper))=2
  ) THEN RAISE EXCEPTION 'Refund reader owner or table access differs'; END IF;
END
$access$;

LOCK TABLE public._prisma_migrations IN SHARE MODE;

DO $before$
DECLARE
  successes integer;
  successes_sha text;
  reversals_sha text;
  clean_ci boolean;
  own_name CONSTANT text := '20261231115300_read_staff_support_ticket';
  attempt public._prisma_migrations%ROWTYPE;
  candidate_name CONSTANT text := '20261231115400_shortcut_empty_refund_history';
  candidate public._prisma_migrations%ROWTYPE;
BEGIN
  -- Both runners insert one unfinished attempt before executing the file.
  -- Compare its checksum to the whole submitted query without embedding the
  -- file's own checksum. Reject split, decorated or normalized statements.
  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=candidate_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one refund reader attempt';
  END IF;
  SELECT * INTO STRICT candidate FROM public._prisma_migrations WHERE migration_name=candidate_name;
  IF candidate.finished_at IS NOT NULL OR candidate.rolled_back_at IS NOT NULL
     OR candidate.logs IS NOT NULL OR candidate.applied_steps_count IS DISTINCT FROM 0
     OR candidate.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR candidate.checksum IS DISTINCT FROM encode(sha256(convert_to(current_query(),'UTF8')),'hex')
     OR candidate.started_at IS NULL OR candidate.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id<>candidate.id
               AND coalesce(p.finished_at,p.rolled_back_at)>=candidate.started_at) THEN
    RAISE EXCEPTION 'Expected the current unmodified refund reader attempt';
  END IF;

  IF (SELECT count(*) FROM public._prisma_migrations WHERE migration_name=own_name) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one staff ticket attempt';
  END IF;
  SELECT * INTO STRICT attempt FROM public._prisma_migrations WHERE migration_name=own_name;
  IF attempt.finished_at IS NULL OR attempt.finished_at NOT BETWEEN attempt.started_at AND clock_timestamp() OR attempt.rolled_back_at IS NOT NULL
     OR attempt.logs IS NOT NULL OR attempt.applied_steps_count IS DISTINCT FROM 1
     OR attempt.id !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
     OR attempt.checksum IS DISTINCT FROM '8b049fb37c1be8a17ede5ea5d38c98d89874cceb9c58eb5dae05ff1b447a6f5c'
     OR attempt.started_at IS NULL OR attempt.started_at>clock_timestamp()
     OR EXISTS (SELECT FROM public._prisma_migrations p WHERE p.id NOT IN (attempt.id, candidate.id)
               AND coalesce(p.finished_at,p.rolled_back_at)>=attempt.started_at) THEN
    RAISE EXCEPTION 'Expected the committed 1153 staff ticket reader';
  END IF;

  -- The protected order has three recovered attempts and excludes all three
  -- held steps. Full-chain CI has the three held steps and no recoveries.
  -- Hash ledger bytes in C order, independent of source inventory order.
  SELECT count(*) FILTER (WHERE finished_at IS NOT NULL),
         encode(sha256(convert_to(string_agg(migration_name || ' ' || checksum || E'\n',
           '' ORDER BY migration_name COLLATE "C") FILTER (WHERE finished_at IS NOT NULL),'UTF8')),'hex'),
         encode(sha256(convert_to(string_agg(migration_name || ' ' || checksum || E'\n',
           '' ORDER BY migration_name COLLATE "C") FILTER (WHERE rolled_back_at IS NOT NULL),'UTF8')),'hex')
    INTO successes,successes_sha,reversals_sha FROM public._prisma_migrations WHERE id NOT IN (attempt.id, candidate.id);

  clean_ci := session_user='ci' AND current_database()='grainline_ci' AND successes=483;
  IF (SELECT count(*) FROM public._prisma_migrations WHERE id NOT IN (attempt.id, candidate.id)) <> 483 OR EXISTS (
    SELECT FROM public._prisma_migrations WHERE id NOT IN (attempt.id, candidate.id) AND (
      (rolled_back_at IS NULL)=(finished_at IS NULL)
      OR started_at>coalesce(finished_at,rolled_back_at)
      OR (rolled_back_at IS NOT NULL AND applied_steps_count<>0)
      OR (finished_at IS NOT NULL AND NOT (applied_steps_count=1 OR
        (NOT clean_ci AND applied_steps_count=0 AND migration_name IN (
        '20261023010000_prepare_support_request_authorities',
        '20261023040000_repair_resend_failed_event_suppressions',
        '20261023050000_correct_support_request_email_reuse_privacy',
        '20261025010000_prepare_email_delivery_ledger',
        '20261025020000_fence_email_provider_and_account_deletion',
        '20261025030000_fence_email_provider_and_eligibility_changes',
        '20261026010000_prepare_stock_notification_authorities',
        '20261027010000_restore_resend_webhook_receipts',
        '20261027020000_correct_email_outbox_contracts',
        '20261027030000_correct_email_eligibility_lock_order',
        '20261027040000_activate_stock_notification_rls',
        '20261028010000_prepare_favorite_authorities',
        '20261028020000_prepare_follow_authorities',
        '20261028030000_prepare_review_vote_authorities',
        '20261028040000_prepare_maker_verification_authorities',
        '20261028050000_activate_favorite_rls',
        '20261028060000_activate_follow_rls',
        '20261028070000_activate_review_vote_rls',
        '20261028080000_activate_maker_verification_rls',
        '20261030010000_prepare_block_authorities',
        '20261030020000_prepare_user_report_authorities',
        '20261030030000_prepare_seller_faq_authorities',
        '20261030040000_activate_block_rls',
        '20261030050000_activate_user_report_rls',
        '20261030060000_activate_seller_faq_rls',
        '20261101020000_narrow_service_reference_runtime_privileges',
        '20261101080000_prepare_email_service_least_privilege',
        '20261102050000_prepare_listing_domain_authorities',
        '20261102060000_activate_listing_domain_rls',
        '20261113010000_prepare_commission_domain_authorities',
        '20261113020000_activate_commission_domain_rls',
        '20261102010000_prepare_admin_audit_log_authorities',
        '20261102020000_activate_admin_audit_log_rls',
        '20261101090000_activate_email_service_least_privilege'
      )))))
  ) THEN RAISE EXCEPTION 'Expected only reviewed settled attempts'; END IF;

  IF ((clean_ci AND successes_sha='b38ab9263cbbb3fb2709f87a43d4264b2135fd34d0254776b0d6838299816479' AND reversals_sha IS NULL)
      OR (successes=480 AND successes_sha='006465ef668443fc42dee0ca8f6c0acdcc70abb6e70e89cc1b56ed8dc2448d51'
          AND reversals_sha='1f6be2546bfb220358147cc8d3990c9fa9c90736e12b06ce3598a6772a9d5d4b')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected the reviewed predecessor receipts';
  END IF;
END
$before$;

DO $preflight$
BEGIN
  IF NOT (
    current_setting('server_version_num')::integer / 10000 = 17
    OR (current_setting('server_version_num')::integer / 10000 = 16
        AND session_user = 'ci' AND current_database() = 'grainline_ci')
  ) OR NOT EXISTS (
    SELECT FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_roles r ON r.oid=p.proowner
      JOIN pg_catalog.pg_language l ON l.oid=p.prolang
    WHERE p.oid='public.grainline_order_refund_evidence_v2(text)'::regprocedure
      AND session_user=current_user AND r.rolname=current_user AND (r.rolbypassrls OR r.rolsuper)
      AND p.prokind='f' AND p.prosecdef AND NOT p.proleakproof
      AND p.proretset AND NOT p.proisstrict AND p.prorettype='record'::regtype
      AND p.provariadic=0 AND p.pronargdefaults=0 AND p.prosupport=0 AND p.protrftypes IS NULL
      AND p.procost=100 AND p.prorows=1000
      AND p.proallargtypes=ARRAY['text'::regtype,'text'::regtype,'int4'::regtype,'int8'::regtype,'int4'::regtype]::oid[]
      AND p.proargmodes=ARRAY['i','t','t','t','t']::"char"[]
      AND p.proargnames=ARRAY['p_order_id','verdict','charge_cents','receipt_cents','saved_cents']
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_proc peer
                       WHERE peer.pronamespace=p.pronamespace AND peer.proname=p.proname AND peer.oid<>p.oid)
      AND p.proconfig=ARRAY['search_path=pg_catalog']
      AND p.proparallel='s' AND p.provolatile='s' AND l.lanname='sql'
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='b6386cdb275725569a66068c0970293b31aa27c0bc65077c700ddd8a4a6ea6e1'
      AND NOT EXISTS (
        SELECT FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee<>p.proowner
      )
      AND NOT has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Unexpected refund evidence reader preflight';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.grainline_order_refund_evidence_v2(p_order_id text)
RETURNS TABLE(verdict text, charge_cents integer, receipt_cents bigint, saved_cents integer)
LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = pg_catalog
AS $evidence$
BEGIN
  -- An order without a local marker, claim or refund event has nothing to reconcile.
  IF EXISTS (
    SELECT 1 FROM public."Order" o
    WHERE o.id=p_order_id AND o."refundClaimId" IS NULL AND o."caseResolutionClaimId" IS NULL
      AND o."sellerRefundLockedAt" IS NULL AND o."sellerRefundId" IS NULL
      AND o."sellerRefundAmountCents" IS NULL
      AND (o."blockedCheckoutRefundRequiredAt" IS NULL OR o."blockedCheckoutRefundRecordedAt" IS NOT NULL)
      AND NOT EXISTS (
        SELECT FROM public."OrderPaymentEvent" e
        WHERE e."orderId"=o.id AND e."eventType"='REFUND'
      )
  ) THEN
    RETURN QUERY SELECT 'NONE'::text,NULL::integer,NULL::bigint,NULL::integer;
    RETURN;
  END IF;
  RETURN QUERY
WITH target AS (
  SELECT o.*, o."itemsSubtotalCents"::bigint + o."shippingAmountCents" +
    COALESCE(o."giftWrappingPriceCents",0) + o."taxAmountCents" AS computed
  FROM public."Order" o WHERE o.id=p_order_id
), journal AS (
  SELECT e.* FROM public."OrderPaymentEvent" e
  WHERE e."orderId"=p_order_id AND e."eventType"='REFUND'
), corroborated_local AS (
  -- A local receipt is corroboration, never an extra successful refund.
  SELECT e.id, e."stripeObjectId" AS receipt, e."amountCents" AS cents,
    e.metadata->>'localAction' AS action
  FROM journal e CROSS JOIN target o
  WHERE e."stripeObjectType"='refund' AND e."stripeObjectId"=o."sellerRefundId"
    AND e."stripeEventId"='local:'||pg_catalog.lower(e.metadata->>'localAction')||':'||e."stripeObjectId"
    AND e.status='succeeded' AND e.currency=pg_catalog.lower(o.currency)
    AND e."amountCents"=o."sellerRefundAmountCents"
    AND e.reason=CASE e.metadata->>'localAction'
      WHEN 'SELLER_REFUND_RECORDED' THEN 'seller_refund'
      WHEN 'CASE_REFUND_RECORDED' THEN 'case_resolution_refund'
      WHEN 'BLOCKED_CHECKOUT_REFUND_RECORDED' THEN 'blocked_checkout'
    END
    AND e.metadata->'refundIds'=pg_catalog.jsonb_build_array(e."stripeObjectId")
    AND EXISTS (SELECT FROM public."SystemAuditLog" a
      WHERE a."targetType"='ORDER' AND a."targetId"=o.id AND a.action=e.metadata->>'localAction'
      AND a.metadata @> pg_catalog.jsonb_build_object('orderPaymentEventId',e.id,
        'stripeRefundId',e."stripeObjectId",'amountCents',e."amountCents",'currency',e.currency))
), observed AS (
  SELECT e."stripeEventCreatedSeconds" AS observed_at,
    e."stripeObjectId" AS receipt, e."amountCents" AS cents, e.status,
    CASE WHEN pg_catalog.jsonb_typeof(e.metadata->'totalRefundedCents')='number'
      AND e.metadata->>'totalRefundedCents' ~ '^[1-9][0-9]{0,9}$'
    THEN (e.metadata->>'totalRefundedCents')::bigint END AS cumulative,
    e.metadata @> '{"localRefundEvidenceId":null,"localRefundEvidenceAction":null}'::jsonb AS independent,
    (e."stripeObjectType"='refund' AND e."stripeEventCreatedSeconds">0
     AND e."stripeEventId" ~ '^evt_[a-zA-Z0-9]+$' AND e.currency=pg_catalog.lower(o.currency)
     AND NOT (e.metadata ? 'localAction')
     AND EXISTS (SELECT FROM public."StripeWebhookEvent" w
       WHERE w.id=e."stripeEventId" AND w.type='charge.refunded'
         AND w."sourceObjectId"=o."stripeChargeId" AND w."processedAt" IS NOT NULL AND w."lastError" IS NULL)
     AND EXISTS (SELECT FROM public."SystemAuditLog" a
       WHERE a.action='STRIPE_REFUND_RECORDED' AND a."actorId"=e."stripeEventId"
         AND a."targetType"='ORDER' AND a."targetId"=o.id
         AND a.metadata @> pg_catalog.jsonb_build_object('orderPaymentEventId',e.id,
           'stripeChargeId',o."stripeChargeId",'stripeRefundId',e."stripeObjectId",
           'amountCents',e."amountCents",'currency',e.currency,'status',e.status))
     AND (e.metadata @> '{"localRefundEvidenceId":null,"localRefundEvidenceAction":null}'::jsonb
       OR EXISTS (SELECT FROM corroborated_local l
          WHERE l.id=e.metadata->>'localRefundEvidenceId' AND l.action=e.metadata->>'localRefundEvidenceAction'
            AND l.receipt=e."stripeObjectId" AND l.cents=e."amountCents" AND e.status='succeeded'))
     AND e."amountCents">0 AND e.metadata @> pg_catalog.jsonb_build_object(
       'stripeEventType','charge.refunded','chargeId',o."stripeChargeId",
       'orderTotalCents',o."chargedTotalCents",'pendingLocalRefundLock',false)
     AND ((e."stripeObjectId" ~ '^re_[a-zA-Z0-9]+$'
       AND e.metadata @> pg_catalog.jsonb_build_object(
         'latestRefundId',e."stripeObjectId",'latestRefundAmountCents',e."amountCents"))
       OR (e."stripeObjectId"='external:'||e."stripeEventId" AND e.status='refunded'
         AND e.metadata @> pg_catalog.jsonb_build_object(
           'latestRefundId',NULL,'latestRefundAmountCents',NULL,'totalRefundedCents',e."amountCents")))
    ) IS TRUE AS matched
  FROM target o CROSS JOIN journal e
  WHERE NOT EXISTS (SELECT FROM corroborated_local l WHERE l.id=e.id)
), timeline AS (
  SELECT *, pg_catalog.lag(cumulative) OVER (ORDER BY observed_at,cumulative) AS previous,
    pg_catalog.min(cumulative) OVER (PARTITION BY observed_at) AS same_time
  FROM observed
), facts AS (
  SELECT pg_catalog.count(*) AS events,
    pg_catalog.bool_and(matched AND cumulative IS NOT NULL AND cents<=cumulative
      AND same_time=cumulative AND (previous IS NULL OR previous<=cumulative)) AS coherent,
    pg_catalog.bool_and((status IN ('succeeded','refunded') AND
      (status='refunded')=(receipt LIKE 'external:%')) IS TRUE) AS confirmed,
    pg_catalog.bool_or(status='pending') AS pending,
    pg_catalog.bool_and((status IN ('pending','succeeded','refunded')) IS TRUE) AS recognized,
    (pg_catalog.array_agg(cumulative ORDER BY observed_at DESC))[1] AS latest
  FROM timeline
), receipts AS (
  SELECT receipt,pg_catalog.min(cents) AS amount,pg_catalog.min(cents)=pg_catalog.max(cents) AS consistent
  FROM observed WHERE matched AND independent AND status='succeeded' AND receipt ~ '^re_'
  GROUP BY receipt
), paid AS (
  SELECT pg_catalog.sum(amount) AS total, pg_catalog.bool_and(consistent) AS consistent FROM receipts
)
SELECT CASE
  WHEN o."refundClaimId" IS NOT NULL OR o."caseResolutionClaimId" IS NOT NULL
    OR o."sellerRefundLockedAt" IS NOT NULL
    OR (o."blockedCheckoutRefundRequiredAt" IS NOT NULL AND o."blockedCheckoutRefundRecordedAt" IS NULL)
    THEN 'REVIEW'
  WHEN f.events=0 AND o."sellerRefundId" IS NULL AND o."sellerRefundAmountCents" IS NULL THEN 'NONE'
  WHEN (f.coherent AND o."paidAt" IS NOT NULL AND o."chargedTotalCents"=o.computed
    AND o.computed>0 AND o."stripeChargeId" ~ '^ch_[a-zA-Z0-9]+$'
    AND f.latest<=o.computed) IS NOT TRUE THEN 'REVIEW'
  WHEN EXISTS (SELECT FROM corroborated_local l WHERE NOT EXISTS (
      SELECT FROM receipts r WHERE r.receipt=l.receipt AND r.amount=l.cents AND r.consistent
    )) THEN 'REVIEW'
  WHEN f.pending AND f.recognized THEN 'PENDING'
  WHEN (f.confirmed AND p.consistent AND p.total=f.latest
    AND o."sellerRefundAmountCents"=p.total
    AND EXISTS (SELECT FROM receipts WHERE receipt=o."sellerRefundId")) IS NOT TRUE THEN 'REVIEW'
  WHEN p.total=o.computed THEN 'FULL'
  ELSE 'PARTIAL'
END, CASE WHEN f.coherent AND f.latest<=o.computed AND o."stripeChargeId" ~ '^ch_[a-zA-Z0-9]+$'
          AND o."chargedTotalCents"=o.computed THEN f.latest::integer END,
     CASE WHEN p.consistent THEN p.total END, o."sellerRefundAmountCents"
FROM target o CROSS JOIN facts f CROSS JOIN paid p;
END;
$evidence$;

DO $postflight$
BEGIN
  IF NOT (
    current_setting('server_version_num')::integer / 10000 = 17
    OR (current_setting('server_version_num')::integer / 10000 = 16
        AND session_user = 'ci' AND current_database() = 'grainline_ci')
  ) OR NOT EXISTS (
    SELECT FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_roles r ON r.oid=p.proowner
      JOIN pg_catalog.pg_language l ON l.oid=p.prolang
    WHERE p.oid='public.grainline_order_refund_evidence_v2(text)'::regprocedure
      AND session_user=current_user AND r.rolname=current_user AND (r.rolbypassrls OR r.rolsuper)
      AND p.prokind='f' AND p.prosecdef AND NOT p.proleakproof
      AND p.proretset AND NOT p.proisstrict AND p.prorettype='record'::regtype
      AND p.provariadic=0 AND p.pronargdefaults=0 AND p.prosupport=0 AND p.protrftypes IS NULL
      AND p.procost=100 AND p.prorows=1000
      AND p.proallargtypes=ARRAY['text'::regtype,'text'::regtype,'int4'::regtype,'int8'::regtype,'int4'::regtype]::oid[]
      AND p.proargmodes=ARRAY['i','t','t','t','t']::"char"[]
      AND p.proargnames=ARRAY['p_order_id','verdict','charge_cents','receipt_cents','saved_cents']
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_proc peer
                       WHERE peer.pronamespace=p.pronamespace AND peer.proname=p.proname AND peer.oid<>p.oid)
      AND p.proconfig=ARRAY['search_path=pg_catalog']
      AND p.proparallel='s' AND p.provolatile='s' AND l.lanname='plpgsql'
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='c14e23a0b494936c31b041c246a01185048c2698a305570f60f864944afd9213'
      AND NOT EXISTS (
        SELECT FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee<>p.proowner
      )
      AND NOT has_function_privilege('grainline_app_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('grainline_staff_read_runtime',p.oid,'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Unexpected refund evidence reader postflight';
  END IF;
END
$postflight$;
COMMIT;

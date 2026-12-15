// These callers are present even when the package quotation switch is off.
// Pin the staged PostgreSQL 17 definitions and both login boundaries together.
// When the release owner inspects both roles, evaluate their grants by name.
// The application build always inspects the connected login.
export async function verifyRefundReadiness(client, owner, role = null) {
  const result = await client.query(`
    WITH routines AS (
      SELECT oid, proname, proowner,
        CASE WHEN proname IN ('grainline_order_staff_review_version','grainline_order_staff_review_reason',
             'grainline_order_staff_mark_reviewed_v2') THEN 'grainline_staff_read_runtime'
          WHEN proname IN ('grainline_order_staff_mark_reviewed','grainline_refund_needs_review',
             'grainline_order_refund_blocks_fulfillment',
             'grainline_refund_warning','grainline_order_seller_list_group','grainline_notification_create_core',
             'grainline_blocked_checkout_refund_claim','grainline_blocked_checkout_refund_record_core') THEN 'owner-only'
          ELSE 'grainline_app_runtime' END AS allowed
      FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (
        'grainline_blocked_checkout_refund_claim',
        'grainline_blocked_checkout_refund_record_core',
        'grainline_case_staff_resolution_finalize',
        'grainline_case_staff_resolution_prepare',
        'grainline_case_staff_resolution_provider_record',
        'grainline_case_staff_resolution_provider_recover',
        'grainline_case_staff_resolution_provider_recovery_load',
        'grainline_case_staff_resolution_provider_recovery_record',
        'grainline_case_staff_resolution_recovery_finalize',
        'grainline_notification_create_core',
        'grainline_order_payment_buyer_refund_outcomes',
        'grainline_order_payment_seller_refund_outcomes',
        'grainline_order_payment_signed_dispute_apply',
        'grainline_order_payment_signed_refund_apply',
        'grainline_order_refund_blocks_fulfillment',
        'grainline_order_refund_claim_mark_ambiguous',
        'grainline_order_refund_observe',
        'grainline_order_refund_reconcile',
        'grainline_order_seller_list_group',
        'grainline_order_staff_mark_reviewed',
        'grainline_order_staff_mark_reviewed_v2',
        'grainline_order_staff_review_reason',
        'grainline_order_staff_review_version',
        'grainline_refund_create_allowed',
        'grainline_refund_inspection_begin',
        'grainline_refund_inspection_finish',
        'grainline_refund_needs_review',
        'grainline_refund_warning',
        'grainline_seller_refund_claim',
        'grainline_seller_refund_preflight',
        'grainline_seller_refund_record',
        'grainline_stripe_checkout_refund_review'
      )
    )
    SELECT count(*)=32 AND bool_and(proowner=$1::regrole AND
        has_function_privilege(coalesce($2::name,current_user),oid,'EXECUTE')=(coalesce($2::name,current_user)::text=allowed))
      AND encode(sha256(convert_to(string_agg(pg_get_functiondef(oid), chr(10)
          ORDER BY proname COLLATE "C"),'UTF8')),'hex') =
          '9596a8d6a837462423731d4eb7fc6dea67a1a46ff31e32139b90aedd7f1a8e85'
      AND (SELECT count(*)=2 AND bool_and(relowner=$1::regrole AND relrowsecurity AND relforcerowsecurity
             AND NOT has_table_privilege(coalesce($2::name,current_user),oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             AND NOT has_any_column_privilege(coalesce($2::name,current_user),oid,'SELECT,INSERT,UPDATE,REFERENCES'))
           FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace
             AND relname IN ('RefundInspection','RefundObservation'))
      AND (SELECT count(*)=3 FROM pg_catalog.pg_attribute
           WHERE attrelid=to_regclass('public."RefundInspection"') AND attnotnull AND NOT attisdropped
             AND (attname,atttypid) IN (('conflicted','boolean'::regtype), ('holdKey','uuid'::regtype),
                                        ('scopeDigest','bytea'::regtype)))
      AND EXISTS (SELECT FROM pg_catalog.pg_attribute
           WHERE attrelid=to_regclass('public."RefundInspection"') AND NOT attisdropped AND NOT attnotnull
             AND attname='recheckStartedAt' AND atttypid='timestamptz'::regtype) AS ready
    FROM routines
  `, [owner, role]);
  if (result.rows.length !== 1 || result.rows[0].ready !== true) throw new Error("Refund readiness gate stopped");
}

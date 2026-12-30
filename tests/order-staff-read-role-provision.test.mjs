import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const script = readFileSync(
  "scripts/provision-order-staff-read-role.sql",
  "utf8",
);

test("staff-read role convergence is credential-free and fail closed", () => {
  assert.match(script, /This script never creates a role or sets a password/u);
  assert.doesNotMatch(script, /\b(?:CREATE|ALTER) ROLE\b/u);
  assert.doesNotMatch(script, /\bPASSWORD\b/u);
  assert.match(script, /\\set ON_ERROR_STOP on/u);
  assert.match(script, /current_user <> :'migration_role'/u);
  assert.match(script, /session_user <> :'migration_role'/u);
  assert.match(script, /roles must be pairwise distinct/u);
  assert.match(script, /:'staff_role' <> 'grainline_staff_read_runtime'/u);
  assert.match(script, /:'runtime_role' <> 'grainline_app_runtime'/u);
});

test("staff-read role convergence requires the restricted login posture", () => {
  for (const attribute of [
    "rolsuper",
    "rolcreatedb",
    "rolcreaterole",
    "rolinherit",
    "rolcanlogin",
    "rolreplication",
    "rolbypassrls",
  ]) {
    assert.match(script, new RegExp(`\\b${attribute}\\b`, "u"));
  }
  assert.match(script, /parent_memberships/u);
  assert.match(script, /direct_member_edges/u);
  assert.match(script, /grantor_role = 'cloud_admin'/u);
  assert.match(script, /NOT inherit_option/u);
  assert.match(script, /NOT set_option/u);
});

test("isolated staff role receives the reviewed operations and no tables", () => {
  assert.match(
    script,
    /optional_user_seller_timeline[\s\S]*grainline_user_staff_seller_timeline"\(text, text\)[\s\S]*grainline_staff_marketplace_activity"\(text\)[\s\S]*GRANT EXECUTE ON FUNCTION/u,
  );
  assert.match(
    script,
    /AS user_seller_timeline_candidate\(function_signature\)[\s\S]*unexpected_definer_authority/u,
  );
  assert.equal(
    (script.match(/grainline_user_staff_seller_timeline"\(text, text\)/gu) ?? []).length,
    2,
  );
  assert.equal(
    (script.match(/grainline_staff_marketplace_activity"\(text\)/gu) ?? []).length,
    2,
  );
  for (const signature of [
    "grainline_order_staff_page_v2\\(text, text, integer, integer\\)",
    "grainline_order_staff_detail_v2\\(text, text\\)",
    "grainline_order_staff_mark_reviewed\\(text, text\\)",
    "grainline_order_staff_record_label_voided\\(text, text\\)",
    "grainline_order_staff_append_note\\(text, text, text\\)",
    "grainline_order_staff_capability_mint\\(text, text, text, jsonb\\)",
    "grainline_user_staff_directory_count\\(text, text\\)",
    "grainline_user_staff_directory_page\\(text, text, integer\\)",
    "grainline_user_staff_exact_email_target\\(text, text\\)",
    "grainline_user_staff_report_labels\\(text, text\\[\\]\\)",
    "grainline_user_staff_admin_labels\\(text, text\\[\\]\\)",
    "grainline_user_staff_email_recipient\\(text, text, text\\)",
    "grainline_user_staff_ban_target\\(text, text\\)",
    "grainline_user_staff_capability_mint\\(text, text, text, timestamp without time zone\\)",
    "grainline_user_ban_repair_target\\(text, text\\)",
    "grainline_seller_guild_staff_roster\\(text, text\\)",
    "grainline_seller_guild_staff_master_pending\\(text\\)",
    "grainline_seller_guild_staff_transition\\(text, text, text, text, text, boolean\\)",
    "grainline_seller_staff_feature_transition\\(text, text, text\\)",
    "grainline_seller_staff_listing_review_transition\\(text, text, text, text\\)",
    "grainline_seller_staff_listing_detail_profile\\(text, text\\)",
    "grainline_seller_staff_broadcast_targets\\(text, text\\[\\]\\)",
    "grainline_seller_staff_report_targets\\(text, text\\[\\]\\)",
    "grainline_seller_staff_verification_target\\(text, text\\)",
    "grainline_seller_staff_orderability_state\\(text, text\\)",
  ]) {
    assert.match(
      script,
      new RegExp(`GRANT EXECUTE ON FUNCTION\\s+public\\.${signature}`, "u"),
    );
  }
  assert.match(
    script,
    /GRANT EXECUTE ON FUNCTION\s+public\.grainline_user_clerk_lifecycle_repair_enqueue\(text, text\),\s+public\.grainline_user_clerk_lifecycle_claim\(text\),\s+public\.grainline_user_clerk_lifecycle_complete\(text, bigint, uuid\),\s+public\.grainline_user_clerk_lifecycle_fail\(text, bigint, uuid, text\),\s+public\.grainline_user_clerk_lifecycle_health\(timestamp without time zone\)\s+TO :"staff_role"/u,
  );
  for (const signature of [
    'public."grainline_maker_verification_staff_pending_count"(text)',
    'public."grainline_maker_verification_staff_pending_page"(text, timestamp without time zone, text, integer)',
    'public."grainline_seller_guild_staff_master_pending_count"(text)',
    'public."grainline_seller_guild_staff_master_pending_page"(text, timestamp without time zone, text, integer)',
    'public."grainline_seller_guild_staff_roster_count"(text, text)',
    'public."grainline_seller_guild_staff_roster_page"(text, text, timestamp without time zone, text, integer)',
  ]) {
    assert.match(script, new RegExp(signature.replace(/[()]/gu, "\\$&"), "u"));
  }
  assert.match(script, /maker_verification_candidate\(function_signature\)/u);
  assert.match(script, /candidate_state\.installed_count > 0/u);
  assert.match(script, /WHERE pg_catalog\.to_regprocedure\(function_signature\) IS NOT NULL;/u);
  for (const signature of [
    'public."grainline_user_report_staff_open_count"(text)',
    'public."grainline_user_report_staff_open_page"(text, timestamp without time zone, text, integer)',
    'public."grainline_user_report_staff_top_reporters"(text, timestamp without time zone, integer)',
    'public."grainline_user_report_staff_resolve"(text, text, text, text)',
  ]) {
    assert.match(
      script,
      new RegExp(signature.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"),
    );
  }
  assert.match(script, /optional_user_report_staff/u);
  assert.match(script, /WITH refund_reader\(signature, audience\)[\s\S]*?'public\.grainline_order_staff_page_v3\(text,text,integer,integer\)', 'staff'/u);
  assert.match(script, /FROM inspected WHERE \(SELECT complete FROM ready\) AND audience = 'staff'/u);
  assert.match(script, /expected\(function_signature\)[\s\S]*?SELECT 'public\.grainline_order_staff_page_v3\(text,text,integer,integer\)'/u);
  assert.equal(
    (script.match(/GRANT EXECUTE ON FUNCTION/gu) ?? []).length,
    32 + Number(script.includes("WITH optional_admin_audit_staff")),
  );
  assert.doesNotMatch(script, /GRANT EXECUTE ON FUNCTION[\s\S]*grainline_order_staff_page\(text/u);
  assert.match(script, /REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public/u);
  assert.match(script, /REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public/u);
  assert.match(script, /REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public/u);
  assert.match(script, /aclexplode\(attribute\.attacl\)/u);
  assert.match(script, /has_column_privilege/u);
  assert.match(script, /pg_default_acl/u);
  assert.match(script, /unexpected_definer_authority/u);
  assert.match(script, /runtime_execute OR public_execute/u);
  assert.match(script, /acl\.grantee = 0 AND acl\.privilege_type = 'EXECUTE'/u);
  assert.doesNotMatch(script, /has_function_privilege\(\s*'PUBLIC'/u);
  assert.match(script, /CASE WHEN class\.relkind = 'S' THEN pg_catalog\.has_sequence_privilege/u);
});

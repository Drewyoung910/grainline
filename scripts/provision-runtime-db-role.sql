-- Grainline least-privilege runtime-role grants.
--
-- Run this only against staging first, from the same environment/secret set
-- that will run migrations:
--
--   psql "$DIRECT_URL" \
--     -v runtime_role=grainline_app_runtime \
--     -v migration_role=grainline_migration_owner \
--     -f scripts/provision-runtime-db-role.sql
--
-- The runtime role must already exist with a secret managed outside git:
--
--   CREATE ROLE grainline_app_runtime
--     LOGIN PASSWORD '[REDACTED]'
--     NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
--
-- Do not replace the explicit table allowlist below with GRANT ON ALL TABLES.
-- Default privileges intentionally apply to future tables, so migrations that
-- create non-model public tables must either add them to the grant audit
-- inventory or REVOKE runtime access in the same migration.

\set ON_ERROR_STOP on

\if :{?runtime_role}
\else
\echo 'missing required psql variable: -v runtime_role=grainline_app_runtime'
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif

\if :{?migration_role}
\else
\echo 'missing required psql variable: -v migration_role=grainline_migration_owner'
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif

WITH failure AS (
  SELECT format(
    'expected current_user and session_user to equal migration role %s, got current_user=%s session_user=%s',
    :'migration_role',
    current_user,
    session_user
  ) AS message
  WHERE current_user <> :'migration_role' OR session_user <> :'migration_role'
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '') AS grainline_role_provisioning_failure;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

WITH failure AS (
  SELECT format('runtime role %s does not exist', :'runtime_role') AS message
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'runtime_role')
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '') AS grainline_role_provisioning_failure;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

WITH failure AS (
  SELECT format('migration role %s does not exist', :'migration_role') AS message
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'migration_role')
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '') AS grainline_role_provisioning_failure;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

WITH failure AS (
  SELECT format('runtime role %s must differ from migration role %s', :'runtime_role', :'migration_role')
    AS message
  WHERE :'runtime_role' = :'migration_role'
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '') AS grainline_role_provisioning_failure;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

WITH failure AS (
  SELECT format(
    'runtime role %s has disallowed role attributes: %s',
    rolname,
    concat_ws(
      ', ',
      CASE WHEN rolsuper THEN 'SUPERUSER' END,
      CASE WHEN rolcreatedb THEN 'CREATEDB' END,
      CASE WHEN rolcreaterole THEN 'CREATEROLE' END,
      CASE WHEN rolreplication THEN 'REPLICATION' END,
      CASE WHEN rolbypassrls THEN 'BYPASSRLS' END
    )
  ) AS message
  FROM pg_roles
  WHERE rolname = :'runtime_role'
    AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '') AS grainline_role_provisioning_failure;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

-- The production runtime principal must be able to authenticate, while
-- NOINHERIT ensures any future accidental membership does not become an
-- implicit privilege path before the membership-free guard catches it.
BEGIN;

SELECT format('ALTER ROLE %I LOGIN NOINHERIT', :'runtime_role');
\gexec

WITH RECURSIVE memberships AS (
    SELECT parent.oid, parent.rolname
      FROM pg_auth_members m
      JOIN pg_roles child ON child.oid = m.member
      JOIN pg_roles parent ON parent.oid = m.roleid
     WHERE child.rolname = :'runtime_role'
    UNION
    SELECT parent.oid, parent.rolname
      FROM memberships current_membership
      JOIN pg_auth_members m ON m.member = current_membership.oid
      JOIN pg_roles parent ON parent.oid = m.roleid
), failure AS (
  SELECT format('runtime role %s is member of role %s', :'runtime_role', rolname) AS message
  FROM memberships
  ORDER BY rolname
  LIMIT 1
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '') AS grainline_role_provisioning_failure;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

GRANT USAGE ON SCHEMA public TO :"runtime_role";
REVOKE CREATE ON SCHEMA public FROM :"runtime_role";
SELECT format('REVOKE CREATE ON DATABASE %I FROM %I', current_database(), :'runtime_role');
\gexec

-- Converge historical direct grants without relying on a version-specific list
-- of table privileges. PostgreSQL 17 added MAINTAIN, for example. Public grants
-- are intentionally not mutated here; the grant audit fails if they widen the
-- runtime role and requires an explicit reviewed PUBLIC change.
WITH runtime_role AS (
  SELECT oid
    FROM pg_roles
   WHERE rolname = :'runtime_role'
), listing_domain_activation AS (
  SELECT pg_catalog.count(*) = 1
    AND pg_catalog.count(*) FILTER (
      WHERE checksum = '49b7c1700d4db1cc6434a6bcaa2e6577df6c31fb762737553cfee62034c5b168'
        AND finished_at IS NOT NULL
        AND rolled_back_at IS NULL
        AND applied_steps_count IN (0, 1)
    ) = 1 AS applied
  FROM public._prisma_migrations
  WHERE migration_name = '20261102060000_activate_listing_domain_rls'
), column_grants AS (
  SELECT
    n.nspname,
    c.relname,
    upper(acl.privilege_type) AS privilege_type,
    string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum) AS columns
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid
  CROSS JOIN runtime_role
  CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND a.attnum > 0
    AND NOT a.attisdropped
    AND acl.grantee = runtime_role.oid
    -- The Listing activation deliberately replaces table-level SELECT with
    -- 51 reviewed column grants. Preserve those grants until the exact
    -- ledger, policy, table and column posture gate below has verified them;
    -- otherwise this generic cleanup would erase the evidence immediately
    -- before checking it. Checksum-drifted or partial ledger rows are not
    -- exempt and still fail closed in the later activation gate.
    AND NOT (
      (SELECT applied FROM listing_domain_activation)
      AND c.relname IN (
        'Listing', 'Photo', 'ListingVariantGroup', 'ListingVariantOption'
      )
    )
  GROUP BY n.nspname, c.relname, upper(acl.privilege_type)
)
SELECT format(
  'REVOKE %s (%s) ON TABLE %I.%I FROM %I',
  privilege_type,
  columns,
  nspname,
  relname,
  :'runtime_role'
)
FROM column_grants
ORDER BY nspname, relname, privilege_type;
\gexec

WITH runtime_role AS (
  SELECT oid
    FROM pg_roles
   WHERE rolname = :'runtime_role'
), unexpected AS (
  SELECT
    n.nspname,
    c.relname,
    string_agg(DISTINCT upper(acl.privilege_type), ', ' ORDER BY upper(acl.privilege_type)) AS privileges
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN runtime_role
  CROSS JOIN LATERAL aclexplode(
    COALESCE(c.relacl, acldefault('r', c.relowner))
  ) AS acl
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND acl.grantee = runtime_role.oid
    AND NOT (upper(acl.privilege_type) = ANY (ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']))
  GROUP BY n.nspname, c.relname
)
SELECT format(
  'REVOKE %s ON TABLE %I.%I FROM %I',
  privileges,
  nspname,
  relname,
  :'runtime_role'
)
FROM unexpected
ORDER BY nspname, relname;
\gexec

WITH runtime_role AS (
  SELECT oid
    FROM pg_roles
   WHERE rolname = :'runtime_role'
), grant_options AS (
  SELECT
    n.nspname,
    c.relname,
    string_agg(DISTINCT upper(acl.privilege_type), ', ' ORDER BY upper(acl.privilege_type)) AS privileges
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN runtime_role
  CROSS JOIN LATERAL aclexplode(
    COALESCE(c.relacl, acldefault('r', c.relowner))
  ) AS acl
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND acl.grantee = runtime_role.oid
    AND acl.is_grantable
  GROUP BY n.nspname, c.relname
)
SELECT format(
  'REVOKE GRANT OPTION FOR %s ON TABLE %I.%I FROM %I',
  privileges,
  nspname,
  relname,
  :'runtime_role'
)
FROM grant_options
ORDER BY nspname, relname;
\gexec

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public."AccountDeletionSideEffect",
  public."AdminAuditLog",
  public."Block",
  public."BlogComment",
  public."BlogPost",
  public."Cart",
  public."CartItem",
  public."Case",
  public."CaseMessage",
  public."CaseMessageAttachment",
  public."CheckoutStockReservation",
  public."ClerkWebhookEvent",
  public."CommissionInterest",
  public."CommissionRequest",
  public."Conversation",
  public."CronRun",
  public."DirectUpload",
  public."EmailFailureCount",
  public."EmailOutbox",
  public."EmailSuppression",
  public."Favorite",
  public."Follow",
  public."FoundingMakerGrant",
  public."Listing",
  public."ListingVariantGroup",
  public."ListingVariantOption",
  public."ListingViewDaily",
  public."MakerVerification",
  public."Message",
  public."Metro",
  public."NewsletterSubscriber",
  public."Notification",
  public."Order",
  public."OrderItem",
  public."OrderPaymentEvent",
  public."OrderShippingRateQuote",
  public."Photo",
  public."ResendWebhookEvent",
  public."Review",
  public."ReviewPhoto",
  public."ReviewVote",
  public."SavedBlogPost",
  public."SavedSearch",
  public."SellerBroadcast",
  public."SellerFaq",
  public."SellerMetrics",
  public."SellerPayoutEvent",
  public."SellerProfile",
  public."SellerProfileViewDaily",
  public."SellerRatingSummary",
  public."SiteConfig",
  public."SiteMetricsSnapshot",
  public."StockNotification",
  public."StripeWebhookEvent",
  public."SupportRequest",
  public."SystemAuditLog",
  public."User",
  public."UserEmailAddress",
  public."UserReport"
TO :"runtime_role";

-- Listing-domain activation replaces ordinary table CRUD with reviewed column
-- reads and SECURITY DEFINER authorities. The broad compatibility grant above
-- must remain for pre-activation databases, but every provisioning replay
-- after the exact activation ledger entry must converge back to that posture.
-- Refuse partial or checksum-drifted ledger rows before changing any grant.
WITH listing_domain_activation_ledger AS (
  SELECT
    pg_catalog.count(*)::integer AS row_count,
    pg_catalog.count(*) FILTER (
      WHERE checksum = '49b7c1700d4db1cc6434a6bcaa2e6577df6c31fb762737553cfee62034c5b168'
        AND finished_at IS NOT NULL
        AND rolled_back_at IS NULL
        AND applied_steps_count IN (0, 1)
    )::integer AS exact_count
  FROM public._prisma_migrations
  WHERE migration_name = '20261102060000_activate_listing_domain_rls'
), listing_domain_expected_policy(
  table_name, policy_name, using_md5
) AS (
  VALUES
    ('Listing', 'listing_public_select',
     '47cfaee29e837cf1223a23f44ef17cee'),
    ('Photo', 'photo_public_select',
     '11b4cd755c0824418f1918d11b1e9482'),
    ('ListingVariantGroup', 'listing_variant_group_public_select',
     '7608345f967a6cbfe9bfd685b357acd3'),
    ('ListingVariantOption', 'listing_variant_option_public_select',
     '0447f238bd35b7f549f4c9a7d6484699')
), listing_domain_expected_column(table_name, column_name) AS (
  VALUES
    ('Listing', 'id'), ('Listing', 'sellerId'), ('Listing', 'title'),
    ('Listing', 'description'), ('Listing', 'priceCents'),
    ('Listing', 'currency'), ('Listing', 'status'),
    ('Listing', 'createdAt'), ('Listing', 'updatedAt'),
    ('Listing', 'archivedAt'), ('Listing', 'videoUrl'),
    ('Listing', 'tags'), ('Listing', 'processingTimeMinDays'),
    ('Listing', 'processingTimeMaxDays'), ('Listing', 'listingType'),
    ('Listing', 'stockQuantity'), ('Listing', 'shipsWithinDays'),
    ('Listing', 'category'), ('Listing', 'clickCount'),
    ('Listing', 'viewCount'), ('Listing', 'isPrivate'),
    ('Listing', 'cityMetroId'), ('Listing', 'metroId'),
    ('Listing', 'qualityScore'), ('Listing', 'materials'),
    ('Listing', 'metaDescription'), ('Listing', 'productHeightIn'),
    ('Listing', 'productLengthIn'), ('Listing', 'productWidthIn'),
    ('Listing', 'sellerPubliclyOrderable'),
    ('Listing', 'sellerDisplayName'),
    ('Listing', 'sellerDisplayNameNormalized'),
    ('Listing', 'sellerAverageRating'), ('Listing', 'sellerReviewCount'),
    ('Listing', 'favoriteCount'),
    ('Photo', 'id'), ('Photo', 'listingId'), ('Photo', 'url'),
    ('Photo', 'altText'), ('Photo', 'sortOrder'), ('Photo', 'createdAt'),
    ('ListingVariantGroup', 'id'), ('ListingVariantGroup', 'listingId'),
    ('ListingVariantGroup', 'name'), ('ListingVariantGroup', 'sortOrder'),
    ('ListingVariantOption', 'id'), ('ListingVariantOption', 'groupId'),
    ('ListingVariantOption', 'label'),
    ('ListingVariantOption', 'priceAdjustCents'),
    ('ListingVariantOption', 'sortOrder'),
    ('ListingVariantOption', 'inStock')
), listing_domain_runtime_role AS (
  SELECT oid
  FROM pg_catalog.pg_roles
  WHERE rolname = :'runtime_role'
), listing_domain_table_state AS (
  SELECT
    relation.relname,
    relation.relrowsecurity,
    relation.relforcerowsecurity,
    pg_catalog.count(policy.oid)::integer AS policy_count,
    pg_catalog.count(policy.oid) FILTER (
      WHERE policy.polname = expected.policy_name
        AND policy.polcmd = 'r'
        AND policy.polpermissive
        AND policy.polroles = ARRAY[
          (SELECT oid FROM listing_domain_runtime_role)
        ]::oid[]
        AND policy.polwithcheck IS NULL
        AND pg_catalog.md5(
          pg_catalog.pg_get_expr(policy.polqual, policy.polrelid)
        ) = expected.using_md5
    )::integer AS exact_policy_count
  FROM pg_catalog.pg_class AS relation
  JOIN pg_catalog.pg_namespace AS namespace
    ON namespace.oid = relation.relnamespace
  JOIN listing_domain_expected_policy AS expected
    ON expected.table_name = relation.relname
  LEFT JOIN pg_catalog.pg_policy AS policy
    ON policy.polrelid = relation.oid
  WHERE namespace.nspname = 'public'
    AND relation.relname IN (
      'Listing', 'Photo', 'ListingVariantGroup', 'ListingVariantOption'
    )
    AND relation.relkind = 'r'
  GROUP BY relation.relname, relation.relrowsecurity,
           relation.relforcerowsecurity, expected.policy_name,
           expected.using_md5
), listing_domain_column_acl_state AS (
  SELECT
    pg_catalog.count(acl.privilege_type)::integer AS acl_count,
    pg_catalog.count(acl.privilege_type) FILTER (
      WHERE expected.column_name IS NOT NULL
        AND acl.grantee = (SELECT oid FROM listing_domain_runtime_role)
        AND acl.privilege_type = 'SELECT'
        AND NOT acl.is_grantable
    )::integer AS exact_acl_count
  FROM pg_catalog.pg_class AS relation
  JOIN pg_catalog.pg_namespace AS namespace
    ON namespace.oid = relation.relnamespace
  JOIN pg_catalog.pg_attribute AS attribute
    ON attribute.attrelid = relation.oid
   AND attribute.attnum > 0
   AND NOT attribute.attisdropped
  CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS acl
  LEFT JOIN listing_domain_expected_column AS expected
    ON expected.table_name = relation.relname
   AND expected.column_name = attribute.attname
  WHERE namespace.nspname = 'public'
    AND relation.relname IN (
      'Listing', 'Photo', 'ListingVariantGroup', 'ListingVariantOption'
    )
), listing_domain_table_acl_state AS (
  SELECT pg_catalog.bool_or(
    acl.grantee NOT IN (
      relation.relowner,
      (SELECT oid FROM listing_domain_runtime_role)
    )
    OR (
      acl.grantee = (SELECT oid FROM listing_domain_runtime_role)
      AND (
        acl.privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
        OR acl.is_grantable
      )
    )
  ) AS drifted
  FROM pg_catalog.pg_class AS relation
  JOIN pg_catalog.pg_namespace AS namespace
    ON namespace.oid = relation.relnamespace
  CROSS JOIN LATERAL pg_catalog.aclexplode(
    COALESCE(
      relation.relacl,
      pg_catalog.acldefault('r', relation.relowner)
    )
  ) AS acl
  WHERE namespace.nspname = 'public'
    AND relation.relname IN (
      'Listing', 'Photo', 'ListingVariantGroup', 'ListingVariantOption'
    )
    AND relation.relkind = 'r'
), listing_domain_posture AS (
  SELECT
    pg_catalog.count(*) = 4
      AND pg_catalog.bool_and(
        relrowsecurity AND relforcerowsecurity
        AND policy_count = 1 AND exact_policy_count = 1
      )
      AND (SELECT column_acl.acl_count = 51
           FROM listing_domain_column_acl_state AS column_acl)
      AND (SELECT column_acl.exact_acl_count = 51
           FROM listing_domain_column_acl_state AS column_acl)
      AND NOT COALESCE(
        (SELECT table_acl.drifted
         FROM listing_domain_table_acl_state AS table_acl),
        false
      ) AS active,
    pg_catalog.count(*) = 4
      AND pg_catalog.bool_and(
        NOT relrowsecurity AND NOT relforcerowsecurity
        AND policy_count = 0
      )
      AND (SELECT column_acl.acl_count = 0
           FROM listing_domain_column_acl_state AS column_acl)
      AND NOT COALESCE(
        (SELECT table_acl.drifted
         FROM listing_domain_table_acl_state AS table_acl),
        false
      ) AS clean_predecessor
  FROM listing_domain_table_state
), failure AS (
  SELECT
    'Listing-domain activation ledger or table posture drifted; refusing runtime-role provisioning'
      AS message
  FROM listing_domain_activation_ledger
  CROSS JOIN listing_domain_posture
  WHERE (row_count <> 0 AND (row_count <> 1 OR exact_count <> 1))
     OR (active AND exact_count <> 1)
     OR (NOT active AND NOT clean_predecessor)
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((
    SELECT exact_count = 1 AND active
    FROM listing_domain_activation_ledger
    CROSS JOIN listing_domain_posture
  ), false) AS grainline_listing_domain_activation_applied;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_listing_domain_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_listing_domain_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :grainline_listing_domain_activation_applied
REVOKE ALL ON TABLE
  public."Listing",
  public."Photo",
  public."ListingVariantGroup",
  public."ListingVariantOption"
FROM PUBLIC, :"runtime_role";

GRANT SELECT (
  "id", "sellerId", "title", "description", "priceCents", "currency",
  "status", "createdAt", "updatedAt", "archivedAt", "videoUrl", "tags",
  "processingTimeMinDays", "processingTimeMaxDays", "listingType",
  "stockQuantity", "shipsWithinDays", "category", "clickCount", "viewCount",
  "isPrivate", "cityMetroId", "metroId", "qualityScore", "materials",
  "metaDescription", "productHeightIn", "productLengthIn", "productWidthIn",
  "sellerPubliclyOrderable", "sellerDisplayName",
  "sellerDisplayNameNormalized", "sellerAverageRating", "sellerReviewCount",
  "favoriteCount"
) ON TABLE public."Listing" TO :"runtime_role";

GRANT SELECT (
  "id", "listingId", "url", "altText", "sortOrder", "createdAt"
) ON TABLE public."Photo" TO :"runtime_role";

GRANT SELECT (
  "id", "listingId", "name", "sortOrder"
) ON TABLE public."ListingVariantGroup" TO :"runtime_role";

GRANT SELECT (
  "id", "groupId", "label", "priceAdjustCents", "sortOrder", "inStock"
) ON TABLE public."ListingVariantOption" TO :"runtime_role";
\endif
\unset grainline_listing_domain_activation_applied

-- These service/reference tables have no user-row ownership boundary. Preserve
-- predecessor CRUD until the exact privilege migration is durably recorded;
-- afterwards every provisioning replay must converge to the reviewed exact
-- operations. Refuse a partial or checksum-drifted ledger row before changing
-- any grant.
WITH service_reference_least_privilege_ledger AS (
  SELECT
    pg_catalog.count(*)::integer AS row_count,
    pg_catalog.count(*) FILTER (
      WHERE checksum = '5ae6d88826690ae5f0a653c02c87ae28fc76bb9f3609119402b2590594edbc6c'
        AND finished_at IS NOT NULL
        AND rolled_back_at IS NULL
        AND applied_steps_count IN (0, 1)
    )::integer AS exact_count
  FROM public._prisma_migrations
  WHERE migration_name =
    '20261101020000_narrow_service_reference_runtime_privileges'
), failure AS (
  SELECT
    'service/reference least-privilege migration ledger drifted; refusing runtime-role provisioning'
      AS message
  FROM service_reference_least_privilege_ledger
  WHERE row_count <> 0 AND (row_count <> 1 OR exact_count <> 1)
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((
    SELECT exact_count = 1
    FROM service_reference_least_privilege_ledger
  ), false) AS grainline_service_reference_least_privilege_applied;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_service_reference_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_service_reference_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :grainline_service_reference_least_privilege_applied
REVOKE ALL ON TABLE
  public."FoundingMakerGrant",
  public."Metro",
  public."SiteConfig",
  public."SiteMetricsSnapshot",
  public."SystemAuditLog"
FROM PUBLIC, :"runtime_role";

GRANT SELECT ON TABLE
  public."FoundingMakerGrant",
  public."Metro",
  public."SiteConfig",
  public."SiteMetricsSnapshot",
  public."SystemAuditLog"
TO :"runtime_role";

GRANT INSERT ON TABLE
  public."Metro",
  public."SiteMetricsSnapshot",
  public."SystemAuditLog"
TO :"runtime_role";

GRANT UPDATE ON TABLE
  public."Metro",
  public."SiteMetricsSnapshot"
TO :"runtime_role";
\endif
\unset grainline_service_reference_least_privilege_applied

-- These private email-service tables intentionally use fixed-purpose
-- SECURITY DEFINER operations instead of row policies. Preserve predecessor
-- CRUD until the exact activation is durably recorded; afterwards every role
-- provisioning replay must converge back to zero direct table or column
-- authority. Refuse a partial or checksum-drifted ledger row before touching
-- the grants.
WITH email_service_least_privilege_ledger AS (
  SELECT
    pg_catalog.count(*)::integer AS row_count,
    pg_catalog.count(*) FILTER (
      WHERE checksum = 'cfcdc7a36d2378910681f0992adc719d4645fe123c212372c274900ce2447ecf'
        AND finished_at IS NOT NULL
        AND rolled_back_at IS NULL
        AND applied_steps_count IN (0, 1)
        AND pg_catalog.strpos(
          COALESCE(logs, ''),
          'GRAINLINE_EMERGENCY_ROLLBACK:email_service_v1'
        ) = 0
    )::integer AS exact_active_count,
    pg_catalog.count(*) FILTER (
      WHERE checksum = 'cfcdc7a36d2378910681f0992adc719d4645fe123c212372c274900ce2447ecf'
        AND finished_at IS NOT NULL
        AND rolled_back_at IS NULL
        AND applied_steps_count IN (0, 1)
        AND pg_catalog.strpos(
          COALESCE(logs, ''),
          'GRAINLINE_EMERGENCY_ROLLBACK:email_service_v1'
        ) > 0
    )::integer AS exact_emergency_rollback_count,
    pg_catalog.count(*) FILTER (
      WHERE checksum = 'cfcdc7a36d2378910681f0992adc719d4645fe123c212372c274900ce2447ecf'
        AND finished_at IS NOT NULL
        AND rolled_back_at IS NOT NULL
        AND applied_steps_count IN (0, 1)
    )::integer AS exact_rolled_back_count
  FROM public._prisma_migrations
  WHERE migration_name =
    '20261101090000_activate_email_service_least_privilege'
), failure AS (
  SELECT
    'email-service least-privilege activation ledger drifted; refusing runtime-role provisioning'
      AS message
  FROM email_service_least_privilege_ledger
  WHERE row_count <> 0
    AND (
      row_count <> 1
      OR exact_active_count
         + exact_emergency_rollback_count
         + exact_rolled_back_count <> 1
    )
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((
    SELECT exact_active_count = 1
    FROM email_service_least_privilege_ledger
  ), false) AS grainline_email_service_least_privilege_applied,
  COALESCE((
    SELECT exact_emergency_rollback_count + exact_rolled_back_count = 1
    FROM email_service_least_privilege_ledger
  ), false) AS grainline_email_service_predecessor_helper_required;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_email_service_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_email_service_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :grainline_email_service_least_privilege_applied
REVOKE ALL ON TABLE
  public."NewsletterSubscriber",
  public."EmailSuppression",
  public."ResendWebhookEvent",
  public."EmailOutbox",
  public."EmailFailureCount"
FROM PUBLIC, :"runtime_role";

WITH target AS (
  SELECT
    class.relname AS table_name,
    pg_catalog.string_agg(
      pg_catalog.format('%I', attribute.attname),
      ', '
      ORDER BY attribute.attnum
    ) AS column_list
  FROM pg_catalog.pg_class AS class
  JOIN pg_catalog.pg_namespace AS namespace
    ON namespace.oid = class.relnamespace
  JOIN pg_catalog.pg_attribute AS attribute
    ON attribute.attrelid = class.oid
   AND attribute.attnum > 0
   AND NOT attribute.attisdropped
  WHERE namespace.nspname = 'public'
    AND class.relname = ANY (ARRAY[
      'NewsletterSubscriber',
      'EmailSuppression',
      'ResendWebhookEvent',
      'EmailOutbox',
      'EmailFailureCount'
    ]::text[])
  GROUP BY class.relname
)
SELECT pg_catalog.format(
  'REVOKE SELECT (%1$s), INSERT (%1$s), UPDATE (%1$s), REFERENCES (%1$s) ON TABLE public.%2$I FROM PUBLIC, %3$I',
  column_list,
  table_name,
  :'runtime_role'
)
FROM target
ORDER BY table_name;
\gexec
\endif
\unset grainline_email_service_least_privilege_applied

-- Public SellerProfile keeps compatible predecessor CRUD only while RLS is
-- cleanly off. Once the reviewed policyless ENABLE (or later FORCE) posture is
-- present, every provisioning replay must re-close direct table authority.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'SellerProfile'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND policy_count = 0) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'SellerProfile RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS seller_profile_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_seller_profile_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_seller_profile_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :seller_profile_rls_active
REVOKE ALL ON TABLE public."SellerProfile"
  FROM PUBLIC, :"runtime_role";
\endif
\unset seller_profile_rls_active

-- SupportRequest keeps compatible predecessor CRUD only while RLS is cleanly
-- off. Once policyless ENABLE (or later FORCE) is present, provisioning must
-- preserve zero direct table authority and leave access on the reviewed
-- purpose-bound functions below.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'SupportRequest'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND policy_count = 0) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'SupportRequest RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS support_request_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_support_request_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_support_request_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :support_request_rls_active
REVOKE ALL ON TABLE public."SupportRequest"
  FROM PUBLIC, :"runtime_role";
\endif
\unset support_request_rls_active

-- MakerVerification keeps compatible predecessor CRUD only while RLS is
-- cleanly off. The reviewed activation is policyless ENABLE plus FORCE, so a
-- provisioning replay must preserve zero direct table authority afterwards.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'MakerVerification'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(
        relrowsecurity AND relforcerowsecurity AND policy_count = 0
      ) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'MakerVerification RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS maker_verification_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_maker_verification_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_maker_verification_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :maker_verification_rls_active
REVOKE ALL ON TABLE public."MakerVerification"
  FROM PUBLIC, :"runtime_role";
\endif
\unset maker_verification_rls_active

-- Block, UserReport and SellerFaq share one reviewed policyless activation
-- batch. A provisioning replay may preserve predecessor CRUD only while each
-- table is cleanly unprotected; after activation it must restore zero direct
-- authority. Refuse every partial posture before changing grants.
DO $grainline_block_report_seller_faq_provisioning_posture$
DECLARE
  expected_table text;
  row_security boolean;
  force_row_security boolean;
  policy_count bigint;
BEGIN
  FOREACH expected_table IN ARRAY ARRAY['Block', 'UserReport', 'SellerFaq']
  LOOP
    SELECT
      class.relrowsecurity,
      class.relforcerowsecurity,
      (SELECT pg_catalog.count(*)
         FROM pg_catalog.pg_policy AS policy
        WHERE policy.polrelid = class.oid)
      INTO row_security, force_row_security, policy_count
      FROM pg_catalog.pg_class AS class
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = class.relnamespace
     WHERE namespace.nspname = 'public'
       AND class.relname = expected_table
       AND class.relkind = 'r';

    IF NOT FOUND OR NOT (
      (
        NOT row_security
        AND NOT force_row_security
        AND policy_count = 0
      )
      OR (
        row_security
        AND force_row_security
        AND policy_count = 0
      )
    ) THEN
      RAISE EXCEPTION
        '% RLS is partially or unexpectedly configured; refusing runtime-role provisioning',
        expected_table;
    END IF;
  END LOOP;
END
$grainline_block_report_seller_faq_provisioning_posture$;

WITH activated(table_name) AS (
  SELECT class.relname
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = ANY (ARRAY['Block', 'UserReport', 'SellerFaq'])
     AND class.relkind = 'r'
     AND class.relrowsecurity
     AND class.relforcerowsecurity
     AND NOT EXISTS (
       SELECT 1
         FROM pg_catalog.pg_policy AS policy
        WHERE policy.polrelid = class.oid
     )
)
SELECT format(
  'REVOKE ALL ON TABLE public.%I FROM PUBLIC, %I',
  table_name,
  :'runtime_role'
)
  FROM activated
 ORDER BY table_name;
\gexec

-- OrderItem and OrderShippingRateQuote remain separate from the Core Order RLS
-- release, but the application no longer needs ordinary table access. Preserve
-- predecessor grants until the exact runtime-lock migration is durably applied;
-- afterwards every provisioning rerun must re-close both tables. Refuse a
-- partial or checksum-drifted ledger row before changing their grants.
WITH order_item_quote_runtime_lock_ledger AS (
  SELECT
    pg_catalog.count(*)::integer AS row_count,
    pg_catalog.count(*) FILTER (
      WHERE checksum = '32c085b262400201864e6bfb7d32829b886b99a48771f62da141352c1c8bab99'
        AND finished_at IS NOT NULL
        AND rolled_back_at IS NULL
        AND applied_steps_count = 1
    )::integer AS exact_count
  FROM public._prisma_migrations
  WHERE migration_name =
    '20260929130000_revoke_order_item_shipping_quote_runtime_access'
), failure AS (
  SELECT
    'Order item/quote runtime-lock ledger drifted; refusing runtime-role provisioning'
      AS message
  FROM order_item_quote_runtime_lock_ledger
  WHERE row_count <> 0 AND (row_count <> 1 OR exact_count <> 1)
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((
    SELECT exact_count = 1
    FROM order_item_quote_runtime_lock_ledger
  ), false) AS grainline_order_item_quote_runtime_lock_applied;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_order_item_quote_runtime_lock_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_order_item_quote_runtime_lock_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :grainline_order_item_quote_runtime_lock_applied
REVOKE ALL ON TABLE
  public."OrderItem",
  public."OrderShippingRateQuote"
FROM PUBLIC, :"runtime_role";
\endif
\unset grainline_order_item_quote_runtime_lock_applied

-- Phase A gives SavedSearch only the operations the application actually
-- performs. Keep this after the bulk grant so rerunning provisioning cannot
-- silently restore UPDATE after the RLS migration removes it.
REVOKE UPDATE ON TABLE public."SavedSearch" FROM :"runtime_role";

-- SavedBlogPost uses owner SELECT/INSERT/DELETE policies and never has an
-- application UPDATE path. Keep the predecessor app compatible while the
-- activation is pending, but never restore UPDATE on a provisioning replay.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count,
    (SELECT pg_catalog.array_agg(
              policy.polname::text || ':' || policy.polcmd::text
              ORDER BY policy.polname
            )
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_shape,
    (SELECT pg_catalog.bool_and(
              policy.polpermissive
              AND policy.polroles = ARRAY[
                (SELECT role.oid
                   FROM pg_catalog.pg_roles AS role
                  WHERE role.rolname = :'runtime_role')
              ]::oid[]
            )
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_roles_valid,
    (SELECT pg_catalog.count(*)
       FROM pg_catalog.pg_trigger AS trigger_state
      WHERE trigger_state.tgrelid = class.oid
        AND NOT trigger_state.tgisinternal) AS trigger_count,
    pg_catalog.to_regprocedure(
      'public.grainline_saved_blog_post_insert_guard()'
    ) IS NOT NULL AS guard_exists,
    EXISTS (
      SELECT 1
        FROM pg_catalog.pg_proc AS routine
       WHERE routine.oid = pg_catalog.to_regprocedure(
               'public.grainline_saved_blog_post_insert_guard()'
             )
         AND routine.proowner = class.relowner
         AND routine.prosecdef
         AND routine.provolatile = 'v'
         AND routine.proparallel = 'u'
         AND routine.proconfig = ARRAY['search_path=pg_catalog']::text[]
    ) AS guard_valid,
    EXISTS (
      SELECT 1
        FROM pg_catalog.pg_trigger AS trigger_state
       WHERE trigger_state.tgrelid = class.oid
         AND trigger_state.tgname = 'grainline_saved_blog_post_insert_guard'
         AND trigger_state.tgfoid = pg_catalog.to_regprocedure(
               'public.grainline_saved_blog_post_insert_guard()'
             )
         AND trigger_state.tgenabled = 'O'
         AND NOT trigger_state.tgisinternal
    ) AS trigger_valid
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'SavedBlogPost'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(
        relrowsecurity
        AND relforcerowsecurity
        AND policy_count = 3
        AND policy_shape = ARRAY[
          'saved_blog_post_owner_delete:d',
          'saved_blog_post_owner_insert:a',
          'saved_blog_post_owner_select:r'
        ]::text[]
        AND policy_roles_valid
        AND trigger_count = 1
        AND guard_exists
        AND guard_valid
        AND trigger_valid
      ) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
        AND trigger_count = 0
        AND NOT guard_exists
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'SavedBlogPost RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_saved_blog_post_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_saved_blog_post_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

REVOKE UPDATE ON TABLE public."SavedBlogPost" FROM :"runtime_role";

-- The insert guard is invoked only by the SavedBlogPost trigger. Keep it
-- unavailable as an ordinary runtime RPC if role provisioning is replayed
-- after activation.
SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  'public."grainline_saved_blog_post_insert_guard"()',
  :'runtime_role'
)
WHERE pg_catalog.to_regprocedure(
  'public.grainline_saved_blog_post_insert_guard()'
) IS NOT NULL;
\gexec

-- Cart and CartItem use owner policies after their joint activation. Keep
-- compatible predecessor CRUD while both tables are cleanly unprotected, but
-- do not let this script's bulk grant reopen whole-table UPDATE afterward.
WITH table_state AS (
  SELECT
    class.relname,
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.array_agg(
              policy.polname::text || ':' || policy.polcmd::text
              ORDER BY policy.polname
            )
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_shape
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname IN ('Cart', 'CartItem')
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 2
      AND bool_and(
        relrowsecurity
        AND relforcerowsecurity
        AND CASE relname
          WHEN 'Cart' THEN policy_shape = ARRAY[
            'cart_owner_delete:d',
            'cart_owner_insert:a',
            'cart_owner_select:r',
            'cart_owner_update:w'
          ]::text[]
          WHEN 'CartItem' THEN policy_shape = ARRAY[
            'cart_item_owner_delete:d',
            'cart_item_owner_insert:a',
            'cart_item_owner_select:r',
            'cart_item_owner_update:w'
          ]::text[]
          ELSE false
        END
      ) AS active,
    COUNT(*) = 2
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_shape IS NULL
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'Cart RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false) AS grainline_cart_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_cart_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_cart_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :grainline_cart_rls_active
REVOKE ALL ON TABLE public."Cart", public."CartItem"
  FROM PUBLIC, :"runtime_role";
GRANT SELECT, INSERT, DELETE ON TABLE public."Cart"
  TO :"runtime_role";
GRANT UPDATE ("updatedAt") ON TABLE public."Cart"
  TO :"runtime_role";
GRANT SELECT, INSERT, DELETE ON TABLE public."CartItem"
  TO :"runtime_role";
GRANT UPDATE (quantity, "priceCents", "priceVersion", "selectedVariantOptionIds")
  ON TABLE public."CartItem" TO :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_cart_item_admin_listing_cleanup(text)
  FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_cart_item_seller_listing_cleanup(text)
  FROM PUBLIC, :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_cart_item_admin_listing_cleanup(text)
  TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_cart_item_seller_listing_cleanup(text)
  TO :"runtime_role";
\endif
\unset grainline_cart_rls_active

-- StockNotification keeps direct owner SELECT/DELETE after activation. New
-- subscriptions and every cross-owner operation stay behind the prepared
-- SECURITY DEFINER authorities, so provisioning must never restore direct
-- INSERT or UPDATE once the two owner policies are active.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.array_agg(
              policy.polname::text || ':' || policy.polcmd::text
              ORDER BY policy.polname
            )
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_shape,
    (SELECT pg_catalog.bool_and(
              policy.polpermissive
              AND policy.polroles = ARRAY[
                (SELECT role.oid
                   FROM pg_catalog.pg_roles AS role
                  WHERE role.rolname = :'runtime_role')
              ]::oid[]
            )
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_roles_valid,
    (SELECT pg_catalog.bool_and(
              pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) =
                '("userId" = NULLIF(current_setting(''app.user_id''::text, true), ''''::text))'
              AND policy.polwithcheck IS NULL
            )
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_expressions_valid
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'StockNotification'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(
        relrowsecurity
        AND relforcerowsecurity
        AND policy_shape = ARRAY[
          'stock_notification_owner_delete:d',
          'stock_notification_owner_select:r'
        ]::text[]
        AND policy_roles_valid
        AND policy_expressions_valid
      ) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_shape IS NULL
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'StockNotification RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE active IS DISTINCT FROM true
     AND clean_predecessor IS DISTINCT FROM true
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS grainline_stock_notification_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_stock_notification_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_stock_notification_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :grainline_stock_notification_rls_active
REVOKE ALL ON TABLE public."StockNotification"
  FROM PUBLIC, :"runtime_role";
GRANT SELECT, DELETE ON TABLE public."StockNotification"
  TO :"runtime_role";
\endif
\unset grainline_stock_notification_rls_active

-- Favorite keeps direct owner SELECT/DELETE after activation. New saves and
-- every cross-owner operation remain behind the prepared SECURITY DEFINER
-- authorities, so provisioning must never restore INSERT or UPDATE once the
-- two owner policies are active.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.array_agg(
              policy.polname::text || ':' || policy.polcmd::text
              ORDER BY policy.polname
            )
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_shape,
    (SELECT pg_catalog.bool_and(
              policy.polpermissive
              AND policy.polroles = ARRAY[
                (SELECT role.oid
                   FROM pg_catalog.pg_roles AS role
                  WHERE role.rolname = :'runtime_role')
              ]::oid[]
            )
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_roles_valid,
    (SELECT pg_catalog.bool_and(
              pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) =
                '("userId" = NULLIF(current_setting(''app.user_id''::text, true), ''''::text))'
              AND policy.polwithcheck IS NULL
            )
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_expressions_valid
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'Favorite'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(
        relrowsecurity
        AND relforcerowsecurity
        AND policy_shape = ARRAY[
          'favorite_owner_delete:d',
          'favorite_owner_select:r'
        ]::text[]
        AND policy_roles_valid
        AND policy_expressions_valid
      ) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_shape IS NULL
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'Favorite RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE active IS DISTINCT FROM true
     AND clean_predecessor IS DISTINCT FROM true
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS grainline_favorite_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_favorite_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_favorite_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :grainline_favorite_rls_active
REVOKE ALL ON TABLE public."Favorite"
  FROM PUBLIC, :"runtime_role";
GRANT SELECT, DELETE ON TABLE public."Favorite"
  TO :"runtime_role";
\endif
\unset grainline_favorite_rls_active

-- StripeWebhookEvent begins as a compatible CRUD table. Its separate
-- policyless service-ledger activation enables RLS with zero policies and
-- removes all direct runtime authority. FORCE may be either off (initial
-- activation) or on (later posture hardening); partial state is refused so a
-- provisioning rerun cannot silently reopen the ledger.
WITH table_state AS (
  SELECT
    c.relrowsecurity,
    c.relforcerowsecurity,
    COUNT(p.oid)::integer AS policy_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_policy p ON p.polrelid = c.oid
  WHERE n.nspname = 'public'
    AND c.relname = 'StripeWebhookEvent'
    AND c.relkind IN ('r', 'p')
  GROUP BY c.relrowsecurity, c.relforcerowsecurity
), stripe_webhook_event_activation AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND policy_count = 0) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
  FROM table_state
), failure AS (
  SELECT
    'StripeWebhookEvent RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
  FROM stripe_webhook_event_activation
  WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE(
    (SELECT active FROM stripe_webhook_event_activation),
    false
  ) AS stripe_webhook_event_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :stripe_webhook_event_rls_active
REVOKE ALL ON TABLE public."StripeWebhookEvent"
FROM :"runtime_role";
\endif

-- ClerkWebhookEvent follows the same service-ledger boundary. Its compatible
-- predecessor keeps CRUD while RLS is off. Once policyless RLS is enabled,
-- provisioning must re-close the broad grant above and must refuse every
-- partial posture. FORCE may be off for Phase A or on after its later release.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)::integer
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'ClerkWebhookEvent'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND policy_count = 0) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'ClerkWebhookEvent RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS clerk_webhook_event_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_clerk_webhook_event_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_clerk_webhook_event_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :clerk_webhook_event_rls_active
REVOKE ALL ON TABLE public."ClerkWebhookEvent"
  FROM PUBLIC, :"runtime_role";
\endif

-- AccountDeletionSideEffect has two reviewed forced-RLS authority phases. The
-- predecessor grants worker CRUD behind one all-commands policy. AdminAuditLog
-- activation removes direct UPDATE and replaces that policy with exact
-- SELECT, constrained INSERT, and retained-DONE DELETE policies.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)::integer
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count,
    (SELECT pg_catalog.count(*)::integer
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid
        AND policy.polname =
            'AccountDeletionSideEffect_account_deletion_runtime_all'
        AND policy.polcmd = '*'
        AND policy.polpermissive
        AND policy.polroles = ARRAY[
          (SELECT role.oid
             FROM pg_catalog.pg_roles AS role
            WHERE role.rolname = 'grainline_account_deletion_runtime')
        ]::oid[]
        AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'true'
        AND pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid) = 'true'
    ) AS legacy_exact_policy_count,
    (SELECT pg_catalog.count(*)::integer
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid
        AND policy.polpermissive
        AND policy.polroles = ARRAY[
          (SELECT role.oid
             FROM pg_catalog.pg_roles AS role
            WHERE role.rolname = 'grainline_account_deletion_runtime')
        ]::oid[]
        AND (
          (policy.polname =
             'AccountDeletionSideEffect_account_deletion_runtime_select'
           AND policy.polcmd = 'r'
           AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'true'
           AND policy.polwithcheck IS NULL)
          OR
          (policy.polname =
             'AccountDeletionSideEffect_account_deletion_runtime_insert'
           AND policy.polcmd = 'a'
           AND policy.polqual IS NULL
           AND pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid) =
             $grainline_side_effect_insert_policy$(((status)::text = 'PENDING'::text) AND (attempts = 0) AND ("claimGeneration" = 0) AND ("claimToken" IS NULL) AND ("processingStartedAt" IS NULL) AND ("processedAt" IS NULL) AND ("lastError" IS NULL) AND ((((kind)::text = 'LOCAL_ANONYMIZE'::text) AND (("dedupKey")::text = ('account-delete:local:'::text || ("userId")::text)) AND (payload = '{}'::jsonb)) OR (((kind)::text = 'STRIPE_REJECT'::text) AND (("dedupKey")::text ~~ (('account-delete:stripe:'::text || ("userId")::text) || ':%'::text)) AND (jsonb_typeof(payload) = 'object'::text) AND (payload ?& ARRAY['stripeAccountId'::text, 'stripeAccountVersion'::text, 'stripeControllerType'::text]) AND ((payload - ARRAY['stripeAccountId'::text, 'stripeAccountVersion'::text, 'stripeControllerType'::text]) = '{}'::jsonb) AND (jsonb_typeof((payload -> 'stripeAccountId'::text)) = 'string'::text) AND (btrim((payload ->> 'stripeAccountId'::text)) <> ''::text) AND (((payload -> 'stripeAccountVersion'::text) = 'null'::jsonb) OR (jsonb_typeof((payload -> 'stripeAccountVersion'::text)) = 'string'::text)) AND (((payload -> 'stripeControllerType'::text) = 'null'::jsonb) OR (jsonb_typeof((payload -> 'stripeControllerType'::text)) = 'string'::text)))))$grainline_side_effect_insert_policy$)
          OR
          (policy.polname =
             'AccountDeletionSideEffect_account_deletion_runtime_delete_done'
           AND policy.polcmd = 'd'
           AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) =
             $grainline_side_effect_delete_policy$(((status)::text = 'DONE'::text) AND ("processedAt" IS NOT NULL) AND ("processedAt" < ((transaction_timestamp() AT TIME ZONE 'UTC'::text) - '90 days'::interval)))$grainline_side_effect_delete_policy$
           AND policy.polwithcheck IS NULL)
        )
    ) AS hardened_exact_policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'AccountDeletionSideEffect'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(
        relrowsecurity
        AND policy_count = 1
        AND legacy_exact_policy_count = 1
      ) AS legacy_active,
    COUNT(*) = 1
      AND bool_and(
        relrowsecurity
        AND relforcerowsecurity
        AND policy_count = 3
        AND hardened_exact_policy_count = 3
      ) AS hardened_active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'AccountDeletionSideEffect RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
   FROM posture
   WHERE NOT legacy_active AND NOT hardened_active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT legacy_active OR hardened_active FROM posture), false)
    AS account_deletion_side_effect_rls_active,
  COALESCE((SELECT hardened_active FROM posture), false)
    AS account_deletion_side_effect_authority_hardened,
  pg_catalog.to_regprocedure(
    'public."grainline_account_deletion_claim_user"(text,bigint,uuid)'
  ) IS NOT NULL AS account_deletion_claim_fence_prepared;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_account_deletion_side_effect_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_account_deletion_side_effect_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :account_deletion_claim_fence_prepared
DO $grainline_account_deletion_worker_role_guard$
DECLARE
  worker record;
BEGIN
  SELECT role.rolsuper, role.rolinherit, role.rolcanlogin,
         role.rolcreatedb, role.rolcreaterole, role.rolreplication,
         role.rolbypassrls
    INTO worker
    FROM pg_catalog.pg_roles AS role
   WHERE role.rolname = 'grainline_account_deletion_runtime';
  IF NOT FOUND
     OR worker.rolsuper
     OR worker.rolinherit
     OR NOT worker.rolcanlogin
     OR worker.rolcreatedb
     OR worker.rolcreaterole
     OR worker.rolreplication
     OR worker.rolbypassrls THEN
    RAISE EXCEPTION
      'grainline_account_deletion_runtime role posture drifted';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_auth_members AS membership
      JOIN pg_catalog.pg_roles AS member ON member.oid = membership.member
      JOIN pg_catalog.pg_roles AS granted_role
        ON granted_role.oid = membership.roleid
      JOIN pg_catalog.pg_roles AS grantor ON grantor.oid = membership.grantor
     WHERE (
       member.rolname = 'grainline_account_deletion_runtime'
       OR granted_role.rolname = 'grainline_account_deletion_runtime'
     )
       AND NOT (
         granted_role.rolname = 'grainline_account_deletion_runtime'
         AND member.rolname = 'neondb_owner'
         AND grantor.rolname = 'cloud_admin'
         AND membership.admin_option
         AND NOT membership.inherit_option
         AND NOT membership.set_option
       )
  ) THEN
    RAISE EXCEPTION
      'grainline_account_deletion_runtime membership drifted';
  END IF;
END
$grainline_account_deletion_worker_role_guard$;

ALTER ROLE grainline_account_deletion_runtime LOGIN NOINHERIT;
GRANT USAGE ON SCHEMA public TO grainline_account_deletion_runtime;
REVOKE CREATE ON SCHEMA public FROM grainline_account_deletion_runtime;
REVOKE ALL ON TABLE public."AccountDeletionSideEffect"
  FROM PUBLIC, grainline_account_deletion_runtime;

\if :account_deletion_side_effect_authority_hardened
GRANT SELECT, INSERT, DELETE
  ON TABLE public."AccountDeletionSideEffect"
  TO grainline_account_deletion_runtime;
\else
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public."AccountDeletionSideEffect"
  TO grainline_account_deletion_runtime;
\endif
\endif

\if :account_deletion_side_effect_rls_active
REVOKE ALL ON TABLE public."AccountDeletionSideEffect"
  FROM PUBLIC, :"runtime_role";
\endif

-- SellerPayoutEvent begins as a compatible CRUD table. Its separate
-- policyless service-ledger activation enables RLS with zero policies and
-- removes all direct runtime/PUBLIC authority. FORCE may be off initially or
-- on after the later posture release. Refuse every partial posture so the
-- broad grant above cannot reopen this retained payout ledger.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)::integer
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'SellerPayoutEvent'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND policy_count = 0) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'SellerPayoutEvent RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS seller_payout_event_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_seller_payout_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_seller_payout_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :seller_payout_event_rls_active
REVOKE ALL ON TABLE public."SellerPayoutEvent"
  FROM PUBLIC, :"runtime_role";
\endif
\unset seller_payout_event_rls_active

-- Notification keeps ordinary CRUD until its reviewed recipient policies are
-- installed. Once those exact policies exist, every provisioning rerun must
-- converge back to SELECT plus column-only UPDATE(read). The surrounding
-- transaction prevents the broad bulk grant above from becoming visible
-- between GRANT and this narrowing step.
WITH notification_activation AS (
  SELECT
    c.relrowsecurity
      AND COUNT(p.oid) = 2
      AND COUNT(p.oid) FILTER (
        WHERE p.polname IN (
          'grainline_notification_recipient_select',
          'grainline_notification_recipient_update'
        )
      ) = 2 AS active,
    c.relrowsecurity OR c.relforcerowsecurity OR COUNT(p.oid) > 0 AS started
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_policy p ON p.polrelid = c.oid
  WHERE n.nspname = 'public'
    AND c.relname = 'Notification'
    AND c.relkind IN ('r', 'p')
  GROUP BY c.relrowsecurity, c.relforcerowsecurity
), failure AS (
  SELECT 'Notification RLS is partially or unexpectedly configured; refusing runtime-role provisioning' AS message
  FROM notification_activation
  WHERE started AND NOT active
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '') AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM notification_activation), false) AS notification_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :notification_rls_active
REVOKE INSERT, UPDATE, DELETE ON TABLE public."Notification" FROM :"runtime_role";
GRANT UPDATE (read) ON TABLE public."Notification" TO :"runtime_role";
\endif

-- Conversation and Message retain ordinary CRUD until their compatible
-- fixed-function application is live and the exact paired SELECT policies are
-- installed. Once activation is complete, every provisioning rerun must
-- converge both tables back to direct SELECT only. Partial or unexpected
-- catalog state fails closed instead of restoring broad writes.
WITH table_state AS (
  SELECT
    c.relname,
    c.relrowsecurity,
    c.relforcerowsecurity,
    COUNT(p.oid)::integer AS policy_count,
    COUNT(p.oid) FILTER (
      WHERE p.polcmd = 'r'
        AND p.polpermissive
        AND p.polroles = ARRAY[
          (SELECT oid FROM pg_roles WHERE rolname = :'runtime_role')
        ]::oid[]
        AND p.polqual IS NOT NULL
        AND p.polwithcheck IS NULL
        AND (
          (
            c.relname = 'Conversation'
            AND p.polname =
              'grainline_conversation_participant_or_reported_select'
          )
          OR (
            c.relname = 'Message'
            AND p.polname =
              'grainline_message_participant_or_reported_select'
          )
        )
    )::integer AS expected_policy_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_policy p ON p.polrelid = c.oid
  WHERE n.nspname = 'public'
    AND c.relname IN ('Conversation', 'Message')
    AND c.relkind IN ('r', 'p')
  GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
), conversation_message_activation AS (
  SELECT
    COUNT(*) = 2 AS table_catalog_complete,
    COUNT(*) = 2
      AND COUNT(DISTINCT relforcerowsecurity) = 1
      AND bool_and(
        relrowsecurity
        AND policy_count = 1
        AND expected_policy_count = 1
      ) AS active,
    COUNT(*) = 2
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor,
    COALESCE(
      bool_or(relrowsecurity OR relforcerowsecurity OR policy_count > 0),
      false
    ) AS started
  FROM table_state
), failure AS (
  SELECT
    'Conversation/Message RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
  FROM conversation_message_activation
  WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE(
    (SELECT active FROM conversation_message_activation),
    false
  ) AS conversation_message_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :conversation_message_rls_active
REVOKE INSERT, UPDATE, DELETE ON TABLE
  public."Conversation",
  public."Message"
FROM :"runtime_role";
\endif

-- Case, CaseMessage and CaseMessageAttachment activate together as
-- policyless service tables. The compatible predecessor keeps all three RLS
-- flags off with zero policies; the initial activation enables RLS, keeps
-- FORCE off, retains zero policies and removes every direct runtime grant.
-- Refuse partial state so provisioning cannot mask a failed activation.
WITH table_state AS (
  SELECT
    c.relname,
    c.relrowsecurity,
    c.relforcerowsecurity,
    COUNT(p.oid)::integer AS policy_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_policy p ON p.polrelid = c.oid
  WHERE n.nspname = 'public'
    AND c.relname IN ('Case', 'CaseMessage', 'CaseMessageAttachment')
    AND c.relkind IN ('r', 'p')
  GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
), case_activation AS (
  SELECT
    COUNT(*) = 3
      AND bool_and(
        relrowsecurity
        AND policy_count = 0
      )
      AND COUNT(DISTINCT relforcerowsecurity) = 1 AS active,
    COUNT(*) = 3
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
  FROM table_state
), failure AS (
  SELECT
    'Case-family RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
  FROM case_activation
  WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE(
    (SELECT active FROM case_activation),
    false
  ) AS case_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :case_rls_active
REVOKE ALL ON TABLE
  public."Case",
  public."CaseMessage",
  public."CaseMessageAttachment"
FROM :"runtime_role";
\endif

-- DirectUpload starts as a legacy CRUD table while its service-only reference
-- ledger starts FORCE-hardened with zero policies. Activation is exact only
-- when both tables have ENABLE plus FORCE, zero policies and no direct runtime
-- authority. Refuse every partial state; never let a provisioning rerun
-- silently restore DirectUpload CRUD after activation.
WITH table_state AS (
  SELECT
    c.relname,
    c.relrowsecurity,
    c.relforcerowsecurity,
    COUNT(p.oid)::integer AS policy_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_policy p ON p.polrelid = c.oid
  WHERE n.nspname = 'public'
    AND c.relname IN ('DirectUpload', 'DirectUploadReference')
    AND c.relkind IN ('r', 'p')
  GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
), direct_upload_activation AS (
  SELECT
    COUNT(*) = 2
      AND bool_and(
        relrowsecurity
        AND relforcerowsecurity
        AND policy_count = 0
      ) AS active,
    COUNT(*) = 1
      AND bool_and(
        relname = 'DirectUpload'
        AND NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS preparation_absent,
    COUNT(*) = 2
      AND bool_and(
        policy_count = 0
        AND (
          (
            relname = 'DirectUpload'
            AND NOT relrowsecurity
            AND NOT relforcerowsecurity
          )
          OR (
            relname = 'DirectUploadReference'
            AND relrowsecurity
            AND relforcerowsecurity
          )
        )
      ) AS clean_predecessor
  FROM table_state
), failure AS (
  SELECT
    'DirectUpload RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
  FROM direct_upload_activation
  WHERE NOT active AND NOT preparation_absent AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE(
    (SELECT active FROM direct_upload_activation),
    false
  ) AS direct_upload_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :direct_upload_rls_active
REVOKE ALL ON TABLE public."DirectUpload" FROM :"runtime_role";
\endif

GRANT USAGE ON TYPE
  public."BlogAuthorType",
  public."BlogPostStatus",
  public."BlogPostType",
  public."CaseReason",
  public."CaseResolution",
  public."CaseMessageAuthorKind",
  public."CaseStatus",
  public."Category",
  public."CommissionStatus",
  public."EmailSuppressionReason",
  public."FulfillmentMethod",
  public."FulfillmentStatus",
  public."GuildLevel",
  public."LabelStatus",
  public."ListingStatus",
  public."ListingType",
  public."NotificationType",
  public."Role",
  public."SupportRequestKind",
  public."SupportRequestStatus",
  public."VerificationStatus"
TO :"runtime_role";

-- CaseResolutionClaimStatus is absent before the compatible Case preparation
-- migration. Keep provisioning valid on either side of that database-first
-- boundary while preserving its no-PUBLIC type posture.
SELECT format(
  'GRANT USAGE ON TYPE public."CaseResolutionClaimStatus" TO %I',
  :'runtime_role'
)
WHERE to_regtype('public."CaseResolutionClaimStatus"') IS NOT NULL;
\gexec

-- OrderDisputeRecoveryStatus arrives with the sealed dispute-recovery
-- migration. It is absent during historical-prefix replay, so grant its
-- required type authority only after that exact type exists.
SELECT format(
  'GRANT USAGE ON TYPE public."OrderDisputeRecoveryStatus" TO %I',
  :'runtime_role'
)
WHERE to_regtype('public."OrderDisputeRecoveryStatus"') IS NOT NULL;
\gexec

-- Delivery-gated payout enums arrive with the private payout ledger and are
-- absent during historical-prefix replay.
SELECT format(
  'GRANT USAGE ON TYPE public."OrderSellerPayoutStatus" TO %I',
  :'runtime_role'
)
WHERE to_regtype('public."OrderSellerPayoutStatus"') IS NOT NULL;
\gexec

SELECT format(
  'GRANT USAGE ON TYPE public."OrderSellerPayoutAttemptStatus" TO %I',
  :'runtime_role'
)
WHERE to_regtype('public."OrderSellerPayoutAttemptStatus"') IS NOT NULL;
\gexec

-- The first compatible Case service operation is absent before its
-- operation-and-private-ledger preparation migration. Converge it to zero PUBLIC/direct
-- runtime authority, then grant only EXECUTE when it exists.
SELECT
  'REVOKE ALL ON FUNCTION public.grainline_case_stripe_dispute_apply(text) FROM PUBLIC'
WHERE to_regprocedure(
  'public.grainline_case_stripe_dispute_apply(text)'
) IS NOT NULL;
\gexec

SELECT format(
  'REVOKE ALL ON FUNCTION public.grainline_case_stripe_dispute_apply(text) FROM %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_stripe_dispute_apply(text)'
) IS NOT NULL;
\gexec

SELECT format(
  'GRANT EXECUTE ON FUNCTION public.grainline_case_stripe_dispute_apply(text) TO %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_stripe_dispute_apply(text)'
) IS NOT NULL;
\gexec

-- The seller-refund Case operation is absent before its compatible
-- operation-and-private-ledger migration. Preserve zero PUBLIC/direct table
-- authority and grant only the exact fixed function when present.
SELECT
  'REVOKE ALL ON FUNCTION public.grainline_case_seller_refund_apply(text, text) FROM PUBLIC'
WHERE to_regprocedure(
  'public.grainline_case_seller_refund_apply(text,text)'
) IS NOT NULL;
\gexec

SELECT format(
  'REVOKE ALL ON FUNCTION public.grainline_case_seller_refund_apply(text, text) FROM %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_seller_refund_apply(text,text)'
) IS NOT NULL;
\gexec

SELECT format(
  'GRANT EXECUTE ON FUNCTION public.grainline_case_seller_refund_apply(text, text) TO %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_seller_refund_apply(text,text)'
) IS NOT NULL;
\gexec

-- Staged staff Case resolution is absent before its compatible four-operation
-- authority migration. Converge each exact signature without granting direct
-- access to the private CaseResolutionClaim ledger.
WITH staff_resolution_rpc(function_signature) AS (
  VALUES
    (
      'public.grainline_case_staff_resolution_prepare(text, text, public."CaseResolution", integer, jsonb)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_record(text, text, text, text, text[], text[], text, integer, boolean, boolean)'
    ),
    (
      'public.grainline_case_staff_resolution_finalize(text, text)'
    ),
    (
      'public.grainline_case_staff_resolution_reconcile(text, text, text, text)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_recovery_load(text, text, public."CaseResolution", integer)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_clock(text, text, text, text, text)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_recover(text, text, text, bigint, text)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_recovery_record(text, text, text, text, text[], text[], text, integer, boolean, boolean)'
    ),
    (
      'public.grainline_case_staff_resolution_recovery_finalize(text, text)'
    )
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
  function_signature
)
  FROM staff_resolution_rpc
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH staff_resolution_rpc(function_signature) AS (
  VALUES
    (
      'public.grainline_case_staff_resolution_prepare(text, text, public."CaseResolution", integer, jsonb)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_record(text, text, text, text, text[], text[], text, integer, boolean, boolean)'
    ),
    (
      'public.grainline_case_staff_resolution_finalize(text, text)'
    ),
    (
      'public.grainline_case_staff_resolution_reconcile(text, text, text, text)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_recovery_load(text, text, public."CaseResolution", integer)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_clock(text, text, text, text, text)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_recover(text, text, text, bigint, text)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_recovery_record(text, text, text, text, text[], text[], text, integer, boolean, boolean)'
    ),
    (
      'public.grainline_case_staff_resolution_recovery_finalize(text, text)'
    )
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM staff_resolution_rpc
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH staff_resolution_rpc(function_signature) AS (
  VALUES
    (
      'public.grainline_case_staff_resolution_prepare(text, text, public."CaseResolution", integer, jsonb)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_record(text, text, text, text, text[], text[], text, integer, boolean, boolean)'
    ),
    (
      'public.grainline_case_staff_resolution_finalize(text, text)'
    ),
    (
      'public.grainline_case_staff_resolution_reconcile(text, text, text, text)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_recovery_load(text, text, public."CaseResolution", integer)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_clock(text, text, text, text, text)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_recover(text, text, text, bigint, text)'
    ),
    (
      'public.grainline_case_staff_resolution_provider_recovery_record(text, text, text, text, text[], text[], text, integer, boolean, boolean)'
    ),
    (
      'public.grainline_case_staff_resolution_recovery_finalize(text, text)'
    )
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM staff_resolution_rpc
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Participant Case resolution is absent before its compatible authority
-- migration. Keep PUBLIC closed and converge only the exact fixed operation.
SELECT
  'REVOKE ALL ON FUNCTION public.grainline_case_mark_resolved(text, text) FROM PUBLIC'
WHERE to_regprocedure(
  'public.grainline_case_mark_resolved(text,text)'
) IS NOT NULL;
\gexec

SELECT format(
  'REVOKE ALL ON FUNCTION public.grainline_case_mark_resolved(text, text) FROM %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_mark_resolved(text,text)'
) IS NOT NULL;
\gexec

SELECT format(
  'GRANT EXECUTE ON FUNCTION public.grainline_case_mark_resolved(text, text) TO %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_mark_resolved(text,text)'
) IS NOT NULL;
\gexec

-- Buyer Case opening is absent before its compatible authority migration.
-- Keep PUBLIC closed and converge only the exact fixed operation; the private
-- replay ledger remains table-inaccessible.
SELECT
  'REVOKE ALL ON FUNCTION public.grainline_case_open(text, text, text, text) FROM PUBLIC'
WHERE to_regprocedure(
  'public.grainline_case_open(text,text,text,text)'
) IS NOT NULL;
\gexec

SELECT format(
  'REVOKE ALL ON FUNCTION public.grainline_case_open(text, text, text, text) FROM %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_open(text,text,text,text)'
) IS NOT NULL;
\gexec

SELECT format(
  'GRANT EXECUTE ON FUNCTION public.grainline_case_open(text, text, text, text) TO %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_open(text,text,text,text)'
) IS NOT NULL;
\gexec

-- Case replies are absent before their compatible authority migration. Keep
-- PUBLIC closed and converge only the exact fixed operation; attachment
-- metadata and Case transitions remain source-derived inside the function.
SELECT
  'REVOKE ALL ON FUNCTION public.grainline_case_reply(text, text, text, text[]) FROM PUBLIC'
WHERE to_regprocedure(
  'public.grainline_case_reply(text,text,text,text[])'
) IS NOT NULL;
\gexec

SELECT format(
  'REVOKE ALL ON FUNCTION public.grainline_case_reply(text, text, text, text[]) FROM %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_reply(text,text,text,text[])'
) IS NOT NULL;
\gexec

SELECT format(
  'GRANT EXECUTE ON FUNCTION public.grainline_case_reply(text, text, text, text[]) TO %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_reply(text,text,text,text[])'
) IS NOT NULL;
\gexec

-- Case-message preflight is absent before its compatible authority migration.
-- Keep PUBLIC closed and converge only the exact recipient-scoped DEFINER
-- projection; the final Case-reply function remains the write authority.
SELECT
  'REVOKE ALL ON FUNCTION public.grainline_case_message_preflight(text, text) FROM PUBLIC'
WHERE to_regprocedure(
  'public.grainline_case_message_preflight(text,text)'
) IS NOT NULL;
\gexec

SELECT format(
  'REVOKE ALL ON FUNCTION public.grainline_case_message_preflight(text, text) FROM %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_message_preflight(text,text)'
) IS NOT NULL;
\gexec

SELECT format(
  'GRANT EXECUTE ON FUNCTION public.grainline_case_message_preflight(text, text) TO %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_message_preflight(text,text)'
) IS NOT NULL;
\gexec

-- Case-message history is absent before its compatible authority migration.
-- Keep PUBLIC closed and converge only the exact bounded source-validating
-- projection; direct Case-family reads remain unchanged until activation.
SELECT
  'REVOKE ALL ON FUNCTION public.grainline_case_message_page(text, text, timestamp, text, integer) FROM PUBLIC'
WHERE to_regprocedure(
  'public.grainline_case_message_page(text,text,timestamp without time zone,text,integer)'
) IS NOT NULL;
\gexec

SELECT format(
  'REVOKE ALL ON FUNCTION public.grainline_case_message_page(text, text, timestamp, text, integer) FROM %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_message_page(text,text,timestamp without time zone,text,integer)'
) IS NOT NULL;
\gexec

SELECT format(
  'GRANT EXECUTE ON FUNCTION public.grainline_case_message_page(text, text, timestamp, text, integer) TO %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_case_message_page(text,text,timestamp without time zone,text,integer)'
) IS NOT NULL;
\gexec

-- Recipient Case projections are absent before their compatible authority
-- migrations. Keep PUBLIC closed and converge only exact reviewed Case
-- operations; direct Case reads remain available until the later app
-- conversion and RLS activation.
WITH recipient_read(function_signature) AS (
  VALUES
    ('public.grainline_case_get(text,text)'),
    ('public.grainline_case_get_by_order(text,text)'),
    ('public.grainline_case_staff_active_count(text)'),
    ('public.grainline_case_staff_queue(text,text,integer,integer)'),
    ('public.grainline_case_order_active_for_buyer(text,text)'),
    ('public.grainline_case_order_active_for_seller(text,text)'),
    ('public.grainline_order_buyer_pii_prune_batch(integer)'),
    ('public.grainline_case_seller_active_count(text)'),
    ('public.grainline_case_seller_verification_eligibility(text,text)'),
    ('public.grainline_case_guild_unresolved_guard(text)'),
    ('public.grainline_case_export_page(text,timestamp without time zone,text,integer)'),
    ('public.grainline_case_escalate(text,text)'),
    ('public.grainline_case_cron_transition_batch(text,integer)'),
    ('public.grainline_case_account_deletion_blockers(text)'),
    ('public.grainline_case_account_deletion_redact(text)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM recipient_read
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH recipient_read(function_signature) AS (
  VALUES
    ('public.grainline_case_get(text,text)'),
    ('public.grainline_case_get_by_order(text,text)'),
    ('public.grainline_case_staff_active_count(text)'),
    ('public.grainline_case_staff_queue(text,text,integer,integer)'),
    ('public.grainline_case_order_active_for_buyer(text,text)'),
    ('public.grainline_case_order_active_for_seller(text,text)'),
    ('public.grainline_order_buyer_pii_prune_batch(integer)'),
    ('public.grainline_case_seller_active_count(text)'),
    ('public.grainline_case_seller_verification_eligibility(text,text)'),
    ('public.grainline_case_guild_unresolved_guard(text)'),
    ('public.grainline_case_export_page(text,timestamp without time zone,text,integer)'),
    ('public.grainline_case_escalate(text,text)'),
    ('public.grainline_case_cron_transition_batch(text,integer)'),
    ('public.grainline_case_account_deletion_blockers(text)'),
    ('public.grainline_case_account_deletion_redact(text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM recipient_read
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH recipient_read(function_signature) AS (
  VALUES
    ('public.grainline_case_get(text,text)'),
    ('public.grainline_case_get_by_order(text,text)'),
    ('public.grainline_case_staff_active_count(text)'),
    ('public.grainline_case_staff_queue(text,text,integer,integer)'),
    ('public.grainline_case_order_active_for_buyer(text,text)'),
    ('public.grainline_case_order_active_for_seller(text,text)'),
    ('public.grainline_order_buyer_pii_prune_batch(integer)'),
    ('public.grainline_case_seller_active_count(text)'),
    ('public.grainline_case_seller_verification_eligibility(text,text)'),
    ('public.grainline_case_guild_unresolved_guard(text)'),
    ('public.grainline_case_export_page(text,timestamp without time zone,text,integer)'),
    ('public.grainline_case_escalate(text,text)'),
    ('public.grainline_case_cron_transition_batch(text,integer)'),
    ('public.grainline_case_account_deletion_blockers(text)'),
    ('public.grainline_case_account_deletion_redact(text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM recipient_read
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

GRANT EXECUTE ON FUNCTION public."grainline_notification_preferences_valid"(jsonb) TO :"runtime_role";

-- Trigger functions are owner-internal invariants, not application RPCs.
-- They can be absent before their preparation migration; when present,
-- converge both inherited/public and direct runtime EXECUTE to none.
WITH private_trigger(function_signature) AS (
  VALUES
    ('public."grainline_case_resolution_claim_immutable"()'),
    ('public."grainline_case_resolution_claim_lease_valid"()'),
    ('public."grainline_case_relationship_valid"()'),
    ('public."grainline_case_authority_fields_immutable"()'),
    ('public."grainline_case_status_transition_valid"()'),
    ('public."grainline_case_message_author_valid"()'),
    ('public."grainline_case_message_authority_fields_immutable"()'),
    ('public."grainline_case_message_maintain_thread"()'),
    ('public."grainline_case_opening_evidence_valid"()'),
    ('public."grainline_case_attachment_parent_valid"()'),
    ('public."grainline_conversation_participants_immutable"()'),
    ('public."grainline_message_participants_match_conversation"()'),
    ('public."grainline_message_route_immutable"()'),
    ('public."grainline_message_maintain_thread_state"()'),
    ('public."grainline_seller_owner_public_state_bind"()'),
    ('public."grainline_user_public_seller_state_sync"()'),
    ('public."grainline_blog_post_author_public_state_bind"()'),
    ('public."grainline_listing_seller_public_state_bind"()'),
    ('public."grainline_blog_comment_author_public_state_bind"()'),
    ('public."grainline_user_public_blog_state_sync"()'),
    ('public."grainline_seller_public_blog_state_sync"()'),
    ('public."grainline_seller_rating_listing_state_sync"()'),
    ('public."grainline_review_reviewer_public_state_bind"()'),
    ('public."grainline_commission_buyer_public_state_bind"()'),
    ('public."grainline_user_public_review_commission_state_sync"()'),
    ('public."grainline_seller_public_commission_state_sync"()'),
    ('public."grainline_order_item_seller_key_bind"()'),
    ('public."grainline_order_seller_key_assert"(text)'),
    ('public."grainline_order_seller_key_complete"()'),
    ('public."grainline_order_item_seller_key_complete"()'),
    ('public."grainline_stripe_webhook_bind_source"(text, text, bigint, text)'),
    ('public."grainline_checkout_reservation_items_valid"(jsonb, text, text)'),
    ('public."grainline_checkout_reservation_normalize_write"()'),
    ('public."grainline_checkout_reservation_restore_items"(jsonb)'),
    ('public."grainline_checkout_reservation_seller_witness"(text)'),
    ('public."grainline_checkout_reservation_listing_witness"(text)'),
    ('public."grainline_checkout_reservation_variant_source_valid"(text, text[], integer)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM private_trigger
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH private_trigger(function_signature) AS (
  VALUES
    ('public."grainline_case_resolution_claim_immutable"()'),
    ('public."grainline_case_resolution_claim_lease_valid"()'),
    ('public."grainline_case_relationship_valid"()'),
    ('public."grainline_case_authority_fields_immutable"()'),
    ('public."grainline_case_status_transition_valid"()'),
    ('public."grainline_case_message_author_valid"()'),
    ('public."grainline_case_message_authority_fields_immutable"()'),
    ('public."grainline_case_message_maintain_thread"()'),
    ('public."grainline_case_opening_evidence_valid"()'),
    ('public."grainline_case_attachment_parent_valid"()'),
    ('public."grainline_conversation_participants_immutable"()'),
    ('public."grainline_message_participants_match_conversation"()'),
    ('public."grainline_message_route_immutable"()'),
    ('public."grainline_message_maintain_thread_state"()'),
    ('public."grainline_seller_owner_public_state_bind"()'),
    ('public."grainline_user_public_seller_state_sync"()'),
    ('public."grainline_blog_post_author_public_state_bind"()'),
    ('public."grainline_listing_seller_public_state_bind"()'),
    ('public."grainline_blog_comment_author_public_state_bind"()'),
    ('public."grainline_user_public_blog_state_sync"()'),
    ('public."grainline_seller_public_blog_state_sync"()'),
    ('public."grainline_seller_rating_listing_state_sync"()'),
    ('public."grainline_review_reviewer_public_state_bind"()'),
    ('public."grainline_commission_buyer_public_state_bind"()'),
    ('public."grainline_user_public_review_commission_state_sync"()'),
    ('public."grainline_seller_public_commission_state_sync"()'),
    ('public."grainline_order_item_seller_key_bind"()'),
    ('public."grainline_order_seller_key_assert"(text)'),
    ('public."grainline_order_seller_key_complete"()'),
    ('public."grainline_order_item_seller_key_complete"()'),
    ('public."grainline_stripe_webhook_bind_source"(text, text, bigint, text)'),
    ('public."grainline_checkout_reservation_items_valid"(jsonb, text, text)'),
    ('public."grainline_checkout_reservation_normalize_write"()'),
    ('public."grainline_checkout_reservation_restore_items"(jsonb)'),
    ('public."grainline_checkout_reservation_seller_witness"(text)'),
    ('public."grainline_checkout_reservation_listing_witness"(text)'),
    ('public."grainline_checkout_reservation_variant_source_valid"(text, text[], integer)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM private_trigger
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Refund classification and the blocked-checkout witness trigger are
-- owner-internal helpers called only by reviewed Order authority paths. They
-- may be absent before their preparation migrations; when present, keep both
-- inherited/public and direct runtime EXECUTE closed.
WITH private_order_helper(function_signature) AS (
  VALUES
    ('public."grainline_order_refund_blocks_fulfillment"(text, text, timestamp without time zone, boolean, integer, integer)'),
    ('public."grainline_order_blocked_checkout_refund_witness_immutable"()')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM private_order_helper
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH private_order_helper(function_signature) AS (
  VALUES
    ('public."grainline_order_refund_blocks_fulfillment"(text, text, timestamp without time zone, boolean, integer, integer)'),
    ('public."grainline_order_blocked_checkout_refund_witness_immutable"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM private_order_helper
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Clerk webhook generation-bound lease and maintenance operations are
-- additive before their later table-RLS boundary. Keep PUBLIC closed, remove
-- stale direct runtime ACLs, and grant only the exact reviewed signatures.
WITH clerk_webhook_service(function_signature) AS (
  VALUES
    ('public."grainline_clerk_webhook_begin"(text, text)'),
    ('public."grainline_clerk_webhook_complete"(text, bigint)'),
    ('public."grainline_clerk_webhook_fail"(text, bigint, text)'),
    ('public."grainline_clerk_webhook_prune_batch"(integer)'),
    ('public."grainline_clerk_webhook_health_summary"()')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM clerk_webhook_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH clerk_webhook_service(function_signature) AS (
  VALUES
    ('public."grainline_clerk_webhook_begin"(text, text)'),
    ('public."grainline_clerk_webhook_complete"(text, bigint)'),
    ('public."grainline_clerk_webhook_fail"(text, bigint, text)'),
    ('public."grainline_clerk_webhook_prune_batch"(integer)'),
    ('public."grainline_clerk_webhook_health_summary"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM clerk_webhook_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH clerk_webhook_service(function_signature) AS (
  VALUES
    ('public."grainline_clerk_webhook_begin"(text, text)'),
    ('public."grainline_clerk_webhook_complete"(text, bigint)'),
    ('public."grainline_clerk_webhook_fail"(text, bigint, text)'),
    ('public."grainline_clerk_webhook_prune_batch"(integer)'),
    ('public."grainline_clerk_webhook_health_summary"()')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM clerk_webhook_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Stripe webhook generation-bound lease and maintenance operations are
-- additive before their later table-RLS boundary. Keep PUBLIC closed, remove
-- stale direct runtime ACLs, and grant only the exact reviewed signatures.
WITH stripe_webhook_service(function_signature) AS (
  VALUES
    ('public."grainline_stripe_webhook_begin"(text, text)'),
    ('public."grainline_stripe_webhook_begin"(text, text, text)'),
    ('public."grainline_stripe_webhook_complete"(text, bigint)'),
    ('public."grainline_stripe_webhook_fail"(text, bigint, text)'),
    ('public."grainline_stripe_webhook_prune_batch"(integer)'),
    ('public."grainline_stripe_webhook_health_summary"()'),
    ('public."grainline_legacy_stock_restore_claim"(text)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM stripe_webhook_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH stripe_webhook_service(function_signature) AS (
  VALUES
    ('public."grainline_stripe_webhook_begin"(text, text)'),
    ('public."grainline_stripe_webhook_begin"(text, text, text)'),
    ('public."grainline_stripe_webhook_complete"(text, bigint)'),
    ('public."grainline_stripe_webhook_fail"(text, bigint, text)'),
    ('public."grainline_stripe_webhook_prune_batch"(integer)'),
    ('public."grainline_stripe_webhook_health_summary"()'),
    ('public."grainline_legacy_stock_restore_claim"(text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM stripe_webhook_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH stripe_webhook_service(function_signature) AS (
  VALUES
    ('public."grainline_stripe_webhook_begin"(text, text)'),
    ('public."grainline_stripe_webhook_begin"(text, text, text)'),
    ('public."grainline_stripe_webhook_complete"(text, bigint)'),
    ('public."grainline_stripe_webhook_fail"(text, bigint, text)'),
    ('public."grainline_stripe_webhook_prune_batch"(integer)'),
    ('public."grainline_stripe_webhook_health_summary"()'),
    ('public."grainline_legacy_stock_restore_claim"(text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM stripe_webhook_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- SupportRequest compatible authorities are optional until their additive
-- migration lands. When present, converge only the reviewed service functions
-- without changing predecessor table CRUD or RLS posture.
WITH support_request_service(function_signature) AS (
  VALUES
    ('public."grainline_support_request_submit"(text, text, text, text, text, text, text)'),
    ('public."grainline_support_request_delivery_record"(text, uuid, boolean, text)'),
    ('public."grainline_support_request_owner_export"()'),
    ('public."grainline_support_request_staff_state"(integer, integer, integer)'),
    ('public."grainline_support_request_staff_transition"(text, text, text)'),
    ('public."grainline_support_request_account_deletion_redact_batch"(text[], text[])'),
    ('public."grainline_support_request_provider_deletion_upsert"(text)'),
    ('public."grainline_support_request_overdue_count"()'),
    ('public."grainline_support_request_retention_delete_batch"(integer)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM support_request_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH support_request_service(function_signature) AS (
  VALUES
    ('public."grainline_support_request_submit"(text, text, text, text, text, text, text)'),
    ('public."grainline_support_request_delivery_record"(text, uuid, boolean, text)'),
    ('public."grainline_support_request_owner_export"()'),
    ('public."grainline_support_request_staff_state"(integer, integer, integer)'),
    ('public."grainline_support_request_staff_transition"(text, text, text)'),
    ('public."grainline_support_request_account_deletion_redact_batch"(text[], text[])'),
    ('public."grainline_support_request_provider_deletion_upsert"(text)'),
    ('public."grainline_support_request_overdue_count"()'),
    ('public."grainline_support_request_retention_delete_batch"(integer)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM support_request_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH support_request_service(function_signature) AS (
  VALUES
    ('public."grainline_support_request_submit"(text, text, text, text, text, text, text)'),
    ('public."grainline_support_request_delivery_record"(text, uuid, boolean, text)'),
    ('public."grainline_support_request_owner_export"()'),
    ('public."grainline_support_request_staff_state"(integer, integer, integer)'),
    ('public."grainline_support_request_staff_transition"(text, text, text)'),
    ('public."grainline_support_request_account_deletion_redact_batch"(text[], text[])'),
    ('public."grainline_support_request_provider_deletion_upsert"(text)'),
    ('public."grainline_support_request_overdue_count"()'),
    ('public."grainline_support_request_retention_delete_batch"(integer)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM support_request_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- UserReport participant operations remain callable through the ordinary
-- runtime role during compatible preparation. Staff operations are converged
-- separately below onto the isolated staff role and must stay unavailable
-- here.
WITH user_report_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_report_submit"(text, text, text, text, text, text)'),
    ('public."grainline_user_report_owner_submitted_export"()'),
    ('public."grainline_user_report_owner_received_export"()'),
    ('public."grainline_user_report_account_deletion_redact"(text, bigint, uuid)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM user_report_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH user_report_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_report_submit"(text, text, text, text, text, text)'),
    ('public."grainline_user_report_owner_submitted_export"()'),
    ('public."grainline_user_report_owner_received_export"()'),
    ('public."grainline_user_report_account_deletion_redact"(text, bigint, uuid)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM user_report_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH user_report_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_report_submit"(text, text, text, text, text, text)'),
    ('public."grainline_user_report_owner_submitted_export"()'),
    ('public."grainline_user_report_owner_received_export"()'),
    ('public."grainline_user_report_account_deletion_redact"(text, bigint, uuid)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM user_report_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- StockNotification preparation is additive and keeps predecessor table CRUD
-- available until activation. When present, converge only the reviewed fixed
-- operations; the existing back-in-stock claim is provisioned with the other
-- Notification authorities below.
WITH stock_notification_service(function_signature) AS (
  VALUES
    ('public."grainline_stock_notification_owner_subscribe"(text, text)'),
    ('public."grainline_stock_notification_seller_counts"(text[])'),
    ('public."grainline_stock_notification_seller_range_count"(timestamp without time zone, timestamp without time zone, boolean)'),
    ('public."grainline_stock_notification_restock_candidates"(text, integer)'),
    ('public."grainline_stock_notification_seller_listing_cleanup"(text)'),
    ('public."grainline_stock_notification_admin_listing_cleanup"(text)'),
    ('public."grainline_stock_notification_block_cleanup"(text)'),
    ('public."grainline_stock_notification_owner_export"()')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM stock_notification_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH stock_notification_service(function_signature) AS (
  VALUES
    ('public."grainline_stock_notification_owner_subscribe"(text, text)'),
    ('public."grainline_stock_notification_seller_counts"(text[])'),
    ('public."grainline_stock_notification_seller_range_count"(timestamp without time zone, timestamp without time zone, boolean)'),
    ('public."grainline_stock_notification_restock_candidates"(text, integer)'),
    ('public."grainline_stock_notification_seller_listing_cleanup"(text)'),
    ('public."grainline_stock_notification_admin_listing_cleanup"(text)'),
    ('public."grainline_stock_notification_block_cleanup"(text)'),
    ('public."grainline_stock_notification_owner_export"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM stock_notification_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH stock_notification_service(function_signature) AS (
  VALUES
    ('public."grainline_stock_notification_owner_subscribe"(text, text)'),
    ('public."grainline_stock_notification_seller_counts"(text[])'),
    ('public."grainline_stock_notification_seller_range_count"(timestamp without time zone, timestamp without time zone, boolean)'),
    ('public."grainline_stock_notification_restock_candidates"(text, integer)'),
    ('public."grainline_stock_notification_seller_listing_cleanup"(text)'),
    ('public."grainline_stock_notification_admin_listing_cleanup"(text)'),
    ('public."grainline_stock_notification_block_cleanup"(text)'),
    ('public."grainline_stock_notification_owner_export"()')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM stock_notification_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Favorite preparation is additive and keeps predecessor table CRUD available
-- until activation. When present, converge only the reviewed fixed operations;
-- trigger functions remain private to the table owner.
WITH favorite_private(function_signature) AS (
  VALUES
    ('public."grainline_favorite_count_maintain"()'),
    ('public."grainline_favorite_update_forbidden"()'),
    ('public."grainline_listing_favorite_count_guard"()')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM favorite_private
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH favorite_private(function_signature) AS (
  VALUES
    ('public."grainline_favorite_count_maintain"()'),
    ('public."grainline_favorite_update_forbidden"()'),
    ('public."grainline_listing_favorite_count_guard"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM favorite_private
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH favorite_service(function_signature) AS (
  VALUES
    ('public."grainline_favorite_owner_listing_ids"(text[])'),
    ('public."grainline_favorite_owner_add"(text)'),
    ('public."grainline_favorite_owner_remove"(text)'),
    ('public."grainline_favorite_owner_delete_all"(text)'),
    ('public."grainline_favorite_owner_export"()'),
    ('public."grainline_favorite_seller_range_count"(timestamp without time zone, timestamp without time zone, boolean)'),
    ('public."grainline_favorite_seller_listing_cleanup"(text)'),
    ('public."grainline_favorite_admin_listing_cleanup"(text)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM favorite_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH favorite_service(function_signature) AS (
  VALUES
    ('public."grainline_favorite_owner_listing_ids"(text[])'),
    ('public."grainline_favorite_owner_add"(text)'),
    ('public."grainline_favorite_owner_remove"(text)'),
    ('public."grainline_favorite_owner_delete_all"(text)'),
    ('public."grainline_favorite_owner_export"()'),
    ('public."grainline_favorite_seller_range_count"(timestamp without time zone, timestamp without time zone, boolean)'),
    ('public."grainline_favorite_seller_listing_cleanup"(text)'),
    ('public."grainline_favorite_admin_listing_cleanup"(text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM favorite_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH favorite_service(function_signature) AS (
  VALUES
    ('public."grainline_favorite_owner_listing_ids"(text[])'),
    ('public."grainline_favorite_owner_add"(text)'),
    ('public."grainline_favorite_owner_remove"(text)'),
    ('public."grainline_favorite_owner_delete_all"(text)'),
    ('public."grainline_favorite_owner_export"()'),
    ('public."grainline_favorite_seller_range_count"(timestamp without time zone, timestamp without time zone, boolean)'),
    ('public."grainline_favorite_seller_listing_cleanup"(text)'),
    ('public."grainline_favorite_admin_listing_cleanup"(text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM favorite_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Follow preparation keeps predecessor table CRUD available until activation.
-- Converge the five new purpose-bound operations plus the exact-source fanout
-- replacement; the older follow, export and block-cleanup functions are
-- provisioned in their existing authority families above and below.
WITH follow_service(function_signature) AS (
  VALUES
    ('public."grainline_follow_public_state_batch"(text[])'),
    ('public."grainline_follow_source_notification_page"(text, text, text, integer)'),
    ('public."grainline_follow_owner_target_ids"(integer)'),
    ('public."grainline_follow_owner_outgoing_count"()'),
    ('public."grainline_follow_seller_owner_incoming_count"()'),
    ('public."grainline_follow_account_deletion_cleanup"(text, text, bigint, uuid)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM follow_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH follow_service(function_signature) AS (
  VALUES
    ('public."grainline_follow_public_state_batch"(text[])'),
    ('public."grainline_follow_source_notification_page"(text, text, text, integer)'),
    ('public."grainline_follow_owner_target_ids"(integer)'),
    ('public."grainline_follow_owner_outgoing_count"()'),
    ('public."grainline_follow_seller_owner_incoming_count"()'),
    ('public."grainline_follow_account_deletion_cleanup"(text, text, bigint, uuid)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM follow_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH follow_service(function_signature) AS (
  VALUES
    ('public."grainline_follow_public_state_batch"(text[])'),
    ('public."grainline_follow_source_notification_page"(text, text, text, integer)'),
    ('public."grainline_follow_owner_target_ids"(integer)'),
    ('public."grainline_follow_owner_outgoing_count"()'),
    ('public."grainline_follow_seller_owner_incoming_count"()'),
    ('public."grainline_follow_account_deletion_cleanup"(text, text, bigint, uuid)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM follow_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Follow has no generic runtime table contract after its policyless
-- activation. All reads and writes use the purpose-bound functions above and
-- the previously reviewed follow/fanout authority families. Refuse partial
-- RLS state so a provisioning replay cannot silently reopen the table.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'Follow'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND relforcerowsecurity AND policy_count = 0)
      AS active,
    COUNT(*) = 1
      AND bool_and(NOT relrowsecurity AND NOT relforcerowsecurity AND policy_count = 0)
      AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'Follow RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false) AS grainline_follow_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_follow_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_follow_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :grainline_follow_rls_active
REVOKE ALL ON TABLE public."Follow" FROM PUBLIC, :"runtime_role";
\endif

-- SellerFaq preparation is additive and keeps predecessor table CRUD until
-- activation. Converge only the four reviewed actor/claim-bound operations.
WITH seller_faq_service(function_signature) AS (
  VALUES
    ('public."grainline_seller_faq_owner_create"(text, text, text)'),
    ('public."grainline_seller_faq_owner_remove"(text)'),
    ('public."grainline_seller_faq_owner_export"()'),
    ('public."grainline_seller_faq_account_deletion_cleanup"(text, text, bigint, uuid)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM seller_faq_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH seller_faq_service(function_signature) AS (
  VALUES
    ('public."grainline_seller_faq_owner_create"(text, text, text)'),
    ('public."grainline_seller_faq_owner_remove"(text)'),
    ('public."grainline_seller_faq_owner_export"()'),
    ('public."grainline_seller_faq_account_deletion_cleanup"(text, text, bigint, uuid)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM seller_faq_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH seller_faq_service(function_signature) AS (
  VALUES
    ('public."grainline_seller_faq_owner_create"(text, text, text)'),
    ('public."grainline_seller_faq_owner_remove"(text)'),
    ('public."grainline_seller_faq_owner_export"()'),
    ('public."grainline_seller_faq_account_deletion_cleanup"(text, text, bigint, uuid)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM seller_faq_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- The email delivery-ledger preparation is additive and keeps predecessor
-- table CRUD available until the worker and producer cutovers are complete.
-- When its functions exist, converge every helper away from PUBLIC/runtime
-- defaults and restore EXECUTE only for the nine reviewed runtime operations.
WITH email_delivery_ledger_service(function_signature, runtime_access) AS (
  VALUES
    ('public."grainline_email_delivery_is_hard_suppressed"(text)', false),
    ('public."grainline_email_outbox_claim_core"(text, integer)', false),
    ('public."grainline_email_outbox_effective_lane"(text, text)', false),
    ('public."grainline_email_outbox_lock_keys"(text[], text[])', false),
    ('public."grainline_email_outbox_recipient_state"(text, text, text, text)', false),
    ('public."grainline_email_outbox_safe_error"(text)', false),
    ('public."grainline_email_outbox_source_owner"(text, text)', false),
    ('public."grainline_email_hard_suppression_apply"(text, text, public."EmailSuppressionReason", text, text, jsonb)', true),
    ('public."grainline_email_outbox_account_deletion_fence"(text, text[])', true),
    ('public."grainline_email_outbox_begin_provider_attempt"(text, bigint, uuid)', true),
    ('public."grainline_email_outbox_claim_batch"(integer)', true),
    ('public."grainline_email_outbox_claim_one"(text)', true),
    ('public."grainline_email_outbox_complete"(text, bigint, uuid, text)', true),
    ('public."grainline_email_outbox_defer"(text, bigint, uuid, text)', true),
    ('public."grainline_email_outbox_enqueue_legacy"(text, text, text, text, text, integer, text, text, text, text, text)', true),
    ('public."grainline_email_outbox_fail"(text, bigint, uuid, text, text)', true),
    ('public."grainline_email_outbox_skip"(text, bigint, uuid, text)', true)
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM email_delivery_ledger_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH email_delivery_ledger_service(function_signature, runtime_access) AS (
  VALUES
    ('public."grainline_email_delivery_is_hard_suppressed"(text)', false),
    ('public."grainline_email_outbox_claim_core"(text, integer)', false),
    ('public."grainline_email_outbox_effective_lane"(text, text)', false),
    ('public."grainline_email_outbox_lock_keys"(text[], text[])', false),
    ('public."grainline_email_outbox_recipient_state"(text, text, text, text)', false),
    ('public."grainline_email_outbox_safe_error"(text)', false),
    ('public."grainline_email_outbox_source_owner"(text, text)', false),
    ('public."grainline_email_hard_suppression_apply"(text, text, public."EmailSuppressionReason", text, text, jsonb)', true),
    ('public."grainline_email_outbox_account_deletion_fence"(text, text[])', true),
    ('public."grainline_email_outbox_begin_provider_attempt"(text, bigint, uuid)', true),
    ('public."grainline_email_outbox_claim_batch"(integer)', true),
    ('public."grainline_email_outbox_claim_one"(text)', true),
    ('public."grainline_email_outbox_complete"(text, bigint, uuid, text)', true),
    ('public."grainline_email_outbox_defer"(text, bigint, uuid, text)', true),
    ('public."grainline_email_outbox_enqueue_legacy"(text, text, text, text, text, integer, text, text, text, text, text)', true),
    ('public."grainline_email_outbox_fail"(text, bigint, uuid, text, text)', true),
    ('public."grainline_email_outbox_skip"(text, bigint, uuid, text)', true)
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM email_delivery_ledger_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH email_delivery_ledger_service(function_signature, runtime_access) AS (
  VALUES
    ('public."grainline_email_delivery_is_hard_suppressed"(text)', false),
    ('public."grainline_email_outbox_claim_core"(text, integer)', false),
    ('public."grainline_email_outbox_effective_lane"(text, text)', false),
    ('public."grainline_email_outbox_lock_keys"(text[], text[])', false),
    ('public."grainline_email_outbox_recipient_state"(text, text, text, text)', false),
    ('public."grainline_email_outbox_safe_error"(text)', false),
    ('public."grainline_email_outbox_source_owner"(text, text)', false),
    ('public."grainline_email_hard_suppression_apply"(text, text, public."EmailSuppressionReason", text, text, jsonb)', true),
    ('public."grainline_email_outbox_account_deletion_fence"(text, text[])', true),
    ('public."grainline_email_outbox_begin_provider_attempt"(text, bigint, uuid)', true),
    ('public."grainline_email_outbox_claim_batch"(integer)', true),
    ('public."grainline_email_outbox_claim_one"(text)', true),
    ('public."grainline_email_outbox_complete"(text, bigint, uuid, text)', true),
    ('public."grainline_email_outbox_defer"(text, bigint, uuid, text)', true),
    ('public."grainline_email_outbox_enqueue_legacy"(text, text, text, text, text, integer, text, text, text, text, text)', true),
    ('public."grainline_email_outbox_fail"(text, bigint, uuid, text, text)', true),
    ('public."grainline_email_outbox_skip"(text, bigint, uuid, text)', true)
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM email_delivery_ledger_service
 WHERE runtime_access
   AND to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- The email-service boundary adds the fixed operations used after direct
-- table grants are retired. Keep their ACLs convergent whenever the additive
-- preparation is present; the separate activation decides only whether table
-- CRUD remains available.
WITH email_service_least_privilege(function_signature) AS (
  VALUES
    ('public."grainline_email_suppression_exists"(text, text)'),
    ('public."grainline_email_one_click_suppression_clear"(text)'),
    ('public."grainline_newsletter_signup_reserve"(text, text, text, timestamp without time zone, timestamp without time zone, timestamp without time zone)'),
    ('public."grainline_newsletter_signup_release"(text, text)'),
    ('public."grainline_newsletter_confirmation_valid"(text, timestamp without time zone)'),
    ('public."grainline_newsletter_confirm"(text, timestamp without time zone)'),
    ('public."grainline_newsletter_token_superseded"(text, timestamp without time zone)'),
    ('public."grainline_email_unsubscribe_apply"(text, jsonb)'),
    ('public."grainline_email_account_deletion_suppression_clear"(text)'),
    ('public."grainline_email_service_owner_export"()'),
    ('public."grainline_email_service_account_deletion_apply"(text,bigint,uuid)'),
    ('public."grainline_resend_webhook_event_reserve"(text, text, timestamp without time zone, timestamp without time zone, uuid)'),
    ('public."grainline_resend_webhook_event_complete"(text, bigint, uuid, timestamp without time zone)'),
    ('public."grainline_resend_webhook_event_fail"(text, bigint, uuid, text, timestamp without time zone)'),
    ('public."grainline_email_outbox_begin_provider_attempt"(text, bigint, uuid)'),
    ('public."grainline_newsletter_expired_unconfirmed_delete_batch"(timestamp without time zone, integer)'),
    ('public."grainline_email_outbox_retention_delete_batch"(timestamp without time zone, timestamp without time zone, integer)'),
    ('public."grainline_resend_webhook_event_retention_delete_batch"(timestamp without time zone, integer)'),
    ('public."grainline_email_service_ops_health"(timestamp without time zone, timestamp without time zone)'),
    ('public."grainline_email_outbox_cancel_seller_broadcast"(text)'),
    ('public."grainline_email_outbox_redact_deleted_seller"(text)')
)
SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM email_service_least_privilege
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH email_service_least_privilege(function_signature) AS (
  VALUES
    ('public."grainline_email_suppression_exists"(text, text)'),
    ('public."grainline_email_one_click_suppression_clear"(text)'),
    ('public."grainline_newsletter_signup_reserve"(text, text, text, timestamp without time zone, timestamp without time zone, timestamp without time zone)'),
    ('public."grainline_newsletter_signup_release"(text, text)'),
    ('public."grainline_newsletter_confirmation_valid"(text, timestamp without time zone)'),
    ('public."grainline_newsletter_confirm"(text, timestamp without time zone)'),
    ('public."grainline_newsletter_token_superseded"(text, timestamp without time zone)'),
    ('public."grainline_email_unsubscribe_apply"(text, jsonb)'),
    ('public."grainline_email_account_deletion_suppression_clear"(text)'),
    ('public."grainline_email_service_owner_export"()'),
    ('public."grainline_email_service_account_deletion_apply"(text,bigint,uuid)'),
    ('public."grainline_resend_webhook_event_reserve"(text, text, timestamp without time zone, timestamp without time zone, uuid)'),
    ('public."grainline_resend_webhook_event_complete"(text, bigint, uuid, timestamp without time zone)'),
    ('public."grainline_resend_webhook_event_fail"(text, bigint, uuid, text, timestamp without time zone)'),
    ('public."grainline_email_outbox_begin_provider_attempt"(text, bigint, uuid)'),
    ('public."grainline_newsletter_expired_unconfirmed_delete_batch"(timestamp without time zone, integer)'),
    ('public."grainline_email_outbox_retention_delete_batch"(timestamp without time zone, timestamp without time zone, integer)'),
    ('public."grainline_resend_webhook_event_retention_delete_batch"(timestamp without time zone, integer)'),
    ('public."grainline_email_service_ops_health"(timestamp without time zone, timestamp without time zone)'),
    ('public."grainline_email_outbox_cancel_seller_broadcast"(text)'),
    ('public."grainline_email_outbox_redact_deleted_seller"(text)')
)
SELECT pg_catalog.format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM email_service_least_privilege
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- SellerPayoutEvent compatible authority is optional until its additive
-- migration lands. When present, converge only the three reviewed service
-- functions without changing predecessor table CRUD or RLS posture.
WITH seller_payout_event_service(function_signature) AS (
  VALUES
    ('public."grainline_seller_payout_event_apply"(text, bigint, bigint, text, text, integer, text, text, text)'),
    ('public."grainline_seller_payout_latest_failure"(text)'),
    ('public."grainline_seller_payout_export_page"(text, integer, bigint, text)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM seller_payout_event_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH seller_payout_event_service(function_signature) AS (
  VALUES
    ('public."grainline_seller_payout_event_apply"(text, bigint, bigint, text, text, integer, text, text, text)'),
    ('public."grainline_seller_payout_latest_failure"(text)'),
    ('public."grainline_seller_payout_export_page"(text, integer, bigint, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM seller_payout_event_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH seller_payout_event_service(function_signature) AS (
  VALUES
    ('public."grainline_seller_payout_event_apply"(text, bigint, bigint, text, text, integer, text, text, text)'),
    ('public."grainline_seller_payout_latest_failure"(text)'),
    ('public."grainline_seller_payout_export_page"(text, integer, bigint, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM seller_payout_event_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Order refund generation claims, transfer binding and atomic finalizers are
-- an additive compatibility fence before Order/OrderPaymentEvent RLS. When
-- present, expose only the source-bound functions and keep PUBLIC closed.
WITH order_refund_claim_service(function_signature) AS (
  VALUES
    ('public."grainline_seller_refund_claim"(text, text)'),
    ('public."grainline_blocked_checkout_refund_claim"(text, bigint, text, text, integer)'),
    ('public."grainline_blocked_checkout_refund_claim_resume"(text, bigint, text, text, integer)'),
    ('public."grainline_seller_refund_record"(text, text, bigint, text, text, text, integer)'),
    ('public."grainline_blocked_checkout_refund_record"(text, bigint, text, bigint, text, text, text, integer)'),
    ('public."grainline_blocked_checkout_transfer_bind"(text, bigint, text, text, text, text, text)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM order_refund_claim_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_refund_claim_service(function_signature) AS (
  VALUES
    ('public."grainline_seller_refund_claim"(text, text)'),
    ('public."grainline_blocked_checkout_refund_claim"(text, bigint, text, text, integer)'),
    ('public."grainline_blocked_checkout_refund_claim_resume"(text, bigint, text, text, integer)'),
    ('public."grainline_seller_refund_record"(text, text, bigint, text, text, text, integer)'),
    ('public."grainline_blocked_checkout_refund_record"(text, bigint, text, bigint, text, text, text, integer)'),
    ('public."grainline_blocked_checkout_transfer_bind"(text, bigint, text, text, text, text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_refund_claim_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_refund_claim_service(function_signature) AS (
  VALUES
    ('public."grainline_seller_refund_claim"(text, text)'),
    ('public."grainline_blocked_checkout_refund_claim"(text, bigint, text, text, integer)'),
    ('public."grainline_blocked_checkout_refund_claim_resume"(text, bigint, text, text, integer)'),
    ('public."grainline_seller_refund_record"(text, text, bigint, text, text, text, integer)'),
    ('public."grainline_blocked_checkout_refund_record"(text, bigint, text, bigint, text, text, text, integer)'),
    ('public."grainline_blocked_checkout_transfer_bind"(text, bigint, text, text, text, text, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_refund_claim_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- The blocked-checkout record core is owner-private. Runtime reaches it only
-- through the active signed-lease wrapper above or the later immutable
-- reconciliation wrapper below.
WITH order_refund_record_private(function_signature) AS (
  VALUES
    ('public."grainline_blocked_checkout_refund_record_core"(text, bigint, text, bigint, text, text, text, integer)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM order_refund_record_private
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_refund_record_private(function_signature) AS (
  VALUES
    ('public."grainline_blocked_checkout_refund_record_core"(text, bigint, text, bigint, text, text, text, integer)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_refund_record_private
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Signed platform refund/dispute authority is an additive compatibility
-- boundary before OrderPaymentEvent RLS. Converge only its two source-bound
-- functions when the reviewed successor migration is present.
WITH order_payment_signed_service(function_signature) AS (
  VALUES
    ('public."grainline_order_payment_signed_refund_apply"(text, bigint, text, bigint, integer, text, text, integer, text, bigint, text)'),
    ('public."grainline_order_payment_signed_dispute_apply"(text, bigint, text, text, bigint, integer, text, text, text)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM order_payment_signed_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Actor-bound OrderPaymentEvent read projections are an additive compatibility
-- boundary. They expose only refund outcome, distinct participant export, and
-- bounded staff timeline shapes; predecessor table CRUD remains until the
-- separately reviewed activation release.
WITH order_payment_read_service(function_signature) AS (
  VALUES
    ('public."grainline_order_payment_buyer_refund_outcomes"(text, text[])'),
    ('public."grainline_order_payment_seller_refund_outcomes"(text, text[])'),
    ('public."grainline_order_payment_buyer_export_page"(text, integer, bigint, text)'),
    ('public."grainline_order_payment_seller_export_page"(text, integer, bigint, text)'),
    ('public."grainline_order_payment_staff_timeline"(text, text, integer)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM order_payment_read_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_payment_read_service(function_signature) AS (
  VALUES
    ('public."grainline_order_payment_buyer_refund_outcomes"(text, text[])'),
    ('public."grainline_order_payment_seller_refund_outcomes"(text, text[])'),
    ('public."grainline_order_payment_buyer_export_page"(text, integer, bigint, text)'),
    ('public."grainline_order_payment_seller_export_page"(text, integer, bigint, text)'),
    ('public."grainline_order_payment_staff_timeline"(text, text, integer)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_payment_read_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_payment_read_service(function_signature) AS (
  VALUES
    ('public."grainline_order_payment_buyer_refund_outcomes"(text, text[])'),
    ('public."grainline_order_payment_seller_refund_outcomes"(text, text[])'),
    ('public."grainline_order_payment_buyer_export_page"(text, integer, bigint, text)'),
    ('public."grainline_order_payment_seller_export_page"(text, integer, bigint, text)'),
    ('public."grainline_order_payment_staff_timeline"(text, text, integer)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_payment_read_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_payment_signed_service(function_signature) AS (
  VALUES
    ('public."grainline_order_payment_signed_refund_apply"(text, bigint, text, bigint, integer, text, text, integer, text, bigint, text)'),
    ('public."grainline_order_payment_signed_dispute_apply"(text, bigint, text, text, bigint, integer, text, text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_payment_signed_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_payment_signed_service(function_signature) AS (
  VALUES
    ('public."grainline_order_payment_signed_refund_apply"(text, bigint, text, bigint, integer, text, text, integer, text, bigint, text)'),
    ('public."grainline_order_payment_signed_dispute_apply"(text, bigint, text, text, bigint, integer, text, text, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_payment_signed_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Stripe-dispute seller-funds recovery is private, generation-fenced provider
-- state. Runtime receives only the four exact claim/finalize/health operations.
WITH order_dispute_recovery_service(function_signature) AS (
  VALUES
    ('public."grainline_order_dispute_recovery_event_claim"(text)'),
    ('public."grainline_order_dispute_recovery_finalize"(text,bigint,text,text,integer,text,text)'),
    ('public."grainline_order_dispute_recovery_claim_batch"(integer)'),
    ('public."grainline_order_dispute_recovery_health_summary"()')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM order_dispute_recovery_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_dispute_recovery_service(function_signature) AS (
  VALUES
    ('public."grainline_order_dispute_recovery_event_claim"(text)'),
    ('public."grainline_order_dispute_recovery_finalize"(text,bigint,text,text,integer,text,text)'),
    ('public."grainline_order_dispute_recovery_claim_batch"(integer)'),
    ('public."grainline_order_dispute_recovery_health_summary"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_dispute_recovery_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_dispute_recovery_service(function_signature) AS (
  VALUES
    ('public."grainline_order_dispute_recovery_event_claim"(text)'),
    ('public."grainline_order_dispute_recovery_finalize"(text,bigint,text,text,integer,text,text)'),
    ('public."grainline_order_dispute_recovery_claim_batch"(integer)'),
    ('public."grainline_order_dispute_recovery_health_summary"()')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_dispute_recovery_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Delivery-gated seller payouts remain private service state. Runtime may
-- claim/finalize generation-fenced attempts and read count-only health, but it
-- never receives direct access to either ledger table.
WITH order_seller_payout_private(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_payout_eligibility_project"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM order_seller_payout_private
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_seller_payout_service(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_payout_claim_batch"(integer)'),
    ('public."grainline_order_seller_payout_finalize"(text,bigint,text,text,integer,text)'),
    ('public."grainline_order_seller_payout_health_summary"()')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM order_seller_payout_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_seller_payout_service(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_payout_claim_batch"(integer)'),
    ('public."grainline_order_seller_payout_finalize"(text,bigint,text,text,integer,text)'),
    ('public."grainline_order_seller_payout_health_summary"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_seller_payout_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_seller_payout_service(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_payout_claim_batch"(integer)'),
    ('public."grainline_order_seller_payout_finalize"(text,bigint,text,text,integer,text)'),
    ('public."grainline_order_seller_payout_health_summary"()')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_seller_payout_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- The count-only Order operations summary is additive and absent during
-- historical-prefix replay. When present, converge it to the single reviewed
-- runtime EXECUTE grant.
SELECT
  'REVOKE ALL ON FUNCTION public.grainline_order_ops_health_summary() FROM PUBLIC'
WHERE to_regprocedure(
  'public.grainline_order_ops_health_summary()'
) IS NOT NULL;
\gexec

SELECT format(
  'REVOKE ALL ON FUNCTION public.grainline_order_ops_health_summary() FROM %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_order_ops_health_summary()'
) IS NOT NULL;
\gexec

SELECT format(
  'GRANT EXECUTE ON FUNCTION public.grainline_order_ops_health_summary() TO %I',
  :'runtime_role'
)
WHERE to_regprocedure(
  'public.grainline_order_ops_health_summary()'
) IS NOT NULL;
\gexec

-- Ambiguous Order-refund reconciliation is an additive compatible boundary.
-- Keep the immutable trigger helper private and expose only the four exact,
-- source-bound operations when the reviewed migration is present.
WITH order_refund_reconciliation_authority(function_signature, runtime_execute) AS (
  VALUES
    ('public."grainline_order_refund_reconciliation_immutable"()', false),
    ('public."grainline_order_refund_reconciliation_prepare"(text, text)', true),
    ('public."grainline_order_refund_claim_mark_ambiguous"(text, bigint, text)', true),
    ('public."grainline_order_refund_reconcile"(text, text, bigint, text, text, bigint, text, text)', true),
    ('public."grainline_blocked_checkout_refund_reconciliation_record"(text, text, bigint, text, text, text, integer)', true)
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM order_refund_reconciliation_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_refund_reconciliation_authority(function_signature, runtime_execute) AS (
  VALUES
    ('public."grainline_order_refund_reconciliation_immutable"()', false),
    ('public."grainline_order_refund_reconciliation_prepare"(text, text)', true),
    ('public."grainline_order_refund_claim_mark_ambiguous"(text, bigint, text)', true),
    ('public."grainline_order_refund_reconcile"(text, text, bigint, text, text, bigint, text, text)', true),
    ('public."grainline_blocked_checkout_refund_reconciliation_record"(text, text, bigint, text, text, text, integer)', true)
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_refund_reconciliation_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_refund_reconciliation_authority(function_signature, runtime_execute) AS (
  VALUES
    ('public."grainline_order_refund_reconciliation_immutable"()', false),
    ('public."grainline_order_refund_reconciliation_prepare"(text, text)', true),
    ('public."grainline_order_refund_claim_mark_ambiguous"(text, bigint, text)', true),
    ('public."grainline_order_refund_reconcile"(text, text, bigint, text, text, bigint, text, text)', true),
    ('public."grainline_blocked_checkout_refund_reconciliation_record"(text, text, bigint, text, text, text, integer)', true)
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_refund_reconciliation_authority
 WHERE runtime_execute
   AND to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Listing preparation converts every direct Listing read/write into a bounded
-- fixed authority while RLS is still off. Re-provisioning must converge the
-- complete candidate surface without exposing staff or implementation helpers
-- to the ordinary runtime role.
WITH listing_domain_candidate(function_signature, runtime_execute) AS (
  VALUES
    ('public."grainline_seller_staff_listing_review_transition"(text,text,text,text,timestamp without time zone)', false),
    ('public."grainline_seller_staff_listing_remove_transition"(text,text,text,timestamp without time zone)', false),
    ('public."grainline_seller_staff_listing_undo_transition"(text,text,text)', false),
    ('public."grainline_seller_staff_listing_review_queue"(text,integer)', false),
    ('public."grainline_listing_staff_reference_targets"(text, text[])', false),
    ('public."grainline_listing_staff_seller_active_public_count"(text, text)', false),
    ('public."grainline_listing_actor_review_contexts"(text[])', true),
    ('public."grainline_listing_public_customer_photo_page"(text,integer,integer)', true),
    ('public."grainline_listing_owner_editor"(text)', true),
    ('public."grainline_listing_owner_export_page"(timestamp without time zone,text,integer)', true),
    ('public."grainline_listing_owner_catalog_page"(text,jsonb,integer,integer)', true),
    ('public."grainline_listing_owner_summary_page"(text,text,boolean,integer,timestamp without time zone,text,integer)', true),
    ('public."grainline_listing_owner_workshop_summary"()', true),
    ('public."grainline_listing_owner_counts"()', true),
    ('public."grainline_listing_owner_rating_buckets"(bigint,bigint,boolean)', true),
    ('public."grainline_listing_seller_rating_summary_refresh"(text)', true),
    ('public."grainline_listing_reviewer_rating_seller_ids"(text)', true),
    ('public."grainline_listing_service_quality_score_apply"(jsonb)', true),
    ('public."grainline_listing_owner_stock_lock"(text,text)', true),
    ('public."grainline_listing_owner_stock_apply"(text,text,boolean,integer,integer)', true),
    ('public."grainline_listing_owner_action_state"(text)', true),
    ('public."grainline_listing_actor_transaction_source_core"(text,boolean)', false),
    ('public."grainline_listing_actor_transaction_source"(text)', true),
    ('public."grainline_listing_actor_cart_transaction_sources"(text)', true),
    ('public."grainline_listing_public_analytics_increment"(text,text)', true),
    ('public."grainline_listing_public_catalog_page"(jsonb, integer, integer)', true),
    ('public."grainline_listing_public_title_suggestions"(text)', true),
    ('public."grainline_listing_detail_source_core"(text)', false),
    ('public."grainline_listing_actor_detail_source"(text)', true),
    ('public."grainline_listing_staff_detail_source"(text, text)', false),
    ('public."grainline_listing_owner_ai_review_context"(text)', true),
    ('public."grainline_listing_owner_assign_metros"(text,timestamp without time zone,text,text)', true),
    ('public."grainline_listing_children_replace_core"(text,integer,jsonb,jsonb)', false),
    ('public."grainline_listing_owner_create"(text,text,boolean,text,text,text,text,integer,text[],text,text[],double precision,double precision,double precision,double precision,double precision,double precision,integer,text,text,integer,integer,integer,integer,jsonb,jsonb)', true),
    ('public."grainline_listing_owner_content_update"(text,timestamp without time zone,text,text,text,text,integer,boolean,text[],text,text[],double precision,double precision,double precision,double precision,double precision,double precision,integer,text,text,integer,integer,integer,integer,jsonb,jsonb)', true),
    ('public."grainline_listing_owner_alt_text_backfill"(text,text[],text[])', true),
    ('public."grainline_listing_account_deletion_redact"(text,text,bigint,uuid,timestamp without time zone)', true),
    ('public."grainline_listing_owner_delete_lock"(text)', true),
    ('public."grainline_listing_owner_archive"(text,timestamp without time zone)', true),
    ('public."grainline_listing_owner_hard_delete"(text,timestamp without time zone)', true),
    ('public."grainline_listing_owner_transition"(text,text,timestamp without time zone)', true),
    ('public."grainline_listing_owner_review_transition"(text,timestamp without time zone,text,text,text[],double precision)', true),
    ('public."grainline_listing_message_context_titles"(text)', true),
    ('public."grainline_listing_materials_guard"()', false)
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM listing_domain_candidate
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH listing_domain_candidate(function_signature, runtime_execute) AS (
  VALUES
    ('public."grainline_listing_actor_review_contexts"(text[])', true),
    ('public."grainline_listing_public_customer_photo_page"(text,integer,integer)', true),
    ('public."grainline_listing_owner_editor"(text)', true),
    ('public."grainline_listing_owner_export_page"(timestamp without time zone,text,integer)', true),
    ('public."grainline_listing_owner_catalog_page"(text,jsonb,integer,integer)', true),
    ('public."grainline_listing_owner_summary_page"(text,text,boolean,integer,timestamp without time zone,text,integer)', true),
    ('public."grainline_listing_owner_workshop_summary"()', true),
    ('public."grainline_listing_owner_counts"()', true),
    ('public."grainline_listing_owner_rating_buckets"(bigint,bigint,boolean)', true),
    ('public."grainline_listing_seller_rating_summary_refresh"(text)', true),
    ('public."grainline_listing_reviewer_rating_seller_ids"(text)', true),
    ('public."grainline_listing_service_quality_score_apply"(jsonb)', true),
    ('public."grainline_listing_owner_stock_lock"(text,text)', true),
    ('public."grainline_listing_owner_stock_apply"(text,text,boolean,integer,integer)', true),
    ('public."grainline_listing_owner_action_state"(text)', true),
    ('public."grainline_listing_actor_transaction_source"(text)', true),
    ('public."grainline_listing_actor_cart_transaction_sources"(text)', true),
    ('public."grainline_listing_public_analytics_increment"(text,text)', true),
    ('public."grainline_listing_public_catalog_page"(jsonb, integer, integer)', true),
    ('public."grainline_listing_public_title_suggestions"(text)', true),
    ('public."grainline_listing_actor_detail_source"(text)', true),
    ('public."grainline_listing_owner_ai_review_context"(text)', true),
    ('public."grainline_listing_owner_assign_metros"(text,timestamp without time zone,text,text)', true),
    ('public."grainline_listing_owner_create"(text,text,boolean,text,text,text,text,integer,text[],text,text[],double precision,double precision,double precision,double precision,double precision,double precision,integer,text,text,integer,integer,integer,integer,jsonb,jsonb)', true),
    ('public."grainline_listing_owner_content_update"(text,timestamp without time zone,text,text,text,text,integer,boolean,text[],text,text[],double precision,double precision,double precision,double precision,double precision,double precision,integer,text,text,integer,integer,integer,integer,jsonb,jsonb)', true),
    ('public."grainline_listing_owner_alt_text_backfill"(text,text[],text[])', true),
    ('public."grainline_listing_account_deletion_redact"(text,text,bigint,uuid,timestamp without time zone)', true),
    ('public."grainline_listing_owner_delete_lock"(text)', true),
    ('public."grainline_listing_owner_archive"(text,timestamp without time zone)', true),
    ('public."grainline_listing_owner_hard_delete"(text,timestamp without time zone)', true),
    ('public."grainline_listing_owner_transition"(text,text,timestamp without time zone)', true),
    ('public."grainline_listing_owner_review_transition"(text,timestamp without time zone,text,text,text[],double precision)', true),
    ('public."grainline_listing_message_context_titles"(text)', true)
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM listing_domain_candidate
 WHERE runtime_execute
   AND to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- CheckoutStockReservation compatible preparation keeps predecessor table
-- grants while adding only the fixed lifecycle surface. The functions may be
-- absent before that migration, so every convergence statement is catalog-
-- guarded. Private validation/trigger/source helpers are handled above.
-- Once the source-cutover migration is complete, provisioning must never
-- restore runtime access to the four legacy creators. Refuse a partial or
-- checksum-drifted ledger row before touching any grants.
WITH cutover_ledger AS (
  SELECT
    pg_catalog.count(*)::integer AS row_count,
    pg_catalog.count(*) FILTER (
      WHERE checksum = 'f66b5314f6116a2900b06c98e0a5cb0236684ab8c0c712e5d6059a758571ae61'
        AND finished_at IS NOT NULL
        AND rolled_back_at IS NULL
        AND applied_steps_count = 1
    )::integer AS exact_count
  FROM public._prisma_migrations
  WHERE migration_name =
    '20260926012300_retire_legacy_checkout_reservation_creators'
), failure AS (
  SELECT
    'legacy checkout retirement ledger drifted; refusing runtime-role provisioning'
      AS message
  FROM cutover_ledger
  WHERE row_count <> 0 AND (row_count <> 1 OR exact_count <> 1)
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT exact_count = 1 FROM cutover_ledger), false)
    AS grainline_checkout_source_cutover_applied;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_reservation_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_reservation_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

WITH checkout_reservation_service(function_signature) AS (
  VALUES
    ('public."grainline_checkout_reservation_create_cart"(text, text, text, text, text)'),
    ('public."grainline_checkout_reservation_create_single"(text, text, integer, text)'),
    ('public."grainline_checkout_reservation_create_cart_consistent"(text, text, text, text, text, jsonb)'),
    ('public."grainline_checkout_reservation_create_single_consistent"(text, text, integer, text[], text, jsonb)'),
    ('public."grainline_checkout_reservation_bind_session"(text, text, text, text)'),
    ('public."grainline_checkout_reservation_complete"(text, bigint, text, text)'),
    ('public."grainline_checkout_reservation_checkout_abort"(text, text, text)'),
    ('public."grainline_checkout_reservation_webhook_restore"(text, bigint, text)'),
    ('public."grainline_checkout_reservation_buyer_expired_restore"(text, text)'),
    ('public."grainline_checkout_reservation_seller_expired_restore"(text, text)'),
    ('public."grainline_checkout_reservation_repair_claim_batch"(integer)'),
    ('public."grainline_checkout_reservation_account_claim_batch"(text, integer)'),
    ('public."grainline_checkout_reservation_repair_finalize"(text, bigint, text)'),
    ('public."grainline_checkout_reservation_prune_batch"(integer)'),
    ('public."grainline_checkout_reservation_resume"(text, text)'),
    ('public."grainline_checkout_reservation_export"(text)'),
    ('public."grainline_checkout_reservation_account_scrub"(text)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM checkout_reservation_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH checkout_reservation_service(function_signature) AS (
  VALUES
    ('public."grainline_checkout_reservation_create_cart"(text, text, text, text, text)'),
    ('public."grainline_checkout_reservation_create_single"(text, text, integer, text)'),
    ('public."grainline_checkout_reservation_create_cart_consistent"(text, text, text, text, text, jsonb)'),
    ('public."grainline_checkout_reservation_create_single_consistent"(text, text, integer, text[], text, jsonb)'),
    ('public."grainline_checkout_reservation_bind_session"(text, text, text, text)'),
    ('public."grainline_checkout_reservation_complete"(text, bigint, text, text)'),
    ('public."grainline_checkout_reservation_checkout_abort"(text, text, text)'),
    ('public."grainline_checkout_reservation_webhook_restore"(text, bigint, text)'),
    ('public."grainline_checkout_reservation_buyer_expired_restore"(text, text)'),
    ('public."grainline_checkout_reservation_seller_expired_restore"(text, text)'),
    ('public."grainline_checkout_reservation_repair_claim_batch"(integer)'),
    ('public."grainline_checkout_reservation_account_claim_batch"(text, integer)'),
    ('public."grainline_checkout_reservation_repair_finalize"(text, bigint, text)'),
    ('public."grainline_checkout_reservation_prune_batch"(integer)'),
    ('public."grainline_checkout_reservation_resume"(text, text)'),
    ('public."grainline_checkout_reservation_export"(text)'),
    ('public."grainline_checkout_reservation_account_scrub"(text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM checkout_reservation_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH checkout_reservation_service(function_signature, legacy_creator) AS (
  VALUES
    ('public."grainline_checkout_reservation_create_cart"(text, text, text, text, text)', true),
    ('public."grainline_checkout_reservation_create_single"(text, text, integer, text)', true),
    ('public."grainline_checkout_reservation_create_cart_consistent"(text, text, text, text, text, jsonb)', true),
    ('public."grainline_checkout_reservation_create_single_consistent"(text, text, integer, text[], text, jsonb)', true),
    ('public."grainline_checkout_reservation_bind_session"(text, text, text, text)', false),
    ('public."grainline_checkout_reservation_complete"(text, bigint, text, text)', false),
    ('public."grainline_checkout_reservation_checkout_abort"(text, text, text)', false),
    ('public."grainline_checkout_reservation_webhook_restore"(text, bigint, text)', false),
    ('public."grainline_checkout_reservation_buyer_expired_restore"(text, text)', false),
    ('public."grainline_checkout_reservation_seller_expired_restore"(text, text)', false),
    ('public."grainline_checkout_reservation_repair_claim_batch"(integer)', false),
    ('public."grainline_checkout_reservation_account_claim_batch"(text, integer)', false),
    ('public."grainline_checkout_reservation_repair_finalize"(text, bigint, text)', false),
    ('public."grainline_checkout_reservation_prune_batch"(integer)', false),
    ('public."grainline_checkout_reservation_resume"(text, text)', false),
    ('public."grainline_checkout_reservation_export"(text)', false),
    ('public."grainline_checkout_reservation_account_scrub"(text)', false)
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM checkout_reservation_service
 WHERE to_regprocedure(function_signature) IS NOT NULL
   AND (
     NOT legacy_creator
     OR NOT :'grainline_checkout_source_cutover_applied'::boolean
   );
\gexec
\unset grainline_checkout_source_cutover_applied

-- CheckoutStockReservation is a policyless service ledger once Phase A is
-- active. Refuse partial posture, and ensure the broad compatibility grant
-- above cannot escape this transaction after activation.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)::integer
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'CheckoutStockReservation'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND policy_count = 0) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'CheckoutStockReservation RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS checkout_stock_reservation_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_reservation_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_reservation_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :checkout_stock_reservation_rls_active
REVOKE ALL ON TABLE public."CheckoutStockReservation"
  FROM PUBLIC, :"runtime_role";
REVOKE EXECUTE ON FUNCTION
  public.grainline_checkout_reservation_create_cart(text, text, text, text, text),
  public.grainline_checkout_reservation_create_single(text, text, integer, text)
  FROM PUBLIC, :"runtime_role";
\endif
\unset checkout_stock_reservation_rls_active

-- These private ledgers have no runtime/PUBLIC table authority. Most sit
-- behind fixed functions with policyless FORCE RLS. SellerProfilePrivate also
-- stays zero-direct through its pre-RLS, policyless ENABLE and later FORCE
-- postures; its fixed-function conversion has already completed.
SELECT format(
  'REVOKE ALL ON TABLE public.%I FROM PUBLIC, %I',
  private_table.table_name,
  :'runtime_role'
)
FROM (
  VALUES
    ('CaseResolutionClaim'),
    ('CaseStripeDisputeApplication'),
    ('CaseSellerRefundApplication'),
    ('CaseOpenApplication'),
    ('DirectUploadReference'),
    ('OrderDisputeRecovery'),
    ('OrderRefundReconciliation'),
    ('OrderSellerPayout'),
    ('OrderSellerPayoutAttempt'),
    ('UserClerkLifecycleSync'),
    ('SellerProfilePrivate'),
    ('SellerExactMapConsentEvent')
) AS private_table(table_name)
WHERE to_regclass(format('public.%I', private_table.table_name)) IS NOT NULL;
\gexec

-- SellerProfilePrivate application operations are the only ordinary-runtime
-- path to private Stripe provider identity. They may be absent before the
-- reviewed application-authority preparation migration.
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
FROM (
  VALUES
    ('public."grainline_seller_stripe_owner_state"(text)'),
    ('public."grainline_seller_stripe_account_bind"(text, text, text, text, text)'),
    ('public."grainline_seller_stripe_reconciliation_page"(text, integer)'),
    ('public."grainline_seller_stripe_mirror_state"(text)'),
    ('public."grainline_seller_stripe_charges_update"(text, text, boolean)'),
    ('public."grainline_seller_shipping_quote_state"(text, text, text, text)'),
    ('public."grainline_seller_checkout_private_state"(text, text, text, text)'),
    ('public."grainline_seller_owner_private_state"(text)'),
    ('public."grainline_seller_owner_onboarding_step_update"(text, text, integer, integer)'),
    ('public."grainline_seller_owner_onboarding_complete"(text, text)'),
    ('public."grainline_seller_owner_shop_settings_update"(text, text, text, text, double precision, double precision, double precision, boolean, integer, integer, boolean, boolean, text[], text, text, text, text, text, text, text, text, double precision, double precision, double precision, integer)'),
    ('public."grainline_seller_account_deletion_pause"(text, text, text, bigint, uuid)'),
    ('public."grainline_seller_account_deletion_anonymize"(text, text, boolean, text, text, text, text, bigint, uuid)'),
    ('public."grainline_seller_account_deletion_reconciliation_clear"(text, text, text, bigint, uuid)'),
    ('public."grainline_seller_profile_view_record"(text, date)'),
    ('public."grainline_seller_owner_guild_master_application_record"(text, text, timestamp without time zone)'),
    ('public."grainline_seller_guild_listing_threshold_sync"(text)'),
    ('public."grainline_seller_guild_member_cron_batch"(text, integer)'),
    ('public."grainline_seller_guild_metrics_cron_batch"(text, integer)'),
    ('public."grainline_seller_guild_metrics_apply"(text, timestamp without time zone)'),
    ('public."grainline_seller_guild_member_revoke"(text)')
) AS seller_stripe_authority(function_signature)
WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
FROM (
  VALUES
    ('public."grainline_seller_stripe_owner_state"(text)'),
    ('public."grainline_seller_stripe_account_bind"(text, text, text, text, text)'),
    ('public."grainline_seller_stripe_reconciliation_page"(text, integer)'),
    ('public."grainline_seller_stripe_mirror_state"(text)'),
    ('public."grainline_seller_stripe_charges_update"(text, text, boolean)'),
    ('public."grainline_seller_shipping_quote_state"(text, text, text, text)'),
    ('public."grainline_seller_checkout_private_state"(text, text, text, text)'),
    ('public."grainline_seller_owner_private_state"(text)'),
    ('public."grainline_seller_owner_onboarding_step_update"(text, text, integer, integer)'),
    ('public."grainline_seller_owner_onboarding_complete"(text, text)'),
    ('public."grainline_seller_owner_shop_settings_update"(text, text, text, text, double precision, double precision, double precision, boolean, integer, integer, boolean, boolean, text[], text, text, text, text, text, text, text, text, double precision, double precision, double precision, integer)'),
    ('public."grainline_seller_account_deletion_pause"(text, text, text, bigint, uuid)'),
    ('public."grainline_seller_account_deletion_anonymize"(text, text, boolean, text, text, text, text, bigint, uuid)'),
    ('public."grainline_seller_account_deletion_reconciliation_clear"(text, text, text, bigint, uuid)'),
    ('public."grainline_seller_profile_view_record"(text, date)'),
    ('public."grainline_seller_owner_guild_master_application_record"(text, text, timestamp without time zone)'),
    ('public."grainline_seller_guild_listing_threshold_sync"(text)'),
    ('public."grainline_seller_guild_member_cron_batch"(text, integer)'),
    ('public."grainline_seller_guild_metrics_cron_batch"(text, integer)'),
    ('public."grainline_seller_guild_metrics_apply"(text, timestamp without time zone)'),
    ('public."grainline_seller_guild_member_revoke"(text)')
) AS seller_stripe_authority(function_signature)
WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- MakerVerification preparation keeps predecessor table CRUD until activation.
-- Converge the four actor-bound owner operations without exposing the isolated
-- staff queue or the three lock-envelope implementation functions.
WITH maker_verification_private(function_signature) AS (
  VALUES
    ('public."grainline_maker_verification_staff_pending_count"(text)'),
    ('public."grainline_maker_verification_staff_pending_page"(text, timestamp without time zone, text, integer)'),
    ('public."grainline_seller_guild_staff_master_pending_count"(text)'),
    ('public."grainline_seller_guild_staff_master_pending_page"(text, timestamp without time zone, text, integer)'),
    ('public."grainline_seller_guild_staff_roster_count"(text, text)'),
    ('public."grainline_seller_guild_staff_roster_page"(text, text, timestamp without time zone, text, integer)'),
    ('public."grainline_seller_guild_staff_transition_prepared_impl"(text, text, text, text, text, boolean)'),
    ('public."grainline_seller_guild_member_revoke_prepared_impl"(text)'),
    ('public."grainline_seller_guild_metrics_apply_prepared_impl"(text, timestamp without time zone)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
FROM maker_verification_private
WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH maker_verification_owner(function_signature) AS (
  VALUES
    ('public."grainline_maker_verification_owner_member_apply"(text, integer, text, boolean)'),
    ('public."grainline_maker_verification_owner_master_apply"(text, text, boolean)'),
    ('public."grainline_maker_verification_owner_export"()'),
    ('public."grainline_maker_verification_owner_delete_redact"(timestamp without time zone)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
FROM maker_verification_owner
WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH maker_verification_owner(function_signature) AS (
  VALUES
    ('public."grainline_maker_verification_owner_member_apply"(text, integer, text, boolean)'),
    ('public."grainline_maker_verification_owner_master_apply"(text, text, boolean)'),
    ('public."grainline_maker_verification_owner_export"()'),
    ('public."grainline_maker_verification_owner_delete_redact"(timestamp without time zone)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
FROM maker_verification_owner
WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Public SellerProfile remains in additive preparation. Converge every fixed
-- candidate authority that exists, while keeping staff-only operations out of
-- the ordinary runtime role. This block is intentionally complete so a
-- provisioning replay cannot depend on which preparation migration ran last.
WITH seller_profile_public_candidate(function_signature, runtime_execute) AS (
  VALUES
    ('public."grainline_seller_actor_account_feed_cards"(text[])', true),
    ('public."grainline_seller_actor_cart_transaction_states"(text)', true),
    ('public."grainline_seller_actor_listing_transaction_state"(text)', true),
    ('public."grainline_seller_actor_conversation_cards"(text[])', true),
    ('public."grainline_seller_owner_account_summary"()', true),
    ('public."grainline_seller_owner_avatar_clear"(text)', true),
    ('public."grainline_seller_owner_blog_editor"()', true),
    ('public."grainline_seller_owner_bootstrap"(text,text,text)', true),
    ('public."grainline_seller_owner_core"()', true),
    ('public."grainline_seller_owner_dashboard_state"()', true),
    ('public."grainline_seller_owner_featured_listing_toggle"(text,text)', true),
    ('public."grainline_seller_owner_guild_application_state"(text)', true),
    ('public."grainline_seller_owner_guild_dashboard_state"(text)', true),
    ('public."grainline_seller_owner_listing_metro_source"(text)', true),
    ('public."grainline_seller_owner_listing_publish_review"(text)', true),
    ('public."grainline_seller_owner_listing_review"()', true),
    ('public."grainline_seller_owner_review_reply"(text,text,text)', true),
    ('public."grainline_seller_owner_metro_assignment_update"(text,text,text)', true),
    ('public."grainline_seller_owner_export_profile"()', true),
    ('public."grainline_seller_owner_follow_export"()', true),
    ('public."grainline_seller_owner_following_count"()', true),
    ('public."grainline_seller_owner_following_page"(integer,integer)', true),
    ('public."grainline_seller_owner_saved_listing_count"()', true),
    ('public."grainline_seller_owner_saved_listing_page"(integer,integer)', true),
    ('public."grainline_seller_owner_saved_blog_post_count"()', true),
    ('public."grainline_seller_owner_saved_blog_post_page"(integer,integer)', true),
    ('public."grainline_seller_owner_onboarding_step_one_update"(text,text,text,text,text,text)', true),
    ('public."grainline_seller_owner_onboarding_step_two_update"(text,integer,text,text,text,text,boolean)', true),
    ('public."grainline_seller_owner_onboarding_state"(text)', true),
    ('public."grainline_seller_owner_profile_editor_state"(text)', true),
    ('public."grainline_seller_owner_profile_update"(text,text,text,text,text,text,text,integer,text,text,text,text[],text[],boolean,text,text,text,text,text,text,text,text,boolean,boolean,integer,boolean,integer)', true),
    ('public."grainline_seller_owner_shop_settings_state"(text)', true),
    ('public."grainline_seller_owner_shop_settings_update"(text,text,text,text,double precision,double precision,double precision,boolean,boolean,integer,double precision,double precision,integer,integer,boolean,boolean,text[],text,text,text,text,text,text,text,text,double precision,double precision,double precision,integer)', true),
    ('public."grainline_seller_owner_vacation_update"(text,boolean,bigint,text)', true),
    ('public."grainline_seller_public_blog_author"(text)', true),
    ('public."grainline_seller_public_blog_author_sitemap"(integer,integer)', true),
    ('public."grainline_seller_public_blog_tags"(integer)', true),
    ('public."grainline_seller_public_commission_interest_cards"(text,integer)', true),
    ('public."grainline_seller_public_commission_interest_counts"(text[])', true),
    ('public."grainline_seller_owner_commission_interest_summaries"(text[],integer)', true),
    ('public."grainline_seller_service_commission_interest_targets"(text,integer)', true),
    ('public."grainline_seller_public_browse_nearby"(double precision,double precision,double precision)', true),
    ('public."grainline_seller_public_customer_photo_header"(text)', true),
    ('public."grainline_seller_public_featured_makers"()', true),
    ('public."grainline_seller_public_favorite_target"(text)', true),
    ('public."grainline_seller_public_review_vote_target"(text)', true),
    ('public."grainline_seller_participant_conversation_listing_target"(text,text)', true),
    ('public."grainline_seller_actor_conversation_context_listing"(text)', true),
    ('public."grainline_seller_actor_listing_detail_profile"(text)', true),
    ('public."grainline_seller_actor_similar_listing_candidates"(text)', true),
    ('public."grainline_seller_service_quality_score_batch"(text,integer)', true),
    ('public."grainline_seller_service_quality_score_zero_ineligible"()', true),
    ('public."grainline_seller_actor_report_resource_target"(text,text,text)', true),
    ('public."grainline_seller_actor_review_listing_target"(text)', true),
    ('public."grainline_seller_public_follower_listing_target"(text,text)', true),
    ('public."grainline_seller_public_recently_viewed_listings"(text[])', true),
    ('public."grainline_seller_public_follow_create"(text,text)', true),
    ('public."grainline_seller_public_follow_delete"(text)', true),
    ('public."grainline_seller_public_follow_state"(text)', true),
    ('public."grainline_seller_public_footer_metros"()', true),
    ('public."grainline_seller_public_location"(text,text)', true),
    ('public."grainline_seller_public_map_card"(text)', true),
    ('public."grainline_seller_public_map_metros"()', true),
    ('public."grainline_seller_public_map_points"(integer)', true),
    ('public."grainline_seller_public_marketplace_counts"()', true),
    ('public."grainline_seller_public_marketplace_rating_average"()', true),
    ('public."grainline_seller_public_listing_tags"(integer)', true),
    ('public."grainline_seller_public_listing_cards"(text[])', true),
    ('public."grainline_seller_public_metro_count"(text,boolean,boolean)', true),
    ('public."grainline_seller_public_metro_makers"(text,boolean,integer)', true),
    ('public."grainline_seller_public_metro_static_slugs"()', true),
    ('public."grainline_seller_public_name_suggestions"(text,text,boolean,integer)', true),
    ('public."grainline_seller_public_nearby_metros"(text)', true),
    ('public."grainline_seller_public_profile"(text)', true),
    ('public."grainline_seller_public_report_target"(text,text)', true),
    ('public."grainline_seller_public_similar_makers"(text,integer)', true),
    ('public."grainline_seller_public_sitemap_counts"()', true),
    ('public."grainline_seller_public_sitemap_page"(text,integer,integer)', true),
    ('public."grainline_seller_public_seller_tags"(text,integer)', true),
    ('public."grainline_seller_public_view_target"(text)', true),
    ('public."grainline_seller_service_founding_maker_grant"(text)', true),
    ('public."grainline_seller_service_metrics_identity"(text)', true),
    ('public."grainline_seller_service_welcome_name"(text)', true),
    ('public."grainline_seller_transaction_blocked_pair_targets"(text,text)', true),
    ('public."grainline_user_block_follow_cleanup"(text)', true),
    ('public."grainline_seller_staff_feature_transition"(text,text,text)', false),
    ('public."grainline_seller_staff_listing_review_transition"(text,text,text,text)', false),
    ('public."grainline_seller_staff_listing_detail_profile"(text,text)', false),
    ('public."grainline_seller_staff_broadcast_targets"(text,text[])', false),
    ('public."grainline_seller_staff_orderability_transition"(text,text,boolean,boolean,boolean,boolean)', true),
    ('public."grainline_seller_staff_report_targets"(text,text[])', false),
    ('public."grainline_seller_staff_verification_target"(text,text)', false)
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM seller_profile_public_candidate
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH seller_profile_public_candidate(function_signature, runtime_execute) AS (
  VALUES
    ('public."grainline_seller_actor_account_feed_cards"(text[])', true),
    ('public."grainline_seller_actor_cart_transaction_states"(text)', true),
    ('public."grainline_seller_actor_listing_transaction_state"(text)', true),
    ('public."grainline_seller_actor_conversation_cards"(text[])', true),
    ('public."grainline_seller_owner_account_summary"()', true),
    ('public."grainline_seller_owner_avatar_clear"(text)', true),
    ('public."grainline_seller_owner_blog_editor"()', true),
    ('public."grainline_seller_owner_bootstrap"(text,text,text)', true),
    ('public."grainline_seller_owner_core"()', true),
    ('public."grainline_seller_owner_dashboard_state"()', true),
    ('public."grainline_seller_owner_featured_listing_toggle"(text,text)', true),
    ('public."grainline_seller_owner_guild_application_state"(text)', true),
    ('public."grainline_seller_owner_guild_dashboard_state"(text)', true),
    ('public."grainline_seller_owner_listing_metro_source"(text)', true),
    ('public."grainline_seller_owner_listing_publish_review"(text)', true),
    ('public."grainline_seller_owner_listing_review"()', true),
    ('public."grainline_seller_owner_review_reply"(text,text,text)', true),
    ('public."grainline_seller_owner_metro_assignment_update"(text,text,text)', true),
    ('public."grainline_seller_owner_export_profile"()', true),
    ('public."grainline_seller_owner_follow_export"()', true),
    ('public."grainline_seller_owner_following_count"()', true),
    ('public."grainline_seller_owner_following_page"(integer,integer)', true),
    ('public."grainline_seller_owner_saved_listing_count"()', true),
    ('public."grainline_seller_owner_saved_listing_page"(integer,integer)', true),
    ('public."grainline_seller_owner_saved_blog_post_count"()', true),
    ('public."grainline_seller_owner_saved_blog_post_page"(integer,integer)', true),
    ('public."grainline_seller_owner_onboarding_step_one_update"(text,text,text,text,text,text)', true),
    ('public."grainline_seller_owner_onboarding_step_two_update"(text,integer,text,text,text,text,boolean)', true),
    ('public."grainline_seller_owner_onboarding_state"(text)', true),
    ('public."grainline_seller_owner_profile_editor_state"(text)', true),
    ('public."grainline_seller_owner_profile_update"(text,text,text,text,text,text,text,integer,text,text,text,text[],text[],boolean,text,text,text,text,text,text,text,text,boolean,boolean,integer,boolean,integer)', true),
    ('public."grainline_seller_owner_shop_settings_state"(text)', true),
    ('public."grainline_seller_owner_shop_settings_update"(text,text,text,text,double precision,double precision,double precision,boolean,boolean,integer,double precision,double precision,integer,integer,boolean,boolean,text[],text,text,text,text,text,text,text,text,double precision,double precision,double precision,integer)', true),
    ('public."grainline_seller_owner_vacation_update"(text,boolean,bigint,text)', true),
    ('public."grainline_seller_public_blog_author"(text)', true),
    ('public."grainline_seller_public_blog_author_sitemap"(integer,integer)', true),
    ('public."grainline_seller_public_blog_tags"(integer)', true),
    ('public."grainline_seller_public_commission_interest_cards"(text,integer)', true),
    ('public."grainline_seller_public_commission_interest_counts"(text[])', true),
    ('public."grainline_seller_owner_commission_interest_summaries"(text[],integer)', true),
    ('public."grainline_seller_service_commission_interest_targets"(text,integer)', true),
    ('public."grainline_seller_public_browse_nearby"(double precision,double precision,double precision)', true),
    ('public."grainline_seller_public_customer_photo_header"(text)', true),
    ('public."grainline_seller_public_featured_makers"()', true),
    ('public."grainline_seller_public_favorite_target"(text)', true),
    ('public."grainline_seller_public_review_vote_target"(text)', true),
    ('public."grainline_seller_participant_conversation_listing_target"(text,text)', true),
    ('public."grainline_seller_actor_conversation_context_listing"(text)', true),
    ('public."grainline_seller_actor_listing_detail_profile"(text)', true),
    ('public."grainline_seller_actor_similar_listing_candidates"(text)', true),
    ('public."grainline_seller_service_quality_score_batch"(text,integer)', true),
    ('public."grainline_seller_service_quality_score_zero_ineligible"()', true),
    ('public."grainline_seller_actor_report_resource_target"(text,text,text)', true),
    ('public."grainline_seller_actor_review_listing_target"(text)', true),
    ('public."grainline_seller_public_follower_listing_target"(text,text)', true),
    ('public."grainline_seller_public_recently_viewed_listings"(text[])', true),
    ('public."grainline_seller_public_follow_create"(text,text)', true),
    ('public."grainline_seller_public_follow_delete"(text)', true),
    ('public."grainline_seller_public_follow_state"(text)', true),
    ('public."grainline_seller_public_footer_metros"()', true),
    ('public."grainline_seller_public_location"(text,text)', true),
    ('public."grainline_seller_public_map_card"(text)', true),
    ('public."grainline_seller_public_map_metros"()', true),
    ('public."grainline_seller_public_map_points"(integer)', true),
    ('public."grainline_seller_public_marketplace_counts"()', true),
    ('public."grainline_seller_public_marketplace_rating_average"()', true),
    ('public."grainline_seller_public_listing_tags"(integer)', true),
    ('public."grainline_seller_public_listing_cards"(text[])', true),
    ('public."grainline_seller_public_metro_count"(text,boolean,boolean)', true),
    ('public."grainline_seller_public_metro_makers"(text,boolean,integer)', true),
    ('public."grainline_seller_public_metro_static_slugs"()', true),
    ('public."grainline_seller_public_name_suggestions"(text,text,boolean,integer)', true),
    ('public."grainline_seller_public_nearby_metros"(text)', true),
    ('public."grainline_seller_public_profile"(text)', true),
    ('public."grainline_seller_public_report_target"(text,text)', true),
    ('public."grainline_seller_public_similar_makers"(text,integer)', true),
    ('public."grainline_seller_public_sitemap_counts"()', true),
    ('public."grainline_seller_public_sitemap_page"(text,integer,integer)', true),
    ('public."grainline_seller_public_seller_tags"(text,integer)', true),
    ('public."grainline_seller_public_view_target"(text)', true),
    ('public."grainline_seller_service_founding_maker_grant"(text)', true),
    ('public."grainline_seller_service_metrics_identity"(text)', true),
    ('public."grainline_seller_service_welcome_name"(text)', true),
    ('public."grainline_seller_transaction_blocked_pair_targets"(text,text)', true),
    ('public."grainline_user_block_follow_cleanup"(text)', true),
    ('public."grainline_seller_staff_feature_transition"(text,text,text)', false),
    ('public."grainline_seller_staff_listing_review_transition"(text,text,text,text)', false),
    ('public."grainline_seller_staff_listing_detail_profile"(text,text)', false),
    ('public."grainline_seller_staff_broadcast_targets"(text,text[])', false),
    ('public."grainline_seller_staff_orderability_transition"(text,text,boolean,boolean,boolean,boolean)', true),
    ('public."grainline_seller_staff_report_targets"(text,text[])', false),
    ('public."grainline_seller_staff_verification_target"(text,text)', false)
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM seller_profile_public_candidate
 WHERE runtime_execute
   AND to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Phase 0 creates these trigger functions without PUBLIC or ordinary-runtime
-- execution. Re-provisioning must converge that zero-direct boundary too.
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
FROM (
  VALUES
    ('public."grainline_seller_profile_deauthorize_compat"(text, text)'),
    ('public."grainline_seller_profile_private_initialize"()'),
    ('public."grainline_seller_profile_private_supported_snapshot_sync"()'),
    ('public."grainline_seller_profile_supported_snapshot_guard"()'),
    ('public."grainline_seller_exact_map_consent_revoke"()'),
    ('public."grainline_seller_exact_map_consent_event_immutable"()'),
    ('public."grainline_seller_profile_reconciliation_required_compat"(text, text, text, timestamp without time zone)')
) AS private_function(function_signature)
WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- DirectUpload preparation may be absent before its reviewed migrations.
-- When present, converge every function to zero PUBLIC authority, revoke all
-- direct runtime authority, then re-grant only the 21 fixed operations.
WITH direct_upload_authority(function_signature, runtime_execute) AS (
  VALUES
    ('public."grainline_direct_upload_actor_valid"(text)', false),
    ('public."grainline_direct_upload_case_attachment_bind"()', false),
    ('public."grainline_direct_upload_case_attachment_reference_trigger"()', false),
    ('public."grainline_direct_upload_identity_immutable"()', false),
    ('public."grainline_direct_upload_message_url_core"(text, text)', false),
    ('public."grainline_direct_upload_record_core"(text, text, text, text, text, integer, text, text, text)', false),
    ('public."grainline_direct_upload_reference_core"(text, text, text)', false),
    ('public."grainline_direct_upload_reference_guard"()', false),
    ('public."grainline_direct_upload_release_core"(text, text, text, text)', false),
    ('public."grainline_direct_upload_release_source_core"(text[], text, text)', false),
    ('public."grainline_direct_upload_source_delete_trigger"()', false),
    ('public."grainline_direct_upload_status_transition"()', false),
    ('public."grainline_direct_upload_sync_public_core"(text, text, text, text[], text[])', false),
    ('public."grainline_direct_upload_utc_now"()', false),
    ('public."grainline_direct_upload_record_processed_public"(text, text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_record_presigned_public"(text, text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_record_private_case"(text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_record_private_message"(text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_verify_public"(text, text, text)', true),
    ('public."grainline_direct_upload_owned_lookup"(text, text)', true),
    ('public."grainline_direct_upload_reference_case_attachment"(text, text)', true),
    ('public."grainline_direct_upload_case_attachment_read"(text, text, text)', true),
    ('public."grainline_direct_upload_cleanup_lease"(integer)', true),
    ('public."grainline_direct_upload_cleanup_complete"(text, text)', true),
    ('public."grainline_direct_upload_cleanup_fail"(text, text, text)', true),
    ('public."grainline_direct_upload_export"(text)', true),
    ('public."grainline_direct_upload_account_public_urls"(text)', true),
    ('public."grainline_direct_upload_release_for_account"(text)', true),
    ('public."grainline_direct_upload_sync_listing"(text, text)', true),
    ('public."grainline_direct_upload_sync_seller_profile"(text, text)', true),
    ('public."grainline_direct_upload_sync_review"(text, text)', true),
    ('public."grainline_direct_upload_sync_blog_post"(text, text)', true),
    ('public."grainline_direct_upload_sync_commission_request"(text, text)', true),
    ('public."grainline_direct_upload_sync_seller_broadcast"(text, text)', true),
    ('public."grainline_direct_upload_sync_legacy_message"(text, text)', true)
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM direct_upload_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH direct_upload_authority(function_signature, runtime_execute) AS (
  VALUES
    ('public."grainline_direct_upload_actor_valid"(text)', false),
    ('public."grainline_direct_upload_case_attachment_bind"()', false),
    ('public."grainline_direct_upload_case_attachment_reference_trigger"()', false),
    ('public."grainline_direct_upload_identity_immutable"()', false),
    ('public."grainline_direct_upload_message_url_core"(text, text)', false),
    ('public."grainline_direct_upload_record_core"(text, text, text, text, text, integer, text, text, text)', false),
    ('public."grainline_direct_upload_reference_core"(text, text, text)', false),
    ('public."grainline_direct_upload_reference_guard"()', false),
    ('public."grainline_direct_upload_release_core"(text, text, text, text)', false),
    ('public."grainline_direct_upload_release_source_core"(text[], text, text)', false),
    ('public."grainline_direct_upload_source_delete_trigger"()', false),
    ('public."grainline_direct_upload_status_transition"()', false),
    ('public."grainline_direct_upload_sync_public_core"(text, text, text, text[], text[])', false),
    ('public."grainline_direct_upload_utc_now"()', false),
    ('public."grainline_direct_upload_record_processed_public"(text, text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_record_presigned_public"(text, text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_record_private_case"(text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_record_private_message"(text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_verify_public"(text, text, text)', true),
    ('public."grainline_direct_upload_owned_lookup"(text, text)', true),
    ('public."grainline_direct_upload_reference_case_attachment"(text, text)', true),
    ('public."grainline_direct_upload_case_attachment_read"(text, text, text)', true),
    ('public."grainline_direct_upload_cleanup_lease"(integer)', true),
    ('public."grainline_direct_upload_cleanup_complete"(text, text)', true),
    ('public."grainline_direct_upload_cleanup_fail"(text, text, text)', true),
    ('public."grainline_direct_upload_export"(text)', true),
    ('public."grainline_direct_upload_account_public_urls"(text)', true),
    ('public."grainline_direct_upload_release_for_account"(text)', true),
    ('public."grainline_direct_upload_sync_listing"(text, text)', true),
    ('public."grainline_direct_upload_sync_seller_profile"(text, text)', true),
    ('public."grainline_direct_upload_sync_review"(text, text)', true),
    ('public."grainline_direct_upload_sync_blog_post"(text, text)', true),
    ('public."grainline_direct_upload_sync_commission_request"(text, text)', true),
    ('public."grainline_direct_upload_sync_seller_broadcast"(text, text)', true),
    ('public."grainline_direct_upload_sync_legacy_message"(text, text)', true)
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM direct_upload_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH direct_upload_authority(function_signature, runtime_execute) AS (
  VALUES
    ('public."grainline_direct_upload_record_processed_public"(text, text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_record_presigned_public"(text, text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_record_private_case"(text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_record_private_message"(text, text, text, text, integer)', true),
    ('public."grainline_direct_upload_verify_public"(text, text, text)', true),
    ('public."grainline_direct_upload_owned_lookup"(text, text)', true),
    ('public."grainline_direct_upload_reference_case_attachment"(text, text)', true),
    ('public."grainline_direct_upload_case_attachment_read"(text, text, text)', true),
    ('public."grainline_direct_upload_cleanup_lease"(integer)', true),
    ('public."grainline_direct_upload_cleanup_complete"(text, text)', true),
    ('public."grainline_direct_upload_cleanup_fail"(text, text, text)', true),
    ('public."grainline_direct_upload_export"(text)', true),
    ('public."grainline_direct_upload_account_public_urls"(text)', true),
    ('public."grainline_direct_upload_release_for_account"(text)', true),
    ('public."grainline_direct_upload_sync_listing"(text, text)', true),
    ('public."grainline_direct_upload_sync_seller_profile"(text, text)', true),
    ('public."grainline_direct_upload_sync_review"(text, text)', true),
    ('public."grainline_direct_upload_sync_blog_post"(text, text)', true),
    ('public."grainline_direct_upload_sync_commission_request"(text, text)', true),
    ('public."grainline_direct_upload_sync_seller_broadcast"(text, text)', true),
    ('public."grainline_direct_upload_sync_legacy_message"(text, text)', true)
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM direct_upload_authority
 WHERE runtime_execute
   AND to_regprocedure(function_signature) IS NOT NULL;
\gexec

\if :direct_upload_rls_active
REVOKE ALL ON FUNCTION
  public.grainline_direct_upload_record_private_message(
    text, text, text, text, integer
  )
  FROM :"runtime_role";
REVOKE ALL ON FUNCTION
  public.grainline_direct_upload_cleanup_lease(integer)
  FROM :"runtime_role";
REVOKE ALL ON FUNCTION
  public.grainline_direct_upload_cleanup_complete(text, text)
  FROM :"runtime_role";
REVOKE ALL ON FUNCTION
  public.grainline_direct_upload_cleanup_fail(text, text, text)
  FROM :"runtime_role";
\endif
\unset direct_upload_rls_active

-- These RPCs are introduced by a migration that runs after first-time role
-- provisioning. Skip them when they do not exist yet; their migration applies
-- the same least-privilege grants, and later provisioning runs converge drift.
WITH saved_search_rpc(function_signature) AS (
  VALUES
    ('public."grainline_saved_search_list"(text, integer, text)'),
    ('public."grainline_saved_search_delete_one"(text, text)')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM saved_search_rpc
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Once Notification RLS is active, provisioning also converges the entire
-- fixed RPC surface. The generic core remains owner-private; every other
-- recipient/service function gets direct non-grantable runtime EXECUTE only.
\if :notification_rls_active
REVOKE ALL ON FUNCTION public.grainline_notification_unread_count(text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_bell(text, integer) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_page(text, integer, integer) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_mark_one_read(text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_mark_many_read(text, text[]) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_mark_conversation_read(text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_export(text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_recent_low_stock(text, text, timestamp) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_core(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_source_fanout(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_social_event(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_message_event(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_case_event(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_commission_event(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_inventory_event(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_verification_event(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_moderation_event(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_account_warning(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_create_order_event(text, text, public."NotificationType", text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_claim_back_in_stock(text, text, text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_delete_for_account(text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_delete_blog_comment(text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_delete_seller_broadcast(text) FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_prune_read_batch() FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION public.grainline_notification_prune_unread_batch() FROM PUBLIC, :"runtime_role";

GRANT EXECUTE ON FUNCTION public.grainline_notification_unread_count(text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_bell(text, integer) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_page(text, integer, integer) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_mark_one_read(text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_mark_many_read(text, text[]) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_mark_conversation_read(text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_export(text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_recent_low_stock(text, text, timestamp) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_create_source_fanout(text, text, public."NotificationType", text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_create_social_event(text, text, public."NotificationType", text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_create_message_event(text, text, public."NotificationType", text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_create_case_event(text, text, public."NotificationType", text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_create_commission_event(text, text, public."NotificationType", text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_create_inventory_event(text, text, public."NotificationType", text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_create_verification_event(text, text, public."NotificationType", text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_create_moderation_event(text, text, public."NotificationType", text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_create_account_warning(text, text, public."NotificationType", text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_create_order_event(text, text, public."NotificationType", text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_claim_back_in_stock(text, text, text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_delete_for_account(text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_delete_blog_comment(text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_delete_seller_broadcast(text) TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_prune_read_batch() TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.grainline_notification_prune_unread_batch() TO :"runtime_role";
\endif
\unset notification_rls_active

-- Conversation/Message authority preparation may be absent before its
-- reviewed migration. When present, converge all function ACLs:
-- six generic helper cores stay owner-only and the 22 fixed projections /
-- operations are runtime-callable. Paired table-grant convergence is handled
-- above once exact RLS activation is detected.
WITH conversation_message_authority(function_signature) AS (
  VALUES
    ('public."grainline_conversation_staff_report_visible"(text)'),
    ('public."grainline_conversation_get"(text, text)'),
    ('public."grainline_conversation_pair"(text, text)'),
    ('public."grainline_message_list"(text, text, text, timestamp, text, integer)'),
    ('public."grainline_message_unread_count"(text)'),
    ('public."grainline_message_latest_custom_request"(text, text, text)'),
    ('public."grainline_message_report_target_valid"(text, text, text, text)'),
    ('public."grainline_message_export"(text)'),
    ('public."grainline_conversation_inbox"(text, boolean, text, timestamp, text, integer)'),
    ('public."grainline_conversation_inbox_owner"(boolean, text, timestamp, text, integer)'),
    ('public."grainline_message_unread_count_owner"()'),
    ('public."grainline_conversation_lock_pair_core"(text, text)'),
    ('public."grainline_conversation_listing_core"(text, text, text)'),
    ('public."grainline_conversation_get_or_create_core"(text, text, text, text)'),
    ('public."grainline_conversation_start"(text, text, text, text)'),
    ('public."grainline_message_send_ordinary"(text, text, text, text, text, text)'),
    ('public."grainline_conversation_set_archived"(text, text, boolean)'),
    ('public."grainline_message_mark_read"(text, text)'),
    ('public."grainline_conversation_claim_message_email"(text, text)'),
    ('public."grainline_conversation_enqueue_message_email"(text, text, text, text, text, text)'),
    ('public."grainline_message_send_custom_request"(text, text, text, text, text, text, integer, text, text)'),
    ('public."grainline_message_create_commission_interest"(text, text, text, text, text)'),
    ('public."grainline_message_send_custom_order_ready"(text, text, text)'),
    ('public."grainline_account_deletion_email_key_core"(text)'),
    ('public."grainline_account_deletion_regex_escape_core"(text)'),
    ('public."grainline_account_deletion_redact_text_core"(text, text[])'),
    ('public."grainline_message_redact_for_account_deletion"(text)'),
    ('public."grainline_seller_message_response_metrics"(text, timestamp)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
  function_signature
)
  FROM conversation_message_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH conversation_message_authority(function_signature) AS (
  VALUES
    ('public."grainline_conversation_staff_report_visible"(text)'),
    ('public."grainline_conversation_get"(text, text)'),
    ('public."grainline_conversation_pair"(text, text)'),
    ('public."grainline_message_list"(text, text, text, timestamp, text, integer)'),
    ('public."grainline_message_unread_count"(text)'),
    ('public."grainline_message_latest_custom_request"(text, text, text)'),
    ('public."grainline_message_report_target_valid"(text, text, text, text)'),
    ('public."grainline_message_export"(text)'),
    ('public."grainline_conversation_inbox"(text, boolean, text, timestamp, text, integer)'),
    ('public."grainline_conversation_inbox_owner"(boolean, text, timestamp, text, integer)'),
    ('public."grainline_message_unread_count_owner"()'),
    ('public."grainline_conversation_lock_pair_core"(text, text)'),
    ('public."grainline_conversation_listing_core"(text, text, text)'),
    ('public."grainline_conversation_get_or_create_core"(text, text, text, text)'),
    ('public."grainline_conversation_start"(text, text, text, text)'),
    ('public."grainline_message_send_ordinary"(text, text, text, text, text, text)'),
    ('public."grainline_conversation_set_archived"(text, text, boolean)'),
    ('public."grainline_message_mark_read"(text, text)'),
    ('public."grainline_conversation_claim_message_email"(text, text)'),
    ('public."grainline_conversation_enqueue_message_email"(text, text, text, text, text, text)'),
    ('public."grainline_message_send_custom_request"(text, text, text, text, text, text, integer, text, text)'),
    ('public."grainline_message_create_commission_interest"(text, text, text, text, text)'),
    ('public."grainline_message_send_custom_order_ready"(text, text, text)'),
    ('public."grainline_account_deletion_email_key_core"(text)'),
    ('public."grainline_account_deletion_regex_escape_core"(text)'),
    ('public."grainline_account_deletion_redact_text_core"(text, text[])'),
    ('public."grainline_message_redact_for_account_deletion"(text)'),
    ('public."grainline_seller_message_response_metrics"(text, timestamp)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM conversation_message_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH conversation_message_public_authority(function_signature) AS (
  VALUES
    ('public."grainline_conversation_staff_report_visible"(text)'),
    ('public."grainline_conversation_get"(text, text)'),
    ('public."grainline_conversation_pair"(text, text)'),
    ('public."grainline_message_list"(text, text, text, timestamp, text, integer)'),
    ('public."grainline_message_unread_count"(text)'),
    ('public."grainline_message_latest_custom_request"(text, text, text)'),
    ('public."grainline_message_report_target_valid"(text, text, text, text)'),
    ('public."grainline_message_export"(text)'),
    ('public."grainline_conversation_inbox"(text, boolean, text, timestamp, text, integer)'),
    ('public."grainline_conversation_inbox_owner"(boolean, text, timestamp, text, integer)'),
    ('public."grainline_message_unread_count_owner"()'),
    ('public."grainline_conversation_start"(text, text, text, text)'),
    ('public."grainline_message_send_ordinary"(text, text, text, text, text, text)'),
    ('public."grainline_conversation_set_archived"(text, text, boolean)'),
    ('public."grainline_message_mark_read"(text, text)'),
    ('public."grainline_conversation_claim_message_email"(text, text)'),
    ('public."grainline_conversation_enqueue_message_email"(text, text, text, text, text, text)'),
    ('public."grainline_message_send_custom_request"(text, text, text, text, text, text, integer, text, text)'),
    ('public."grainline_message_create_commission_interest"(text, text, text, text, text)'),
    ('public."grainline_message_send_custom_order_ready"(text, text, text)'),
    ('public."grainline_message_redact_for_account_deletion"(text)'),
    ('public."grainline_seller_message_response_metrics"(text, timestamp)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM conversation_message_public_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL
   AND NOT (
     function_signature IN (
       'public."grainline_message_unread_count"(text)',
       'public."grainline_conversation_inbox"(text, boolean, text, timestamp, text, integer)'
     )
     AND EXISTS (
       SELECT 1
         FROM pg_catalog.pg_class AS class
         JOIN pg_catalog.pg_namespace AS namespace
           ON namespace.oid = class.relnamespace
        WHERE namespace.nspname = 'public'
          AND class.relname = 'Block'
          AND class.relkind = 'r'
          AND class.relrowsecurity
          AND class.relforcerowsecurity
          AND NOT EXISTS (
            SELECT 1
              FROM pg_catalog.pg_policy AS policy
             WHERE policy.polrelid = class.oid
          )
     )
   );
\gexec

-- Private ordinary-message attachments are absent on historical prefixes.
-- They never acquire direct table authority; only the three bounded operations
-- are callable. Trigger/lifecycle internals stay owner-only.
SELECT format('REVOKE ALL ON TABLE public."MessageAttachment" FROM %I', :'runtime_role')
WHERE to_regclass('public."MessageAttachment"') IS NOT NULL;
\gexec
WITH private_message_authority(signature, callable) AS (
  VALUES
    ('public."grainline_message_attachment_send"(text,text,text,text,text)', true),
    ('public."grainline_message_attachment_metadata"(text,text,text[])', true),
    ('public."grainline_message_attachment_read"(text,text,text)', true),
    ('public."grainline_message_attachment_release"()', false),
    ('public."grainline_message_attachment_redact"()', false)
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC; REVOKE ALL ON FUNCTION %s FROM %I;%s',
  signature, signature, :'runtime_role',
  CASE WHEN callable THEN format(' GRANT EXECUTE ON FUNCTION %s TO %I', signature, :'runtime_role') ELSE '' END)
FROM private_message_authority WHERE to_regprocedure(signature) IS NOT NULL;
\gexec
SELECT format('GRANT EXECUTE ON FUNCTION public.grainline_direct_upload_record_private_message(text,text,text,text,integer) TO %I', :'runtime_role')
WHERE to_regclass('public."MessageAttachment"') IS NOT NULL
  AND to_regprocedure('public.grainline_message_attachment_send(text,text,text,text,text)') IS NOT NULL;
\gexec

-- Usability read projections are absent on historical prefixes. The seller
-- sales-tab helper stays owner-only; the three bounded reads are callable.
WITH usability_read_authority(signature, callable) AS (
  VALUES
    ('public."grainline_order_seller_list_group"(text)', false),
    ('public."grainline_order_seller_group_counts"(text)', true),
    ('public."grainline_order_seller_group_page"(text,text,integer,bigint,text,boolean)', true),
    ('public."grainline_notification_filtered_page"(text,text,integer,integer)', true)
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC; REVOKE ALL ON FUNCTION %s FROM %I;%s',
  signature, signature, :'runtime_role',
  CASE WHEN callable THEN format(' GRANT EXECUTE ON FUNCTION %s TO %I', signature, :'runtime_role') ELSE '' END)
FROM usability_read_authority WHERE to_regprocedure(signature) IS NOT NULL;
\gexec

-- Emergency rollback durably restores direct indexed writes. Re-grant this
-- shared helper only for the exact rollback ledger posture, after the generic
-- Conversation/Message convergence above has restored its owner-only default.
\if :grainline_email_service_predecessor_helper_required
GRANT EXECUTE ON FUNCTION
  public.grainline_account_deletion_email_key_core(text)
TO :"runtime_role";
\endif
\unset grainline_email_service_predecessor_helper_required
\unset conversation_message_rls_active

WITH saved_search_rpc(function_signature) AS (
  VALUES
    ('public."grainline_saved_search_list"(text, integer, text)'),
    ('public."grainline_saved_search_delete_one"(text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM saved_search_rpc
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH saved_search_rpc(function_signature) AS (
  VALUES
    ('public."grainline_saved_search_list"(text, integer, text)'),
    ('public."grainline_saved_search_delete_one"(text, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM saved_search_rpc
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Trigger helpers enforce OrderPaymentEvent/Order invariants and are never
-- application-callable. Keep runtime EXECUTE revoked if provisioning is rerun
-- after the compatible invariant migration lands.
WITH order_payment_event_private_invariants(function_signature) AS (
  VALUES
    ('public."grainline_order_currency_payment_immutable"()'),
    ('public."grainline_order_payment_event_immutable"()'),
    ('public."grainline_order_payment_event_validate_insert"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_payment_event_private_invariants
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Order payment eligibility projections are maintained only by triggers. The
-- application reads the Order booleans and must never invoke or forge the
-- private ledger-derived projection routines.
WITH order_payment_projection_private(function_signature) AS (
  VALUES
    ('public."grainline_order_payment_projection_state"(text)'),
    ('public."grainline_order_payment_projection_guard"()'),
    ('public."grainline_order_payment_projection_refresh"()'),
    ('public."grainline_order_payment_open_dispute_state"(text)'),
    ('public."grainline_order_payment_open_dispute_guard"()'),
    ('public."grainline_order_payment_open_dispute_refresh"()')
)
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', function_signature)
  FROM order_payment_projection_private
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_payment_projection_private(function_signature) AS (
  VALUES
    ('public."grainline_order_payment_projection_state"(text)'),
    ('public."grainline_order_payment_projection_guard"()'),
    ('public."grainline_order_payment_projection_refresh"()'),
    ('public."grainline_order_payment_open_dispute_state"(text)'),
    ('public."grainline_order_payment_open_dispute_guard"()'),
    ('public."grainline_order_payment_open_dispute_refresh"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_payment_projection_private
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Compatible Order participant-list authority. These fixed actor-bound
-- projections are additive before Order RLS activation and remain the only
-- intended runtime list/count surface after direct Order reads are retired.
WITH order_participant_list_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_count"(text)'),
    ('public."grainline_order_buyer_page"(text, integer, bigint, text)'),
    ('public."grainline_order_seller_count"(text)'),
    ('public."grainline_order_seller_page"(text, integer, bigint, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
  function_signature
)
  FROM order_participant_list_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Compatible Order participant-detail authority. The participant projections
-- derive safe refund/hold state and fixed historical item keys without
-- granting ordinary runtime access to provider identifiers or staff notes.
WITH order_participant_detail_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_detail"(text, text)'),
    ('public."grainline_order_seller_detail"(text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
  function_signature
)
  FROM order_participant_detail_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_participant_detail_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_detail"(text, text)'),
    ('public."grainline_order_seller_detail"(text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_participant_detail_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_participant_detail_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_detail"(text, text)'),
    ('public."grainline_order_seller_detail"(text, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_participant_detail_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_participant_list_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_count"(text)'),
    ('public."grainline_order_buyer_page"(text, integer, bigint, text)'),
    ('public."grainline_order_seller_count"(text)'),
    ('public."grainline_order_seller_page"(text, integer, bigint, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_participant_list_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_participant_list_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_count"(text)'),
    ('public."grainline_order_buyer_page"(text, integer, bigint, text)'),
    ('public."grainline_order_seller_count"(text)'),
    ('public."grainline_order_seller_page"(text, integer, bigint, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_participant_list_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Dormant staff Order projections must remain unavailable to the shared
-- application runtime. A separate reviewed operator will provision and grant
-- only grainline_staff_read_runtime after credential isolation is proved.
WITH order_staff_read_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_staff_page"(text, text, integer, integer)'),
    ('public."grainline_order_staff_detail"(text, text)'),
    ('public."grainline_order_staff_page_v2"(text, text, integer, integer)'),
    ('public."grainline_order_staff_detail_v2"(text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
  function_signature
)
  FROM order_staff_read_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_staff_read_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_staff_page"(text, text, integer, integer)'),
    ('public."grainline_order_staff_detail"(text, text)'),
    ('public."grainline_order_staff_page_v2"(text, text, integer, integer)'),
    ('public."grainline_order_staff_detail_v2"(text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_staff_read_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Compatible Order account-deletion operations bind both the target and all
-- durable Order-family effects to the transaction-local actor. Keep PUBLIC
-- closed and converge ordinary-runtime execution while predecessor table
-- grants remain available during the application transition.
WITH order_account_deletion_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_account_deletion_blockers"(text)'),
    ('public."grainline_order_account_deletion_scrub"(text, text[])')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
  function_signature
)
  FROM order_account_deletion_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_account_deletion_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_account_deletion_blockers"(text)'),
    ('public."grainline_order_account_deletion_scrub"(text, text[])')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM order_account_deletion_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_account_deletion_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_account_deletion_blockers"(text)'),
    ('public."grainline_order_account_deletion_scrub"(text, text[])')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_account_deletion_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Compatible participant Order exports are fixed, bounded and actor-scoped.
-- Keep their PUBLIC boundary closed and converge only ordinary-runtime
-- execution while the application transitions away from direct table reads.
WITH order_participant_export_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_export_page"(text, integer, bigint, text)'),
    ('public."grainline_order_seller_export_page"(text, integer, bigint, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
  function_signature
)
  FROM order_participant_export_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Compatible Order eligibility operations return only actor-bound booleans,
-- aggregate cents, or the one locked review source pair. Keep PUBLIC closed
-- and converge ordinary-runtime EXECUTE while predecessor table grants remain.
WITH order_eligibility_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_review_eligibility_lock"(text, text, bigint)'),
    ('public."grainline_order_report_target_access"(text, text, text)'),
    ('public."grainline_order_seller_verification_sales"(text, text)'),
    ('public."grainline_listing_order_archive_blocked"(text, text, bigint)'),
    ('public."grainline_listing_delete_reference_state"(text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
  function_signature
)
  FROM order_eligibility_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_eligibility_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_review_eligibility_lock"(text, text, bigint)'),
    ('public."grainline_order_report_target_access"(text, text, text)'),
    ('public."grainline_order_seller_verification_sales"(text, text)'),
    ('public."grainline_listing_order_archive_blocked"(text, text, bigint)'),
    ('public."grainline_listing_delete_reference_state"(text, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_eligibility_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Public Order aggregate operations return counts and timing summaries only.
-- Keep PUBLIC closed and converge runtime EXECUTE while predecessor table
-- grants remain available for the still-unconverted private/maintenance paths.
WITH order_public_aggregate_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_public_fulfilled_count"()'),
    ('public."grainline_order_public_seller_stats"(text, bigint)'),
    ('public."grainline_order_public_listing_counts"(text[])'),
    ('public."grainline_order_public_marketplace_listing_metrics"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
  function_signature
)
  FROM order_public_aggregate_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_public_aggregate_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_public_fulfilled_count"()'),
    ('public."grainline_order_public_seller_stats"(text, bigint)'),
    ('public."grainline_order_public_listing_counts"(text[])'),
    ('public."grainline_order_public_marketplace_listing_metrics"()')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_public_aggregate_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Seller-private Order analytics bind every aggregate or recent-sale
-- projection to SellerProfile.userId inside PostgreSQL. Keep PUBLIC closed and
-- converge ordinary-runtime EXECUTE while predecessor table grants remain.
-- Preserve the compatible predecessor overlap until the exact retirement is
-- durably applied. Refuse a partial or checksum-drifted ledger row before
-- changing any of these grants.
WITH order_seller_email_projection_retirement_ledger AS (
  SELECT
    pg_catalog.count(*)::integer AS row_count,
    pg_catalog.count(*) FILTER (
      WHERE checksum = '3a1f173fac0293ec05c43b44e9cd2a6895dcdd47effce55236e7e7c7a55fb799'
        AND finished_at IS NOT NULL
        AND rolled_back_at IS NULL
        AND applied_steps_count = 1
    )::integer AS exact_count
  FROM public._prisma_migrations
  WHERE migration_name =
    '20260928220000_retire_seller_buyer_email_projection_predecessors'
), failure AS (
  SELECT
    'seller email-projection retirement ledger drifted; refusing runtime-role provisioning'
      AS message
  FROM order_seller_email_projection_retirement_ledger
  WHERE row_count <> 0 AND (row_count <> 1 OR exact_count <> 1)
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((
    SELECT exact_count = 1
    FROM order_seller_email_projection_retirement_ledger
  ), false) AS grainline_seller_email_projection_retirement_applied;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_seller_email_projection_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_seller_email_projection_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

WITH order_seller_analytics_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_analytics_summary"(text, bigint, bigint, boolean)'),
    ('public."grainline_order_seller_analytics_buckets"(text, bigint, bigint, boolean, text)'),
    ('public."grainline_order_seller_analytics_top_listings"(text, bigint, bigint, boolean, boolean)'),
    ('public."grainline_order_seller_recent_sales"(text)'),
    ('public."grainline_order_seller_recent_sales_v2"(text)'),
    ('public."grainline_order_seller_completed_count"(text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM order_seller_analytics_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_seller_analytics_authority(function_signature, predecessor) AS (
  VALUES
    ('public."grainline_order_seller_analytics_summary"(text, bigint, bigint, boolean)', false),
    ('public."grainline_order_seller_analytics_buckets"(text, bigint, bigint, boolean, text)', false),
    ('public."grainline_order_seller_analytics_top_listings"(text, bigint, bigint, boolean, boolean)', false),
    ('public."grainline_order_seller_recent_sales"(text)', true),
    ('public."grainline_order_seller_recent_sales_v2"(text)', false),
    ('public."grainline_order_seller_completed_count"(text)', false)
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_seller_analytics_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL
   AND (
     NOT predecessor
     OR NOT :'grainline_seller_email_projection_retirement_applied'::boolean
   );
\gexec

-- Guild/service seller metrics expose only bounded aggregate facts. Seller
-- ownership is taken from durable Order and OrderItem keys, not mutable Listing
-- ownership. Keep PUBLIC closed and converge ordinary-runtime EXECUTE while
-- predecessor Order table grants remain compatible.
WITH order_seller_metrics_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_metrics_facts"(text, bigint)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC',
  function_signature
)
  FROM order_seller_metrics_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_seller_metrics_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_metrics_facts"(text, bigint)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_seller_metrics_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Participant list summaries preserve bounded historical item context without
-- per-Order detail reads. The shared item helper stays owner-private; only the
-- actor-bound buyer/seller summary pages are executable by ordinary runtime.
WITH order_participant_summary_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_summary_items"(text)'),
    ('public."grainline_order_buyer_summary_page"(text, integer, bigint, text)'),
    ('public."grainline_order_seller_summary_page"(text, integer, bigint, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM order_participant_summary_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_participant_summary_runtime(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_summary_page"(text, integer, bigint, text)'),
    ('public."grainline_order_seller_summary_page"(text, integer, bigint, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_participant_summary_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Bidirectional participant history adds only the newer-page half of the
-- reviewed keyset contract. Both functions remain actor-bound and bounded.
WITH order_participant_cursor_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_summary_after_page"(text, integer, bigint, text)'),
    ('public."grainline_order_seller_summary_after_page"(text, integer, bigint, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM order_participant_cursor_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_participant_cursor_runtime(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_summary_after_page"(text, integer, bigint, text)'),
    ('public."grainline_order_seller_summary_after_page"(text, integer, bigint, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
 FROM order_participant_cursor_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Participant detail v3 preserves v2 actor/contact/link decisions while
-- restoring the complete allowlisted historical snapshot. Checkout success
-- uses one bounded paid-receipt projection. Seller v4 removes the raw signed
-- label URL and seller v5 removes buyer email. Seller detail v2-v4 remain
-- owner-private implementation/rollback functions after the v5 deployment;
-- v1 remains runtime-private.
WITH order_participant_detail_projection_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_detail"(text, text)'),
    ('public."grainline_order_seller_detail"(text, text)'),
    ('public."grainline_order_buyer_detail_v2"(text, text)'),
    ('public."grainline_order_seller_detail_v2"(text, text)'),
    ('public."grainline_order_buyer_detail_v3"(text, text)'),
    ('public."grainline_order_buyer_detail_v4"(text, text)'),
    ('public."grainline_order_seller_detail_v3"(text, text)'),
    ('public."grainline_order_seller_detail_v4"(text, text)'),
    ('public."grainline_order_seller_detail_v5"(text, text)'),
    ('public."grainline_order_buyer_receipts_by_sessions"(text, text[])')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM order_participant_detail_projection_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_participant_detail_projection_runtime(function_signature, predecessor) AS (
  VALUES
    ('public."grainline_order_buyer_detail_v2"(text, text)', false),
    ('public."grainline_order_seller_detail_v2"(text, text)', true),
    ('public."grainline_order_buyer_detail_v3"(text, text)', false),
    ('public."grainline_order_buyer_detail_v4"(text, text)', false),
    ('public."grainline_order_seller_detail_v3"(text, text)', true),
    ('public."grainline_order_seller_detail_v4"(text, text)', true),
    ('public."grainline_order_seller_detail_v5"(text, text)', false),
    ('public."grainline_order_buyer_receipts_by_sessions"(text, text[])', false)
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_participant_detail_projection_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL
   AND (
     NOT predecessor
     OR NOT :'grainline_seller_email_projection_retirement_applied'::boolean
   );
\gexec
\unset grainline_seller_email_projection_retirement_applied

-- Seller fulfillment, buyer receipt and seller-private notes are compatible
-- fixed Order operations. They derive participant authority and state inside
-- PostgreSQL; the ordinary runtime receives exact EXECUTE only.
WITH order_fulfillment_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_fulfillment_transition"(text, text, text, text, text)'),
    ('public."grainline_order_buyer_receipt_confirm"(text, text)'),
    ('public."grainline_order_seller_notes_update"(text, text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM order_fulfillment_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_fulfillment_runtime(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_fulfillment_transition"(text, text, text, text, text)'),
    ('public."grainline_order_buyer_receipt_confirm"(text, text)'),
    ('public."grainline_order_seller_notes_update"(text, text, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_fulfillment_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Shippo label quote/purchase/download and Stripe label-cost reconciliation
-- use fixed, source-bound Order operations. The provider result and retry
-- generation are database-derived; ordinary runtime receives EXECUTE only.
WITH order_label_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_label_preflight"(text, text)'),
    ('public."grainline_order_seller_label_quote_replace"(text, text, text, jsonb)'),
    ('public."grainline_order_seller_label_claim"(text, text, text)'),
    ('public."grainline_order_seller_label_provider_record"(text, text, text, bigint, text, text, text, text, integer, text, text, text, text)'),
    ('public."grainline_order_label_clawback_finalize"(text, text, bigint, bigint, text, text, text)'),
    ('public."grainline_order_label_clawback_claim_batch"(integer)'),
    ('public."grainline_order_seller_label_download"(text, text)'),
    ('public."grainline_order_label_ambiguous_claim_read"(text, text, text, bigint)'),
    ('public."grainline_order_label_ambiguous_release"(text, text, text, bigint, text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM order_label_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_label_runtime(function_signature) AS (
  VALUES
    ('public."grainline_order_seller_label_preflight"(text, text)'),
    ('public."grainline_order_seller_label_quote_replace"(text, text, text, jsonb)'),
    ('public."grainline_order_seller_label_claim"(text, text, text)'),
    ('public."grainline_order_seller_label_provider_record"(text, text, text, bigint, text, text, text, text, integer, text, text, text, text)'),
    ('public."grainline_order_label_clawback_finalize"(text, text, bigint, bigint, text, text, text)'),
    ('public."grainline_order_label_clawback_claim_batch"(integer)'),
    ('public."grainline_order_seller_label_download"(text, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_label_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_participant_export_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_buyer_export_page"(text, integer, bigint, text)'),
    ('public."grainline_order_seller_export_page"(text, integer, bigint, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_participant_export_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- The Order zero-direct compatible prefix replaces the remaining application
-- table calls with fixed operations. Keep helper/trigger functions private and
-- converge only the reviewed runtime entry points when they exist.
WITH order_zero_direct_authority(function_signature) AS (
  VALUES
    ('public."grainline_order_refund_claim_provider_clock"(text, bigint, text, text, bigint, text)'),
    ('public."grainline_seller_refund_preflight"(text, text)'),
    ('public."grainline_blocked_checkout_legacy_refund_lock_release"(text, bigint, text, text)'),
    ('public."grainline_case_legacy_refund_lock_release"(text, text)'),
    ('public."grainline_order_legacy_refund_lock_prune"(integer)'),
    ('public."grainline_legacy_stock_restore_claim"(text)'),
    ('public."grainline_order_refund_reconciliation_committed"(text, text, bigint)'),
    ('public."grainline_order_staff_mark_reviewed"(text, text)'),
    ('public."grainline_order_staff_record_label_voided"(text, text)'),
    ('public."grainline_order_staff_append_note"(text, text, text)'),
    ('public."grainline_order_staff_capability_mint"(text, text, text, jsonb)'),
    ('public."grainline_order_flag_banned_seller_open_orders"(text, text)'),
    ('public."grainline_order_restore_banned_seller_reviews"(text, text, jsonb)'),
    ('public."grainline_checkout_reservation_create_cart_snapshot"(text, text, text, text, text, jsonb)'),
    ('public."grainline_checkout_reservation_listing_snapshot_witness"(text)'),
    ('public."grainline_checkout_reservation_create_single_snapshot"(text, text, integer, text[], text, jsonb)'),
    ('public."grainline_seller_deauthorization_application_immutable"()'),
    ('public."grainline_stripe_seller_deauthorization_apply"(text, bigint, text, timestamp without time zone)'),
    ('public."grainline_stripe_checkout_order_create"(text, bigint, text, text, timestamp without time zone, jsonb)'),
    ('public."grainline_stripe_checkout_order_existing"(text, bigint, text)'),
    ('public."grainline_stripe_checkout_postpayment"(text, bigint, text)'),
    ('public."grainline_stripe_checkout_refund_review"(text, bigint, text, text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM order_zero_direct_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH order_zero_direct_runtime(function_signature) AS (
  VALUES
    ('public."grainline_order_refund_claim_provider_clock"(text, bigint, text, text, bigint, text)'),
    ('public."grainline_seller_refund_preflight"(text, text)'),
    ('public."grainline_blocked_checkout_legacy_refund_lock_release"(text, bigint, text, text)'),
    ('public."grainline_case_legacy_refund_lock_release"(text, text)'),
    ('public."grainline_order_legacy_refund_lock_prune"(integer)'),
    ('public."grainline_legacy_stock_restore_claim"(text)'),
    ('public."grainline_order_refund_reconciliation_committed"(text, text, bigint)'),
    ('public."grainline_order_flag_banned_seller_open_orders"(text, text)'),
    ('public."grainline_order_restore_banned_seller_reviews"(text, text, jsonb)'),
    ('public."grainline_checkout_reservation_create_cart_snapshot"(text, text, text, text, text, jsonb)'),
    ('public."grainline_checkout_reservation_create_single_snapshot"(text, text, integer, text[], text, jsonb)'),
    ('public."grainline_stripe_seller_deauthorization_apply"(text, bigint, text, timestamp without time zone)'),
    ('public."grainline_stripe_checkout_order_create"(text, bigint, text, text, timestamp without time zone, jsonb)'),
    ('public."grainline_stripe_checkout_order_existing"(text, bigint, text)'),
    ('public."grainline_stripe_checkout_postpayment"(text, bigint, text)'),
    ('public."grainline_stripe_checkout_refund_review"(text, bigint, text, text, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM order_zero_direct_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- User ban consumers accept only short-lived capabilities minted through the
-- separately authenticated staff role. The shared runtime receives neither
-- staff reads nor capability minting authority.
WITH user_isolated_staff_private(function_signature) AS (
  VALUES
    ('public."grainline_user_staff_directory_count"(text, text)'),
    ('public."grainline_user_staff_directory_page"(text, text, integer)'),
    ('public."grainline_user_staff_seller_timeline"(text, text)'),
    ('public."grainline_staff_marketplace_activity"(text)'),
    ('public."grainline_user_staff_exact_email_target"(text, text)'),
    ('public."grainline_user_staff_report_labels"(text, text[])'),
    ('public."grainline_user_staff_admin_labels"(text, text[])'),
    ('public."grainline_user_staff_email_recipient"(text, text, text)'),
    ('public."grainline_user_staff_ban_target"(text, text)'),
    ('public."grainline_user_staff_capability_mint"(text, text, text, timestamp without time zone)'),
    ('public."grainline_user_ban_repair_target"(text, text)'),
    ('public."grainline_user_clerk_lifecycle_repair_enqueue"(text, text)'),
    ('public."grainline_user_clerk_lifecycle_claim"(text)'),
    ('public."grainline_user_clerk_lifecycle_complete"(text, bigint, uuid)'),
    ('public."grainline_user_clerk_lifecycle_fail"(text, bigint, uuid, text)'),
    ('public."grainline_user_clerk_lifecycle_health"(timestamp without time zone)'),
    ('public."grainline_seller_guild_staff_roster"(text, text)'),
    ('public."grainline_seller_guild_staff_master_pending"(text)'),
    ('public."grainline_seller_guild_staff_transition"(text, text, text, text, text, boolean)'),
    ('public."grainline_seller_staff_feature_transition"(text, text, text)'),
    ('public."grainline_seller_staff_listing_review_transition"(text, text, text, text)'),
    ('public."grainline_seller_staff_listing_detail_profile"(text, text)'),
    ('public."grainline_seller_staff_broadcast_targets"(text, text[])'),
    ('public."grainline_seller_staff_report_targets"(text, text[])'),
    ('public."grainline_seller_staff_verification_target"(text, text)'),
    ('public."grainline_seller_staff_orderability_state"(text, text)'),
    ('public."grainline_user_report_staff_open_count"(text)'),
    ('public."grainline_user_report_staff_open_page"(text, timestamp without time zone, text, integer)'),
    ('public."grainline_user_report_staff_top_reporters"(text, timestamp without time zone, integer)'),
    ('public."grainline_user_report_staff_resolve"(text, text, text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM user_isolated_staff_private
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH user_clerk_lifecycle_staff(function_signature) AS (
  VALUES
    ('public."grainline_user_clerk_lifecycle_repair_enqueue"(text, text)'),
    ('public."grainline_user_clerk_lifecycle_claim"(text)'),
    ('public."grainline_user_clerk_lifecycle_complete"(text, bigint, uuid)'),
    ('public."grainline_user_clerk_lifecycle_fail"(text, bigint, uuid, text)'),
    ('public."grainline_user_clerk_lifecycle_health"(timestamp without time zone)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  'grainline_staff_read_runtime'
)
  FROM user_clerk_lifecycle_staff
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH user_staff_ban_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_staff_ban_apply"(text, text, timestamp without time zone, text)'),
    ('public."grainline_user_staff_unban_apply"(text, text, timestamp without time zone)'),
    ('public."grainline_user_clerk_lifecycle_enqueue"(text, text, text, boolean)'),
    ('public."grainline_user_clerk_lifecycle_unban_convergence_enqueue"(text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM user_staff_ban_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH user_staff_ban_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_staff_ban_apply"(text, text, timestamp without time zone, text)'),
    ('public."grainline_user_staff_unban_apply"(text, text, timestamp without time zone)'),
    ('public."grainline_user_clerk_lifecycle_enqueue"(text, text, text, boolean)'),
    ('public."grainline_user_clerk_lifecycle_unban_convergence_enqueue"(text, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM user_staff_ban_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Previously accepted Clerk, owner, delivery and public User operations must
-- converge too. These explicit signatures grant no User table visibility.
WITH user_identity_owner_delivery_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_clerk_account"(text)'),
    ('public."grainline_user_clerk_gate"(text)'),
    ('public."grainline_user_clerk_identity_ensure"(text, text, text, boolean, text, boolean, text, boolean)'),
    ('public."grainline_user_clerk_actor"(text)'),
    ('public."grainline_user_clerk_commission_context"(text)'),
    ('public."grainline_user_clerk_lifecycle_state"(text)'),
    ('public."grainline_user_clerk_welcome_reserve"(text, text)'),
    ('public."grainline_user_owner_shipping_address_update"(text, text, text, text, text, text, text, text)'),
    ('public."grainline_user_owner_legal_acceptance"(text, text)'),
    ('public."grainline_user_owner_notification_preference_update"(text, text, boolean)'),
    ('public."grainline_user_unsubscribe_token_superseded"(text[], timestamp without time zone)'),
    ('public."grainline_user_unsubscribe_preferences_disable"(text[])'),
    ('public."grainline_user_email_recipient"(text, text)'),
    ('public."grainline_user_email_recipient_batch"(text[], text)'),
    ('public."grainline_user_email_account_state_by_id"(text, text)'),
    ('public."grainline_user_email_account_state_by_email"(text)'),
    ('public."grainline_user_public_active_member_count"()')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM user_identity_owner_delivery_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH user_identity_owner_delivery_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_clerk_account"(text)'),
    ('public."grainline_user_clerk_gate"(text)'),
    ('public."grainline_user_clerk_identity_ensure"(text, text, text, boolean, text, boolean, text, boolean)'),
    ('public."grainline_user_clerk_actor"(text)'),
    ('public."grainline_user_clerk_commission_context"(text)'),
    ('public."grainline_user_clerk_lifecycle_state"(text)'),
    ('public."grainline_user_clerk_welcome_reserve"(text, text)'),
    ('public."grainline_user_owner_shipping_address_update"(text, text, text, text, text, text, text, text)'),
    ('public."grainline_user_owner_legal_acceptance"(text, text)'),
    ('public."grainline_user_owner_notification_preference_update"(text, text, boolean)'),
    ('public."grainline_user_unsubscribe_token_superseded"(text[], timestamp without time zone)'),
    ('public."grainline_user_unsubscribe_preferences_disable"(text[])'),
    ('public."grainline_user_email_recipient"(text, text)'),
    ('public."grainline_user_email_recipient_batch"(text[], text)'),
    ('public."grainline_user_email_account_state_by_id"(text, text)'),
    ('public."grainline_user_email_account_state_by_email"(text)'),
    ('public."grainline_user_public_active_member_count"()')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM user_identity_owner_delivery_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Account deletion must keep its source-bound User authorities executable after
-- role convergence. These functions derive the affected User from either the
-- signed-provider Clerk identity or the exact durable LOCAL_ANONYMIZE effect;
-- ordinary runtime receives EXECUTE only.
WITH user_account_deletion_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_provider_deleted_defer"(text)'),
    ('public."grainline_user_account_deletion_preflight"(text)'),
    ('public."grainline_user_account_deletion_snapshot"(text)'),
    ('public."grainline_user_account_deletion_finalize"(text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM user_account_deletion_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL
   AND (
     function_signature =
       'public."grainline_user_provider_deleted_defer"(text)'
     OR pg_catalog.to_regprocedure(
       'public."grainline_account_deletion_claim_user"(text,bigint,uuid)'
     ) IS NULL
   );
\gexec

-- During the prepared mixed-version window, old instances retain the legacy
-- helpers and new instances use the dedicated worker. Activation retires the
-- old helpers together with ordinary table and claim-lifecycle authority.
WITH account_deletion_retired_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_account_deletion_preflight"(text)'),
    ('public."grainline_user_account_deletion_snapshot"(text)'),
    ('public."grainline_user_account_deletion_finalize"(text)'),
    ('public."grainline_case_account_deletion_redact"(text)'),
    ('public."grainline_message_redact_for_account_deletion"(text)'),
    ('public."grainline_order_account_deletion_scrub"(text, text[])'),
    ('public."grainline_account_deletion_media_enqueue_claimed"(text, bigint, uuid, text[])')
)
SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  'grainline_account_deletion_runtime'
)
  FROM account_deletion_retired_runtime
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL
   AND pg_catalog.to_regprocedure(
     'public."grainline_account_deletion_claim_user"(text,bigint,uuid)'
   ) IS NOT NULL;
\gexec

\if :account_deletion_side_effect_rls_active
WITH account_deletion_retired_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_account_deletion_preflight"(text)'),
    ('public."grainline_user_account_deletion_snapshot"(text)'),
    ('public."grainline_user_account_deletion_finalize"(text)'),
    ('public."grainline_case_account_deletion_redact"(text)'),
    ('public."grainline_message_redact_for_account_deletion"(text)'),
    ('public."grainline_order_account_deletion_scrub"(text, text[])'),
    ('public."grainline_account_deletion_media_enqueue_claimed"(text, bigint, uuid, text[])')
)
SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM account_deletion_retired_runtime
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec
\else
WITH account_deletion_retired_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_account_deletion_preflight"(text)'),
    ('public."grainline_user_account_deletion_snapshot"(text)'),
    ('public."grainline_user_account_deletion_finalize"(text)'),
    ('public."grainline_case_account_deletion_redact"(text)'),
    ('public."grainline_message_redact_for_account_deletion"(text)'),
    ('public."grainline_order_account_deletion_scrub"(text, text[])'),
    ('public."grainline_account_deletion_media_enqueue_claimed"(text, bigint, uuid, text[])')
)
SELECT pg_catalog.format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM account_deletion_retired_runtime
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec
\endif

WITH account_deletion_claimed_runtime(function_signature) AS (
  VALUES
    ('public."grainline_account_deletion_media_key_enqueue_claimed"(text, bigint, uuid, text[])'),
    ('public."grainline_seller_account_deletion_public_media_urls"(text, bigint, uuid)'),
    ('public."grainline_user_account_deletion_preflight"(text, bigint, uuid)'),
    ('public."grainline_user_account_deletion_snapshot"(text, bigint, uuid)'),
    ('public."grainline_user_account_deletion_finalize"(text, bigint, uuid)'),
    ('public."grainline_case_account_deletion_redact"(text, bigint, uuid)'),
    ('public."grainline_message_redact_for_account_deletion"(text, text, bigint, uuid)'),
    ('public."grainline_order_account_deletion_scrub"(text, text, bigint, uuid, text[])')
)
SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I, %I',
  function_signature,
  :'runtime_role',
  'grainline_account_deletion_runtime'
)
  FROM account_deletion_claimed_runtime
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH account_deletion_claimed_runtime(function_signature) AS (
  VALUES
    ('public."grainline_account_deletion_media_key_enqueue_claimed"(text, bigint, uuid, text[])'),
    ('public."grainline_seller_account_deletion_public_media_urls"(text, bigint, uuid)'),
    ('public."grainline_user_account_deletion_preflight"(text, bigint, uuid)'),
    ('public."grainline_user_account_deletion_snapshot"(text, bigint, uuid)'),
    ('public."grainline_user_account_deletion_finalize"(text, bigint, uuid)'),
    ('public."grainline_case_account_deletion_redact"(text, bigint, uuid)'),
    ('public."grainline_message_redact_for_account_deletion"(text, text, bigint, uuid)'),
    ('public."grainline_order_account_deletion_scrub"(text, text, bigint, uuid, text[])')
)
SELECT pg_catalog.format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM account_deletion_claimed_runtime
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH account_deletion_claim_lifecycle(function_signature) AS (
  VALUES
    ('public."grainline_account_deletion_side_effect_claim"(text)'),
    ('public."grainline_account_deletion_side_effect_complete"(text, bigint, uuid)'),
    ('public."grainline_account_deletion_side_effect_fail"(text, bigint, uuid, text)')
)
SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I, %I',
  function_signature,
  :'runtime_role',
  'grainline_account_deletion_runtime'
)
  FROM account_deletion_claim_lifecycle
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- AdminAuditLog preparation extends runtime, staff, and the dedicated deletion
-- worker with fixed authorities. Converge every prepared function whenever the
-- preparation exists, without requiring historical schemas to define it.
WITH admin_audit_prepared(function_signature) AS (
  VALUES
    ('public."grainline_admin_audit_redact_deleted_references"(jsonb)'),
    ('public."grainline_admin_audit_redaction_json_transition_safe"(jsonb, jsonb)'),
    ('public."grainline_admin_audit_insert_write_fence"()'),
    ('public."grainline_admin_audit_append"(text, text, text, text, text, jsonb)'),
    ('public."grainline_admin_audit_staff_count"(text, text)'),
    ('public."grainline_admin_audit_staff_page"(text, text, integer, integer)'),
    ('public."grainline_admin_audit_staff_undo_source"(text, text)'),
    ('public."grainline_admin_audit_undo_claim"(text, text, text, text, text, text, text, jsonb)'),
    ('public."grainline_admin_audit_account_deletion_write_fence"(text, bigint, uuid)'),
    ('public."grainline_admin_audit_account_deletion_candidates"(text, bigint, uuid, text[], text[], text, integer)'),
    ('public."grainline_admin_audit_account_deletion_redaction_plans_enqueue"(text, bigint, uuid, text[], text[], jsonb)'),
    ('public."grainline_admin_audit_account_deletion_redaction_apply"(text, bigint, uuid, text)'),
    ('public."grainline_admin_audit_account_deletion_legacy_redaction_apply"(text, bigint, uuid, text)'),
    ('public."grainline_admin_audit_staff_ban_rows"(text, text, boolean, integer)'),
    ('public."grainline_admin_audit_ban_repair_candidates"(integer)'),
    ('public."grainline_admin_audit_ban_repair_state"(text, text)'),
    ('public."grainline_admin_audit_ban_repair_append"(text, text, text, jsonb)')
)
SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I, %I, %I',
  function_signature,
  :'runtime_role',
  'grainline_staff_read_runtime',
  'grainline_account_deletion_runtime'
)
  FROM admin_audit_prepared
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH admin_audit_runtime(function_signature) AS (
  VALUES
    ('public."grainline_admin_audit_append"(text, text, text, text, text, jsonb)'),
    ('public."grainline_admin_audit_undo_claim"(text, text, text, text, text, text, text, jsonb)'),
    ('public."grainline_admin_audit_account_deletion_write_fence"(text, bigint, uuid)'),
    ('public."grainline_admin_audit_account_deletion_candidates"(text, bigint, uuid, text[], text[], text, integer)'),
    ('public."grainline_admin_audit_account_deletion_redaction_plans_enqueue"(text, bigint, uuid, text[], text[], jsonb)')
)
SELECT pg_catalog.format(
  'GRANT EXECUTE ON FUNCTION %s TO %I', function_signature, :'runtime_role'
)
  FROM admin_audit_runtime
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH admin_audit_staff(function_signature) AS (
  VALUES
    ('public."grainline_admin_audit_staff_count"(text, text)'),
    ('public."grainline_admin_audit_staff_page"(text, text, integer, integer)'),
    ('public."grainline_admin_audit_staff_undo_source"(text, text)'),
    ('public."grainline_admin_audit_staff_ban_rows"(text, text, boolean, integer)'),
    ('public."grainline_admin_audit_ban_repair_candidates"(integer)'),
    ('public."grainline_admin_audit_ban_repair_state"(text, text)'),
    ('public."grainline_admin_audit_ban_repair_append"(text, text, text, jsonb)')
)
SELECT pg_catalog.format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  'grainline_staff_read_runtime'
)
  FROM admin_audit_staff
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH admin_audit_account_deletion(function_signature) AS (
  VALUES
    ('public."grainline_admin_audit_account_deletion_redaction_apply"(text, bigint, uuid, text)'),
    ('public."grainline_admin_audit_account_deletion_legacy_redaction_apply"(text, bigint, uuid, text)')
)
SELECT pg_catalog.format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  'grainline_account_deletion_runtime'
)
  FROM admin_audit_account_deletion
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH account_deletion_claim_lifecycle(function_signature) AS (
  VALUES
    ('public."grainline_account_deletion_side_effect_claim"(text)'),
    ('public."grainline_account_deletion_side_effect_complete"(text, bigint, uuid)'),
    ('public."grainline_account_deletion_side_effect_fail"(text, bigint, uuid, text)')
)
SELECT pg_catalog.format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  'grainline_account_deletion_runtime'
)
  FROM account_deletion_claim_lifecycle
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I, %I',
  'public."grainline_account_deletion_claim_user"(text,bigint,uuid)',
  :'runtime_role',
  'grainline_account_deletion_runtime'
)
WHERE pg_catalog.to_regprocedure(
  'public."grainline_account_deletion_claim_user"(text,bigint,uuid)'
) IS NOT NULL;
\gexec

\if :account_deletion_side_effect_rls_active
-- Dedicated-role activation owns claim lifecycle execution.
\else
WITH account_deletion_claim_lifecycle(function_signature) AS (
  VALUES
    ('public."grainline_account_deletion_side_effect_claim"(text)'),
    ('public."grainline_account_deletion_side_effect_complete"(text, bigint, uuid)'),
    ('public."grainline_account_deletion_side_effect_fail"(text, bigint, uuid, text)')
)
SELECT pg_catalog.format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM account_deletion_claim_lifecycle
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec
\endif
\if :account_deletion_claim_fence_prepared
DO $grainline_account_deletion_worker_postflight$
DECLARE
  worker_oid oid := (
    SELECT role.oid
      FROM pg_catalog.pg_roles AS role
     WHERE role.rolname = 'grainline_account_deletion_runtime'
  );
  worker_table_privileges text[];
  expected_worker_table_privileges text[];
  worker_function_identities text[];
  expected_worker_function_identities text[] := ARRAY[
    'grainline_account_deletion_side_effect_claim(text)',
    'grainline_account_deletion_side_effect_complete(text,bigint,uuid)',
    'grainline_account_deletion_side_effect_fail(text,bigint,uuid,text)'
  ]::text[];
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_policy AS policy
     WHERE policy.polrelid =
           'public."AccountDeletionSideEffect"'::pg_catalog.regclass
       AND policy.polname =
           'AccountDeletionSideEffect_account_deletion_runtime_insert'
  ) THEN
    expected_worker_table_privileges :=
      ARRAY['DELETE', 'INSERT', 'SELECT']::text[];
  ELSE
    expected_worker_table_privileges :=
      ARRAY['DELETE', 'INSERT', 'SELECT', 'UPDATE']::text[];
  END IF;

  IF pg_catalog.has_database_privilege(
       worker_oid, pg_catalog.current_database(), 'CREATE'
     )
     OR NOT pg_catalog.has_schema_privilege(worker_oid, 'public', 'USAGE')
     OR pg_catalog.has_schema_privilege(worker_oid, 'public', 'CREATE') THEN
    RAISE EXCEPTION
      'grainline_account_deletion_runtime database/schema posture drifted';
  END IF;

  SELECT pg_catalog.array_agg(privilege ORDER BY privilege)
    INTO worker_table_privileges
    FROM (
      SELECT DISTINCT pg_catalog.upper(acl.privilege_type) AS privilege
        FROM pg_catalog.pg_class AS class
        CROSS JOIN LATERAL pg_catalog.aclexplode(
          COALESCE(class.relacl, pg_catalog.acldefault('r', class.relowner))
        ) AS acl
       WHERE class.oid =
             'public."AccountDeletionSideEffect"'::pg_catalog.regclass
         AND acl.grantee = worker_oid
    ) AS privileges;
  IF worker_table_privileges IS DISTINCT FROM
       expected_worker_table_privileges OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_class AS class
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(class.relacl, pg_catalog.acldefault('r', class.relowner))
      ) AS acl
     WHERE class.oid =
           'public."AccountDeletionSideEffect"'::pg_catalog.regclass
       AND acl.grantee = worker_oid
       AND acl.is_grantable
  ) THEN
    RAISE EXCEPTION
      'grainline_account_deletion_runtime table authority drifted';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute AS attribute
      CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS acl
     WHERE attribute.attrelid =
           'public."AccountDeletionSideEffect"'::pg_catalog.regclass
       AND attribute.attnum > 0
       AND NOT attribute.attisdropped
       AND acl.grantee = worker_oid
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_class AS class
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = class.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(class.relacl, pg_catalog.acldefault('r', class.relowner))
      ) AS acl
     WHERE namespace.nspname = 'public'
       AND class.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND class.relname <> 'AccountDeletionSideEffect'
       AND acl.grantee = worker_oid
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_type AS type
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = type.typnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(type.typacl) AS acl
     WHERE namespace.nspname = 'public'
       AND acl.grantee = worker_oid
  ) THEN
    RAISE EXCEPTION
      'grainline_account_deletion_runtime has unrelated object authority';
  END IF;

  SELECT pg_catalog.array_agg(identity ORDER BY identity)
    INTO worker_function_identities
    FROM (
      SELECT DISTINCT pg_catalog.format(
        '%s(%s)',
        procedure.proname,
        pg_catalog.replace(
          pg_catalog.oidvectortypes(procedure.proargtypes),
          ', ',
          ','
        )
      ) AS identity
        FROM pg_catalog.pg_proc AS procedure
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid = procedure.pronamespace
        CROSS JOIN LATERAL pg_catalog.aclexplode(
          COALESCE(
            procedure.proacl,
            pg_catalog.acldefault('f', procedure.proowner)
          )
        ) AS acl
       WHERE namespace.nspname = 'public'
         AND acl.grantee = worker_oid
         AND acl.privilege_type = 'EXECUTE'
         AND NOT acl.is_grantable
    ) AS identities;
  IF pg_catalog.to_regprocedure(
       'public.grainline_admin_audit_account_deletion_redaction_apply(text,bigint,uuid,text)'
     ) IS NOT NULL THEN
    expected_worker_function_identities := expected_worker_function_identities || ARRAY[
      'grainline_admin_audit_account_deletion_legacy_redaction_apply(text,bigint,uuid,text)',
      'grainline_admin_audit_account_deletion_redaction_apply(text,bigint,uuid,text)'
    ]::text[];
  END IF;
  IF worker_function_identities IS DISTINCT FROM expected_worker_function_identities OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS procedure
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = procedure.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(
          procedure.proacl,
          pg_catalog.acldefault('f', procedure.proowner)
        )
      ) AS acl
     WHERE namespace.nspname = 'public'
       AND acl.grantee = worker_oid
       AND acl.privilege_type = 'EXECUTE'
       AND acl.is_grantable
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS procedure
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = procedure.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(
          procedure.proacl,
          pg_catalog.acldefault('f', procedure.proowner)
        )
      ) AS acl
     WHERE namespace.nspname = 'public'
       AND procedure.proname IN (
         'grainline_account_deletion_side_effect_claim',
         'grainline_account_deletion_side_effect_complete',
         'grainline_account_deletion_side_effect_fail',
         'grainline_account_deletion_media_enqueue_claimed',
         'grainline_account_deletion_media_key_enqueue_claimed',
         'grainline_account_deletion_claim_user',
         'grainline_user_account_deletion_preflight',
         'grainline_user_account_deletion_snapshot',
         'grainline_user_account_deletion_finalize',
         'grainline_case_account_deletion_redact',
         'grainline_message_redact_for_account_deletion',
         'grainline_order_account_deletion_scrub'
       )
       AND acl.grantee = 0
       AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION
      'grainline_account_deletion_runtime function authority drifted';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_class AS class
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = class.relnamespace
     WHERE namespace.nspname = 'public'
       AND class.relowner = worker_oid
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS procedure
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = procedure.pronamespace
     WHERE namespace.nspname = 'public'
       AND procedure.proowner = worker_oid
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_type AS type
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = type.typnamespace
     WHERE namespace.nspname = 'public'
       AND type.typowner = worker_oid
  ) THEN
    RAISE EXCEPTION
      'grainline_account_deletion_runtime owns public objects';
  END IF;
END
$grainline_account_deletion_worker_postflight$;
\endif
\unset account_deletion_side_effect_rls_active
\unset account_deletion_side_effect_authority_hardened
\unset account_deletion_claim_fence_prepared

WITH user_account_deletion_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_provider_deleted_defer"(text)'),
    ('public."grainline_user_account_deletion_preflight"(text)'),
    ('public."grainline_user_account_deletion_snapshot"(text)'),
    ('public."grainline_user_account_deletion_finalize"(text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM user_account_deletion_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL
   AND (
     function_signature =
       'public."grainline_user_provider_deleted_defer"(text)'
     OR pg_catalog.to_regprocedure(
       'public."grainline_account_deletion_claim_user"(text,bigint,uuid)'
     ) IS NULL
   );
\gexec

-- Remaining relationship-facing User reads use purpose-bound projections.
-- Preserve those exact operations across role convergence without restoring
-- direct User table access.
WITH user_relationship_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_relationship_target_state"(text, text)'),
    ('public."grainline_user_conversation_participants"(text, text)'),
    ('public."grainline_user_custom_order_seller_state"(text, text)'),
    ('public."grainline_user_owner_notification_preferences"(text)'),
    ('public."grainline_user_block_targets"()'),
    ('public."grainline_user_blocked_account_page"()'),
    ('public."grainline_user_block_pair_lock"(text)'),
    ('public."grainline_user_block_pair_is_blocked"(text)'),
    ('public."grainline_user_block_create"(text)'),
    ('public."grainline_user_block_remove"(text)'),
    ('public."grainline_user_block_export"()'),
    ('public."grainline_user_block_delete_owned"()'),
    ('public."grainline_user_email_fallback_addresses"()'),
    ('public."grainline_user_follower_notification_page"(text, text, integer)'),
    ('public."grainline_user_owner_broadcast_follower_page"(text, text, integer, boolean)'),
    ('public."grainline_user_public_listing_favorite_counts"(text[])')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM user_relationship_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH user_relationship_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_relationship_target_state"(text, text)'),
    ('public."grainline_user_conversation_participants"(text, text)'),
    ('public."grainline_user_custom_order_seller_state"(text, text)'),
    ('public."grainline_user_owner_notification_preferences"(text)'),
    ('public."grainline_user_block_targets"()'),
    ('public."grainline_user_blocked_account_page"()'),
    ('public."grainline_user_block_pair_lock"(text)'),
    ('public."grainline_user_block_pair_is_blocked"(text)'),
    ('public."grainline_user_block_create"(text)'),
    ('public."grainline_user_block_remove"(text)'),
    ('public."grainline_user_block_export"()'),
    ('public."grainline_user_block_delete_owned"()'),
    ('public."grainline_user_email_fallback_addresses"()'),
    ('public."grainline_user_follower_notification_page"(text, text, integer)'),
    ('public."grainline_user_owner_broadcast_follower_page"(text, text, integer, boolean)'),
    ('public."grainline_user_public_listing_favorite_counts"(text[])')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM user_relationship_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- Once Follow is activated, the source-bound preparation function supersedes
-- the broader seller-id-only predecessor. Revoke it after the generic User
-- relationship convergence above so a provisioning replay cannot reopen it.
\if :grainline_follow_rls_active
REVOKE ALL ON FUNCTION public.grainline_user_follower_notification_page(text,text,integer)
  FROM PUBLIC, :"runtime_role";
\endif
\unset grainline_follow_rls_active

-- UserEmailAddress authority is prepared before its policyless RLS activation.
-- Converge the exact source-bound runtime operations whenever that preparation
-- exists; helpers used only by account-deletion flows remain governed by their
-- own reviewed grants.
WITH user_email_address_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_email_address_delete_for_current_user"()'),
    ('public."grainline_user_email_address_newer_current_claim"(text[], timestamp without time zone)'),
    ('public."grainline_user_email_address_owner_rows"()'),
    ('public."grainline_user_email_address_sync"(text, text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM user_email_address_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH user_email_address_runtime(function_signature) AS (
  VALUES
    ('public."grainline_user_email_address_delete_for_current_user"()'),
    ('public."grainline_user_email_address_newer_current_claim"(text[], timestamp without time zone)'),
    ('public."grainline_user_email_address_owner_rows"()'),
    ('public."grainline_user_email_address_sync"(text, text, text)')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM user_email_address_runtime
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- UserEmailAddress keeps predecessor CRUD only while its own RLS is off. Its
-- policyless ENABLE release revokes direct authority, and a later FORCE release
-- may harden the owner posture. Refuse policy-bearing or partial states, then
-- re-close the bulk table grant above whenever either accepted RLS posture is
-- active.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)::integer
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'UserEmailAddress'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND policy_count = 0) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'UserEmailAddress RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS user_email_address_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_user_email_address_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_user_email_address_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :user_email_address_rls_active
REVOKE ALL ON TABLE public."UserEmailAddress"
  FROM PUBLIC, :"runtime_role";
\endif
\unset user_email_address_rls_active

-- User keeps predecessor CRUD only while its policyless activation is off.
-- Once ENABLE has run, every provisioning replay must re-close the broad
-- table grant above. Accept the clean predecessor or policyless RLS with or
-- without FORCE, and refuse policy-bearing or partial postures.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)::integer
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'User'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND policy_count = 0) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'User RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false) AS user_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_user_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_user_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :user_rls_active
REVOKE ALL ON TABLE public."User"
  FROM PUBLIC, :"runtime_role";
\endif
\unset user_rls_active

-- Core Order keeps predecessor CRUD only while its own RLS is off. A later
-- policyless ENABLE release revokes direct authority; reprovisioning must not
-- reopen the bulk grant above after that boundary. This guard accepts either
-- the clean predecessor or policyless ENABLE (with or without FORCE), and
-- refuses every partial or policy-bearing posture.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)::integer
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'Order'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND policy_count = 0) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'Core Order RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS core_order_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_core_order_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_core_order_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :core_order_rls_active
REVOKE ALL ON TABLE public."Order"
  FROM PUBLIC, :"runtime_role";
\endif
\unset core_order_rls_active

-- OrderPaymentEvent becomes a policyless service ledger at Phase A. The bulk
-- predecessor grant and the two legacy compatibility entry points above are
-- intentional only while RLS is off. If provisioning is rerun after ENABLE,
-- re-close all direct table authority and keep only the current fixed surface.
WITH table_state AS (
  SELECT
    class.relrowsecurity,
    class.relforcerowsecurity,
    (SELECT pg_catalog.count(*)::integer
       FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'OrderPaymentEvent'
     AND class.relkind = 'r'
), posture AS (
  SELECT
    COUNT(*) = 1
      AND bool_and(relrowsecurity AND policy_count = 0) AS active,
    COUNT(*) = 1
      AND bool_and(
        NOT relrowsecurity
        AND NOT relforcerowsecurity
        AND policy_count = 0
      ) AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT
    'OrderPaymentEvent RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM posture
   WHERE NOT active AND NOT clean_predecessor
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM posture), false)
    AS order_payment_event_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_order_payment_event_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_order_payment_event_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :order_payment_event_rls_active
REVOKE ALL ON TABLE public."OrderPaymentEvent"
  FROM PUBLIC, :"runtime_role";

WITH retired_order_payment_event_service(function_signature) AS (
  VALUES
    ('public."grainline_blocked_checkout_refund_claim"(text, bigint, text, text, integer)'),
    ('public."grainline_case_seller_refund_apply"(text, text)')
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM %I',
  function_signature,
  :'runtime_role'
)
  FROM retired_order_payment_event_service
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec
\endif
\unset order_payment_event_rls_active

-- AdminAuditLog preparation leaves predecessor CRUD in place. After the
-- reviewed policyless activation, provisioning must never reopen direct audit
-- history access. The fixed RPC surface is converged above in both states.
WITH posture AS (
  SELECT class.relrowsecurity AS rls_enabled,
         class.relforcerowsecurity AS rls_forced,
         (SELECT pg_catalog.count(*)::integer
            FROM pg_catalog.pg_policy AS policy
           WHERE policy.polrelid = class.oid) AS policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'AdminAuditLog'
     AND class.relkind = 'r'
), state AS (
  SELECT rls_enabled AND rls_forced AND policy_count = 0 AS active,
         NOT rls_enabled AND NOT rls_forced AND policy_count = 0
           AS clean_predecessor
    FROM posture
), failure AS (
  SELECT
    'AdminAuditLog RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM state
   WHERE active IS DISTINCT FROM true
     AND clean_predecessor IS DISTINCT FROM true
)
SELECT EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
       COALESCE((SELECT message FROM failure LIMIT 1), '')
         AS grainline_role_provisioning_failure,
       COALESCE((SELECT active FROM state), false)
         AS admin_audit_log_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_admin_audit_log_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_admin_audit_log_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :admin_audit_log_rls_active
REVOKE ALL ON TABLE public."AdminAuditLog" FROM PUBLIC, :"runtime_role";
\endif
\unset admin_audit_log_rls_active

-- ReviewVote keeps predecessor CRUD while RLS is off. Once the reviewed owner
-- policy is active, convergence must reduce the runtime role to SELECT only.
-- Refuse every partial RLS/policy posture instead of guessing which side of
-- the activation boundary the database intended to hold.
WITH posture AS (
  SELECT class.relrowsecurity AS rls_enabled,
         class.relforcerowsecurity AS rls_forced,
         (SELECT pg_catalog.count(*)::integer
            FROM pg_catalog.pg_policy AS policy
           WHERE policy.polrelid = class.oid) AS policy_count,
         (SELECT pg_catalog.count(*)::integer
            FROM pg_catalog.pg_policy AS policy
           WHERE policy.polrelid = class.oid
             AND policy.polname = 'review_vote_owner_select'
             AND policy.polpermissive
             AND policy.polroles = ARRAY[
               (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = :'runtime_role')
             ]::oid[]
             AND policy.polcmd = 'r'
             AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) =
                 '("userId" = NULLIF(current_setting(''app.user_id''::text, true), ''''::text))'
             AND policy.polwithcheck IS NULL) AS owner_policy_count
    FROM pg_catalog.pg_class AS class
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = class.relnamespace
   WHERE namespace.nspname = 'public'
     AND class.relname = 'ReviewVote'
     AND class.relkind = 'r'
), state AS (
  SELECT rls_enabled,
         rls_forced,
         policy_count,
         owner_policy_count,
         (
           rls_enabled AND rls_forced
           AND policy_count = 1
           AND owner_policy_count = 1
         ) AS active,
         (
           NOT rls_enabled AND NOT rls_forced
           AND policy_count = 0
         ) AS clean_predecessor
    FROM posture
), failure AS (
  SELECT
    'ReviewVote RLS is partially or unexpectedly configured; refusing runtime-role provisioning'
      AS message
    FROM state
   WHERE active IS DISTINCT FROM true
     AND clean_predecessor IS DISTINCT FROM true
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT active FROM state), false)
    AS review_vote_rls_active;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_review_vote_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_review_vote_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :review_vote_rls_active
REVOKE ALL ON TABLE public."ReviewVote"
  FROM PUBLIC, :"runtime_role";
GRANT SELECT ON TABLE public."ReviewVote"
  TO :"runtime_role";
\endif
\unset review_vote_rls_active

-- ReviewVote owner operations must survive role convergence while trigger
-- helpers remain private. The existence guards keep this script valid before
-- the preparation/activation migrations are installed and fail closed on
-- every present function.
WITH review_vote_private(function_signature) AS (
  VALUES
    ('public."grainline_review_vote_insert_guard"()'),
    ('public."grainline_review_vote_delete_lock_guard"()'),
    ('public."grainline_review_vote_update_forbidden"()'),
    ('public."grainline_review_vote_count_after_delete"()')
)
SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM review_vote_private
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH review_vote_runtime(function_signature) AS (
  VALUES
    ('public."grainline_review_vote_owner_toggle"(text)'),
    ('public."grainline_review_vote_owner_export"()'),
    ('public."grainline_review_vote_owner_delete_all"()')
)
SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC, %I',
  function_signature,
  :'runtime_role'
)
  FROM review_vote_runtime
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH review_vote_runtime(function_signature) AS (
  VALUES
    ('public."grainline_review_vote_owner_toggle"(text)'),
    ('public."grainline_review_vote_owner_export"()'),
    ('public."grainline_review_vote_owner_delete_all"()')
)
SELECT pg_catalog.format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM review_vote_runtime
 WHERE pg_catalog.to_regprocedure(function_signature) IS NOT NULL;
\gexec

WITH failure AS (
  SELECT 'required extension pg_trgm is not installed' AS message
  WHERE NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm')
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '') AS grainline_role_provisioning_failure;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

-- Public search/autocomplete SQL uses pg_trgm's similarity() function and `%`
-- operator. Trusted extension functions may be owned by a bootstrap/admin role
-- even when CREATE EXTENSION runs as the migration role. Grant explicitly where
-- this role has grant option; otherwise verify runtime EXECUTE still exists,
-- normally through PostgreSQL's PUBLIC function default.
WITH failure AS (
  SELECT format(
    'runtime role %s lacks EXECUTE on pg_trgm function %s owned by %s, and migration role %s cannot grant it; use reviewed admin-owned provisioning',
    :'runtime_role',
    format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)),
    pg_get_userbyid(p.proowner),
    :'migration_role'
  ) AS message
  FROM pg_extension e
  JOIN pg_depend d ON d.refclassid = 'pg_extension'::regclass
                    AND d.refobjid = e.oid
                    AND d.classid = 'pg_proc'::regclass
                    AND d.deptype = 'e'
  JOIN pg_proc p ON p.oid = d.objid
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE e.extname = 'pg_trgm'
    AND NOT has_function_privilege(:'runtime_role', p.oid, 'EXECUTE')
    AND NOT has_function_privilege(:'migration_role', p.oid, 'EXECUTE WITH GRANT OPTION')
  ORDER BY n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)
  LIMIT 1
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '') AS grainline_role_provisioning_failure;
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_role_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_role_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

SELECT format(
  'GRANT EXECUTE ON FUNCTION %I.%I(%s) TO %I',
  n.nspname,
  p.proname,
  pg_get_function_identity_arguments(p.oid),
  :'runtime_role'
)
FROM pg_extension e
JOIN pg_depend d ON d.refclassid = 'pg_extension'::regclass
                  AND d.refobjid = e.oid
                  AND d.classid = 'pg_proc'::regclass
                  AND d.deptype = 'e'
JOIN pg_proc p ON p.oid = d.objid
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE e.extname = 'pg_trgm'
  AND has_function_privilege(:'migration_role', p.oid, 'EXECUTE WITH GRANT OPTION')
ORDER BY n.nspname, p.proname, pg_get_function_identity_arguments(p.oid);
\gexec

SELECT format(
  'REVOKE ALL PRIVILEGES ON TABLE %s FROM %I',
  to_regclass('public._prisma_migrations'),
  :'runtime_role'
)
WHERE to_regclass('public._prisma_migrations') IS NOT NULL;
\gexec

-- Default table ACLs must converge as tightly as current table ACLs. Revoke
-- every direct runtime privilege outside CRUD and every grant option using the
-- privilege names reported by this PostgreSQL version (including MAINTAIN when
-- present). PUBLIC default grants are not mutated implicitly; the audit rejects
-- them so any broader change is explicit and reviewed.
WITH roles AS (
  SELECT
    (SELECT oid FROM pg_roles WHERE rolname = :'migration_role') AS migration_oid,
    (SELECT oid FROM pg_roles WHERE rolname = :'runtime_role') AS runtime_oid
), unexpected AS (
  SELECT
    d.defaclnamespace,
    n.nspname,
    string_agg(DISTINCT upper(acl.privilege_type), ', ' ORDER BY upper(acl.privilege_type)) AS privileges
  FROM pg_default_acl d
  LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  CROSS JOIN roles
  CROSS JOIN LATERAL aclexplode(d.defaclacl) AS acl
  WHERE d.defaclrole = roles.migration_oid
    AND d.defaclobjtype = 'r'
    AND acl.grantee = roles.runtime_oid
    AND (d.defaclnamespace = 0 OR n.nspname = 'public')
    AND NOT (upper(acl.privilege_type) = ANY (ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']))
  GROUP BY d.defaclnamespace, n.nspname
)
SELECT CASE
  WHEN defaclnamespace = 0 THEN format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE %s ON TABLES FROM %I',
    :'migration_role',
    privileges,
    :'runtime_role'
  )
  ELSE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE %s ON TABLES FROM %I',
    :'migration_role',
    nspname,
    privileges,
    :'runtime_role'
  )
END
FROM unexpected
ORDER BY defaclnamespace, nspname;
\gexec

WITH roles AS (
  SELECT
    (SELECT oid FROM pg_roles WHERE rolname = :'migration_role') AS migration_oid,
    (SELECT oid FROM pg_roles WHERE rolname = :'runtime_role') AS runtime_oid
), grant_options AS (
  SELECT
    d.defaclnamespace,
    n.nspname,
    string_agg(DISTINCT upper(acl.privilege_type), ', ' ORDER BY upper(acl.privilege_type)) AS privileges
  FROM pg_default_acl d
  LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  CROSS JOIN roles
  CROSS JOIN LATERAL aclexplode(d.defaclacl) AS acl
  WHERE d.defaclrole = roles.migration_oid
    AND d.defaclobjtype = 'r'
    AND acl.grantee = roles.runtime_oid
    AND (d.defaclnamespace = 0 OR n.nspname = 'public')
    AND acl.is_grantable
  GROUP BY d.defaclnamespace, n.nspname
)
SELECT CASE
  WHEN defaclnamespace = 0 THEN format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE GRANT OPTION FOR %s ON TABLES FROM %I',
    :'migration_role',
    privileges,
    :'runtime_role'
  )
  ELSE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE GRANT OPTION FOR %s ON TABLES FROM %I',
    :'migration_role',
    nspname,
    privileges,
    :'runtime_role'
  )
END
FROM grant_options
ORDER BY defaclnamespace, nspname;
\gexec

ALTER DEFAULT PRIVILEGES FOR ROLE :"migration_role" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"runtime_role";

ALTER DEFAULT PRIVILEGES FOR ROLE :"migration_role" IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"runtime_role";

-- Function and type default privileges are intentionally not changed while
-- Postgres PUBLIC defaults remain intact. Current extension function
-- dependencies are granted explicitly above. If future migrations revoke PUBLIC
-- defaults for functions or types, add explicit runtime default privileges here
-- and update tests/db-grant-inventory.test.mjs.

-- CommissionRequest and CommissionInterest are a single coupled domain. Keep
-- their bounded authorities in one reusable convergence block so a runtime-role
-- repair cannot silently remove access after the preparation migration lands.
WITH commission_domain_authority(function_signature) AS (
  VALUES
    ('public.grainline_commission_request_public_count(text,text,text,double precision,double precision,integer)'),
    ('public.grainline_commission_request_public_page(text,text,text,double precision,double precision,integer,integer,integer)'),
    ('public.grainline_commission_request_public_detail(text)'),
    ('public.grainline_commission_request_public_sitemap_page(integer,integer)'),
    ('public.grainline_commission_request_public_metro_ids()'),
    ('public.grainline_commission_interest_actor_request_ids(text[])'),
    ('public.grainline_commission_interest_actor_create(text,text,text,text)'),
    ('public.grainline_commission_request_owner_create(text,text,text,text,integer,integer,text,text[],boolean,double precision,double precision,integer)'),
    ('public.grainline_commission_request_owner_assign_metros(text,text,text)'),
    ('public.grainline_commission_request_owner_page(integer)'),
    ('public.grainline_commission_request_owner_export()'),
    ('public.grainline_commission_request_owner_active_count()'),
    ('public.grainline_commission_request_owner_reference_image_urls()'),
    ('public.grainline_commission_interest_owner_export()'),
    ('public.grainline_seller_owner_commission_interest_summaries(text[],integer)'),
    ('public.grainline_commission_request_owner_transition(text,text)'),
    ('public.grainline_commission_account_deletion_prepare(text,bigint,uuid)'),
    ('public.grainline_commission_account_deletion_redact(text,bigint,uuid)'),
    ('public.grainline_commission_request_staff_ban_close(text,text)'),
    ('public.grainline_commission_request_staff_ban_restore(text,text,text[],text[])'),
    ('public.grainline_commission_request_service_expire_batch(integer)'),
    ('public.grainline_commission_request_service_expired_count()')
)
SELECT format(
  'GRANT EXECUTE ON FUNCTION %s TO %I',
  function_signature,
  :'runtime_role'
)
  FROM commission_domain_authority
 WHERE to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- The activation migration retires three legacy entry points as well as all
-- direct table CRUD. Derive this transition from the exact reviewed migration
-- ledger plus the complete two-table posture. A database-first emergency
-- rollback intentionally keeps the successful ledger row but restores the
-- clean predecessor posture, which this block preserves on later provisioning
-- runs instead of silently undoing the rollback.
-- BEGIN COMMISSION_DOMAIN_PROVISIONING_DECISION
WITH ledger AS (
  SELECT
    COUNT(*)::integer AS row_count,
    COUNT(*) FILTER (
      WHERE checksum =
        'b84685453deef07f43cce445982eb6f0859ac9ee59442b5d4f0302d87525664f'
        AND finished_at IS NOT NULL
        AND rolled_back_at IS NULL
        AND applied_steps_count IN (0, 1)
    )::integer AS success_count,
    COUNT(*) FILTER (
      WHERE checksum <>
        'b84685453deef07f43cce445982eb6f0859ac9ee59442b5d4f0302d87525664f'
         OR (
           rolled_back_at IS NULL
           AND (
             finished_at IS NULL
             OR applied_steps_count NOT IN (0, 1)
           )
         )
    )::integer AS invalid_count
  FROM public._prisma_migrations
  WHERE migration_name = '20261113020000_activate_commission_domain_rls'
), table_state AS (
  SELECT relation.relname,
         relation.relrowsecurity,
         relation.relforcerowsecurity,
         COUNT(policy.oid)::integer AS policy_count
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = relation.relnamespace
    LEFT JOIN pg_catalog.pg_policy AS policy
      ON policy.polrelid = relation.oid
   WHERE namespace.nspname = 'public'
     AND relation.relname IN ('CommissionRequest', 'CommissionInterest')
     AND relation.relkind = 'r'
   GROUP BY relation.relname, relation.relrowsecurity,
            relation.relforcerowsecurity
), posture AS (
  SELECT COUNT(*) = 2
           AND bool_and(relrowsecurity AND relforcerowsecurity AND policy_count = 0)
           AS active,
         COUNT(*) = 2
           AND bool_and(NOT relrowsecurity AND NOT relforcerowsecurity
                        AND policy_count = 0)
           AS clean_predecessor
    FROM table_state
), failure AS (
  SELECT 'Commission activation ledger or table posture drifted; refusing runtime-role provisioning'
           AS message
    FROM ledger CROSS JOIN posture
   WHERE invalid_count <> 0
      OR success_count > 1
      OR (active AND success_count <> 1)
      OR (NOT active AND NOT clean_predecessor)
)
SELECT
  EXISTS (SELECT 1 FROM failure) AS grainline_role_provisioning_failed,
  COALESCE((SELECT message FROM failure LIMIT 1), '')
    AS grainline_role_provisioning_failure,
  COALESCE((SELECT success_count = 1 AND active FROM ledger CROSS JOIN posture), false)
    AS grainline_commission_domain_rls_active;
-- END COMMISSION_DOMAIN_PROVISIONING_DECISION
\gset
\if :grainline_role_provisioning_failed
\echo :grainline_role_provisioning_failure
DO $grainline_commission_domain_provisioning_abort$
BEGIN
  RAISE EXCEPTION 'runtime-role provisioning refused';
END
$grainline_commission_domain_provisioning_abort$;
\endif
\unset grainline_role_provisioning_failed
\unset grainline_role_provisioning_failure

\if :grainline_commission_domain_rls_active
REVOKE ALL ON TABLE
  public."CommissionRequest", public."CommissionInterest"
  FROM PUBLIC, :"runtime_role";
REVOKE ALL ON FUNCTION
  public.grainline_message_create_commission_interest(text, text, text, text, text),
  public.grainline_direct_upload_sync_commission_request(text, text),
  public.grainline_seller_service_commission_interest_targets(text, integer)
  FROM PUBLIC, :"runtime_role";
\endif
\unset grainline_commission_domain_rls_active

-- Seller list privacy successors omit buyer email. Keep historical database
-- prefixes and the compatible application overlap on their historical grants;
-- grant the bounded successors only when the complete successor set exists.
-- A later retirement release revokes the email-bearing predecessors after the
-- deployed application no longer calls them.
WITH seller_list_privacy_successors_ready AS (
  SELECT
    to_regprocedure(
      'public.grainline_order_seller_summary_page_v2(text,integer,bigint,text)'
    ) IS NOT NULL
    AND to_regprocedure(
      'public.grainline_order_seller_summary_after_page_v2(text,integer,bigint,text)'
    ) IS NOT NULL
    AND to_regprocedure(
      'public.grainline_order_seller_group_page_v2(text,text,integer,bigint,text,boolean)'
    ) IS NOT NULL AS ready
), seller_list_privacy_authority(function_signature, callable) AS (
  VALUES
    ('public."grainline_order_seller_summary_page_v2"(text,integer,bigint,text)', true),
    ('public."grainline_order_seller_summary_after_page_v2"(text,integer,bigint,text)', true),
    ('public."grainline_order_seller_group_page_v2"(text,text,integer,bigint,text,boolean)', true)
)
SELECT format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC; REVOKE ALL ON FUNCTION %s FROM %I;%s',
  function_signature,
  function_signature,
  :'runtime_role',
  CASE WHEN callable
    THEN format(' GRANT EXECUTE ON FUNCTION %s TO %I', function_signature, :'runtime_role')
    ELSE ''
  END
)
  FROM seller_list_privacy_authority
  CROSS JOIN seller_list_privacy_successors_ready
 WHERE ready
   AND to_regprocedure(function_signature) IS NOT NULL;
\gexec

-- The exact ticket reader is absent on older branches. A present name
-- must have the reviewed body, owner, signature and restricted privileges.
WITH ticket(valid) AS (
SELECT pg_catalog.count(*) = 1 AND pg_catalog.bool_and((
    p.oid = pg_catalog.to_regprocedure('public.grainline_support_request_staff_by_id(text)')
    AND p.proowner = (SELECT relowner FROM pg_catalog.pg_class
                       WHERE oid = pg_catalog.to_regclass('public."SupportRequest"'))
    AND p.prokind = 'f' AND p.prosecdef AND NOT p.proleakproof
    AND p.prolang = (SELECT oid FROM pg_catalog.pg_language WHERE lanname = 'plpgsql')
    AND p.provolatile = 's' AND p.proparallel = 'u' AND p.prorettype = 'jsonb'::pg_catalog.regtype
    AND NOT p.proisstrict AND NOT p.proretset AND p.pronargdefaults = 0
    AND p.proargnames = ARRAY['p_id'] AND p.proconfig = ARRAY['search_path=pg_catalog']
    AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex')
      = 'e2ef519cf223af3d2299a736a3edf207a80bdfdce6d164b0bc93566410783639'
    AND EXISTS (SELECT FROM pg_catalog.aclexplode(p.proacl) a WHERE a.grantee = p.proowner)
    AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(p.proacl) a
      WHERE a.grantor <> p.proowner OR a.is_grantable OR a.privilege_type <> 'EXECUTE'
        OR (a.grantee <> p.proowner AND a.grantee IS DISTINCT FROM pg_catalog.to_regrole('grainline_app_runtime')::oid))
  ) IS TRUE)
  FROM pg_catalog.pg_proc p
 WHERE p.pronamespace = 'public'::pg_catalog.regnamespace
   AND p.proname = 'grainline_support_request_staff_by_id'
)
SELECT CASE WHEN NOT valid OR :'runtime_role' <> 'grainline_app_runtime'
  THEN 'DO $stop$ BEGIN RAISE EXCEPTION ''Support ticket lookup posture mismatch''; END $stop$'
  ELSE 'GRANT EXECUTE ON FUNCTION public.grainline_support_request_staff_by_id(text) TO grainline_app_runtime'
  END
FROM ticket
WHERE EXISTS (SELECT FROM pg_catalog.pg_proc
  WHERE pronamespace = 'public'::pg_catalog.regnamespace AND proname = 'grainline_support_request_staff_by_id')
  AND (NOT valid OR :'runtime_role' <> 'grainline_app_runtime' OR NOT EXISTS (
    SELECT FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) a
    WHERE p.oid = pg_catalog.to_regprocedure('public.grainline_support_request_staff_by_id(text)')
      AND a.grantee = pg_catalog.to_regrole('grainline_app_runtime')::oid
  ));
\gexec

-- Optional additive refund readers. An absent bundle is an older prefix.
-- Refuse a partial set, unexpected overload or a different owner/definer posture.
WITH refund_reader(signature, audience) AS (
  VALUES
    ('public.grainline_order_refund_evidence_v2(text)', 'internal'),
    ('public.grainline_order_seller_list_group_v2(text)', 'internal'),
    ('public.grainline_order_seller_group_counts_v2(text)', 'app'),
    ('public.grainline_order_seller_group_page_v3(text,text,integer,bigint,text,boolean)', 'app'),
    ('public.grainline_order_payment_buyer_refund_outcomes_v2(text,text[])', 'app'),
    ('public.grainline_order_payment_seller_refund_outcomes_v2(text,text[])', 'app'),
    ('public.grainline_order_payment_staff_timeline_v2(text,text,integer)', 'app'),
    ('public.grainline_order_staff_page_v3(text,text,integer,integer)', 'staff')
), inspected AS (
  SELECT r.*, p.oid, (
    p.oid = pg_catalog.to_regprocedure(r.signature)
    AND p.proowner = current_user::pg_catalog.regrole
    AND p.proowner = (SELECT relowner FROM pg_catalog.pg_class
                        WHERE oid = pg_catalog.to_regclass('public."Order"'))
    AND p.prosecdef AND p.prokind = 'f' AND NOT p.proleakproof
    AND p.proparallel = 's' AND p.provolatile = 's'
    AND p.proconfig = ARRAY['search_path=pg_catalog']
  ) AS accepted
  FROM refund_reader r
  JOIN pg_catalog.pg_proc p ON p.pronamespace = 'public'::pg_catalog.regnamespace
    AND 'public.' || p.proname = pg_catalog.split_part(r.signature, '(', 1)
), ready AS (
  SELECT pg_catalog.count(*) = 8 AND pg_catalog.bool_and(accepted IS TRUE) AS complete
  FROM inspected
)
SELECT pg_catalog.format(
  'REVOKE ALL ON FUNCTION %s FROM PUBLIC; REVOKE ALL ON FUNCTION %s FROM %I;%s',
  signature, signature, :'runtime_role',
  CASE WHEN audience = 'app'
    THEN pg_catalog.format(' GRANT EXECUTE ON FUNCTION %s TO %I', signature, :'runtime_role')
    ELSE '' END
)
FROM inspected WHERE (SELECT complete FROM ready) AND :'runtime_role' = 'grainline_app_runtime'
UNION ALL
SELECT 'DO $stop$ BEGIN RAISE EXCEPTION ''Order refund reader posture mismatch''; END $stop$'
WHERE EXISTS (SELECT FROM inspected) AND (NOT (SELECT complete FROM ready) OR :'runtime_role' <> 'grainline_app_runtime');
\gexec

COMMIT;

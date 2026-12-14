# Area 2 — RLS, grants and direct database access

## Verdict

The reviewed changes do not reintroduce direct Prisma access to a table that is
already protected by the live zero-direct/FORCE-RLS model. New or changed direct
queries are confined to tables that the current RLS matrix still classifies as
public/catalog or explicit direct-access candidates. Their row filtering and
product behavior remain part of the corresponding domain reviews.

The new `UserClerkLifecycleSync` authority is consistently represented in the
schema, runtime grant audit, runtime-role provisioning, isolated staff-role
provisioning, release catalogs and accumulated-access tests. Its split is
appropriate: the ordinary runtime may enqueue an admin-audited desired state,
the isolated staff role may claim and finalize provider work, and neither role
may read or write the underlying table directly.

No current RLS bypass, PUBLIC grant regression, function-ownership regression,
or new direct-read dependency on a locked table was found in this area.

## Evidence reviewed

- All changed Prisma model calls in `src/`, compared with the authoritative RLS
  coverage matrix and runtime grant inventory.
- `20261202020000_prepare_user_clerk_lifecycle_sync`, including policyless
  ENABLE plus FORCE, direct privilege revocation, function ownership and
  postflight assertions.
- `scripts/audit-runtime-db-grants.mjs`.
- `scripts/provision-runtime-db-role.sql`.
- `scripts/provision-order-staff-read-role.sql`.
- Private-table and privilege release catalogs.
- Database-grant, accumulated-access, staff-role and lifecycle tests.

## Boundaries that held

- No changed source path directly queries the live FORCE-RLS `User`,
  `SellerProfile`, `Order`, `Case`, `Message`, `Conversation`,
  `SupportRequest`, `Block`, `Favorite`, `Follow`, `ReviewVote`,
  `SavedBlogPost`, or `StockNotification` tables.
- PUBLIC retains no authority on the new lifecycle table or its functions.
- The ordinary runtime cannot claim, complete or fail lifecycle work.
- The isolated staff role cannot enqueue lifecycle work.
- Both roles are denied direct table reads and writes.
- Runtime-role provisioning revokes broad function authority before granting
  the small catalogued allowlists.
- The grant audit treats the lifecycle table as private and verifies the
  expected function classes rather than assuming every function is callable by
  the application role.
- Function ownership remains with the migration authority, avoiding a runtime
  role that could replace a `SECURITY DEFINER` body.

## Sequencing constraint

The current staff-role provisioning script intentionally requires the new
lifecycle functions to exist. Tests prove that it must refuse a historical
database before the preparation migration, and CI holds that migration while
testing the predecessor state before restoring it and rerunning provisioning.
This is a deliberate release-order constraint, not a product regression.

It still needs to remain explicit in the release plan: do not run the successor
role provisioning against Production until the preparation migration is
applied and recorded. The release workflow should enforce that ordering rather
than depending on an operator remembering it.

## Remaining readiness gaps

- RW-03 remains the material gap: lifecycle authority is source- and
  grant-tested, but the new enqueue/claim/finalize split is not yet executed as
  the real NOINHERIT/NOBYPASSRLS runtime and staff roles.
- RW-04 remains the documentation risk: the matrix says the source is not
  merged even though it is present on main. It must distinguish merged source,
  unapplied migration, unwired worker and inactive behavior.
- Direct access to catalog-candidate tables such as `Listing`, `BlogPost`,
  `BlogComment`, `Review`, `Metro`, `SellerMetrics`, `ListingViewDaily`,
  `SellerProfileViewDaily` and `SellerBroadcast` is not automatically unsafe.
  The domain reviews must still prove their public/private row filters and
  mutation authority.

## Proportionality

This preparation adds a narrow desired-state ledger and four purpose-bound
functions for an external-provider action that must survive crashes and
opposite-state races. The added authority is useful and proportionate. More
per-table release machinery is not warranted: the existing generic privilege
and private-table catalogs should carry the preparation and any later
activation.

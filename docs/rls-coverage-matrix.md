# Grainline RLS Coverage Matrix

Last updated: 2026-12-08

## Purpose And Scope

This is the schema-complete disposition ledger for Grainline's site-wide
database isolation program. Candidate-source snapshot scope: 75 Prisma models.

Current candidate source contains 75 Prisma models. The matrix records
thirty-four with retained Production FORCE evidence and forty-one without a
live RLS activation. Both the public
`SellerProfile` table and its private companion are policyless FORCE in
Production with zero direct runtime, staff or `PUBLIC` authority.
`SupportRequest` is policyless FORCE in Production with zero direct runtime,
staff or `PUBLIC` authority. `Cart`, `CartItem`, and `SavedBlogPost` are
FORCE-hardened with owner policies and deliberately narrow mutation grants.
The earlier
protected-table inventory is in
`docs/remaining-rls-table-prioritization-audit-20261012.md`.

`User` is
policyless and FORCE-hardened with zero ordinary runtime/staff/`PUBLIC` direct
table or column authority. Its Phase-A release was applied by guarded ENABLE
run `37747980060`. FORCE was accepted from exact main
`85934f600f46c3e4b08046888d008970eaf8f171`, first-attempt CI `37763700848`,
and guarded Production run `37766247341`. The postflight retained all 150
reviewed security-definer readers, zero policies, and zero direct grants.
`UserEmailAddress` closed its policyless FORCE release from exact main
`e689e1ff1d76a65146d132ad25dc545a72b87aac`, CI `37133944427`, and guarded
Production run `37136042748`. The exact ledger and catalog readbacks retain
zero policies, zero runtime direct CRUD, six fixed operations, and sanitized
evidence SHA-256
`86bcbc753adcbfe86bd7c8015c0375894a8494cd0fa277ac66b174a893e166fa`
and
`cf9d1b009f10a7a8357230aeeffc0341630b7b1a2c6ba9723f7b02c0d260e10d`.
SellerPayoutEvent closed its distinct actual
pooled-runtime FORCE postflight from exact main
`fb350c31772938ef52ef796c61bf670d9cf0750e` after CI `32675227286` passed;
sanitized evidence SHA-256 is
`f2be83824cf4f8a9354ae72a5d9a12498ba1b7c24bf10f9b1c92636a3490228e`.
`OrderRefundReconciliation` closed its distinct actual pooled-runtime proof
from exact main `5d3b402317084d9d2af6b8bdf52300a800eda0d8` after CI
`32795444295`; sanitized evidence SHA-256 is
`ecb1ce1b1f4dd6fa2ad62e23882c16f6021be6ed42698b54a663ca11bd236f10`.
`OrderPaymentEvent` closed its posture-only FORCE release from exact main
`6a20981b0af68f8322b6306715fc117e0826e36e`, CI `33443669979`, guarded
migration run `33445073482`, and a distinct actual pooled-runtime read-only
postflight. Retain sanitized mode-`0600` evidence SHA-256
`d63cea7bd6a95232790aef4ecd4b279ae837bada1bad7cb80ef6aa604671eea1`.
The target column is a planning disposition, not a claim that the control is
implemented. Re-read the production catalog before making any current-state
claim because this document is a dated source snapshot.

RLS remains defense in depth. Clerk authentication, route and action
authorization, visibility rules, ownership predicates, and safe provider
callbacks remain mandatory after a policy is enabled.

Before any table or group advances from planning into policy, fixed-function,
grant or migration design, it must satisfy the separate domain-audit gate in
`docs/rls-feasibility-plan.md` and link a durable group audit. A target
disposition by itself is not approval to implement RLS. Findings must be
classified as `BLOCKS_RLS_DESIGN`, `FIX_BEFORE_ACTIVATION`, or
`DEFERRED_PRODUCT_WORK`; only the last category may remain open at activation
when its future authority implications and closure criteria are recorded.

## Status Vocabulary

- `RLS_LIVE_PHASE_A`: production RLS is enabled with retained proof. A later
  hardening phase can still be pending.
- `RLS_LIVE_PHASE_A_PENDING_POSTFLIGHT`: policyless Phase A and protected
  owner-side scope proofs are live, but the distinct actual pooled-runtime
  read-only postflight and sanitized evidence remain pending.
- `RLS_LIVE_PHASE_A_FORCE_PREPARED`: policyless Phase A is live, and a distinct
  posture-only FORCE successor is prepared in candidate source. Production is
  still not forced until that source is merged and the guarded release is
  separately applied and proved.
- `RLS_LIVE_PHASE_B`: production RLS is enabled and FORCE-hardened with retained
  runtime-role and maintenance proof.
- `RLS_LIVE_FORCE`: production RLS is enabled and FORCE-hardened with retained
  proof outside the historical SavedSearch/Notification A/B labels.
- `RLS_LIVE_ENABLE`: production RLS is enabled with retained proof, while its
  separately reviewed FORCE successor remains unapplied.
- `RLS_LIVE_FORCE_PENDING_POSTFLIGHT`: production RLS and FORCE are applied and
  guarded owner-side scope proofs passed, but the distinct actual pooled-runtime
  FORCE postflight and retained evidence are still pending. This is a temporary
  fail-closed release state, not completed acceptance.
- `COMPATIBLE_PREPARATION_LIVE`: reviewed fixed-operation authority is live,
  while RLS remains off and predecessor direct grants are retained only for a
  separately drained compatibility window.
- `COMPATIBLE_CANDIDATE`: reviewed fixed-operation authority and converted
  callers exist only in candidate source. RLS and predecessor grants are
  unchanged until a separately reviewed compatible preparation release.
- `ACTIVATION_RELEASE_MERGED_UNAPPLIED`: the reviewed activation migration and
  proof package are merged and CI-proven, but production still has the prior
  posture because the guarded migration and pooled-runtime postflight have not
  run.
- `ACTIVATION_CANDIDATE`: the table-specific audit, application conversion,
  migration, rollback and release proof exist in candidate source only. No
  production posture change is implied until that source is reviewed, merged
  and applied through its protected workflow.
- `PLANNED_RLS`: RLS is the expected target shape, but the table-specific
  actor and operation inventory, staging proof, rollback, and monitoring are
  not complete.
- `BLOCKED_DESIGN`: the table contains sensitive or user-linked data, but a
  safe policy requires a named prerequisite such as public/private schema
  separation, participant rules, aggregate preservation, or a service path.
- `ALTERNATIVE_REVIEW`: row ownership is not the natural control for this
  system, reference, or aggregate table. A reviewed database isolation
  alternative such as a dedicated service role, revoked ordinary-runtime
  grants, a narrow RPC, or a read-only view must be chosen and evidenced.
- `ALTERNATIVE_CANDIDATE`: a table-specific audit selected a non-RLS database
  control and its migration, recurring audit, provisioning convergence,
  rollback and behavior proof exist in candidate source. It is not live until
  the protected release and postflight are accepted.

No row is exempt merely because it is public, operational, or currently
protected by application code. `ALTERNATIVE_REVIEW` does not count as a
completed alternative.

> **Current OrderPaymentEvent FORCE acceptance (2026-08-31):** PR #369 merged
> exact head `5db226fcd7a2f4ebb88e19bf85b4e9c27c2f3fea` as main
> `6a20981b0af68f8322b6306715fc117e0826e36e`; exact-main CI `33443669979`
> passed all 302 steps. Guarded production run `33445073482` applied only
> `20260831010000_force_order_payment_event_rls`, converged the reviewed
> grants, and passed migration status, the global grant/RLS audit, and the
> exact FORCE scope proof. The distinct actual pooled
> `grainline_app_runtime` postflight then passed ten checks inside an
> engine-attested repeatable-read/read-only transaction: policyless ENABLE plus
> FORCE, zero runtime/PUBLIC table or column authority, the exact 29-function
> catalog, direct-table and retired-entry denial, five retained read boundaries,
> and the fixed-writer read-only fence. It exported no rows and recorded
> `productionChangedByPostflight=false`. Retain sanitized mode-`0600` evidence
> SHA-256
> `d63cea7bd6a95232790aef4ecd4b279ae837bada1bad7cb80ef6aa604671eea1`.
> `Order`, `OrderItem`, and `OrderShippingRateQuote` remain separate domains.
>
> **Prior OrderPaymentEvent Phase-A acceptance (2026-08-31):** exact main
> `94dbe98ae5e7fbf95989be690fc20d47e76cdb12` passed CI `33357911021`.
> Guarded production run `33358695448` applied only
> `20260830030000_enable_order_payment_event_rls`, converged grants, and passed
> migration status, the global grant/RLS audit and both exact owner-side scope
> proofs. Production now has policyless ENABLE, explicit `NO FORCE`, zero
> runtime/PUBLIC table or column authority, zero policies, and the exact
> 16-runtime / 13-private function partition. Owner-side acceptance did not
> substitute for the distinct actual pooled `grainline_app_runtime` proof.
> PR #364 then merged the exact pooled-runtime
> postflight as main `aec47e6a...`; CI `33361381594` passed and the actual
> engine-read-only proof accepted Phase A with sanitized evidence SHA-256
> `d4acc792856d0a3260cff9d597a27d6335650b2820536175f4f725185e7c7bfd`.
> `Order`, `OrderItem` and `OrderShippingRateQuote` remain out of scope.
>
> **Prior OrderPaymentEvent release note (2026-08-30):** the transition
> authority migration, exact pooled-runtime proof, application deployment
> `dpl_Coyjd6rTXteBV9e4QZtZGFDaiEYc` from source `ce7550dae...` and bounded
> authenticated smoke are accepted. Retain smoke evidence SHA-256
> `9d0eacbf1062d8f2b370655d91e1f0e817a4a44edf4456d71a31c578cb07ab11`.
> A complete credential-epoch inventory superseded the row's earlier
> one-predecessor wording: one current plus 11 superseded READY Production
> deployments were created after the accepted credential recovery. Exact main
> `6ce4932adaa4d6b651a2a902d8e731aaad08e259`, CI `33332817851` and the
> restart-safe production run removed all 11 exact superseded deployments and
> preserved the current deployment, four aliases and health. Retain sanitized
> mode-`0600` evidence SHA-256
> `1596ad71479f7a9bda51b00c94b3ac27bea6adf6a5454eb34e03c35618764e5d`.
> Next gates remain separate zero-direct-access, policyless ENABLE/direct-grant
> revocation, then FORCE. See
> `docs/order-payment-event-credential-epoch-drain.md`.

> **Current core Order preparation (2026-09-02):** the complete 18-migration
> compatibility prefix is accepted in production from exact main
> `fb27a5efe9551ceec724b92e2d3c39cd9c50bd87`, CI `33585371689`, and guarded
> run `33586737852`. It supplies the reviewed buyer, seller, staff, export,
> eligibility, aggregate, metrics, receipt, fulfillment and label fixed
> operations plus the exact charged-total witness. The final correction casts
> real-schema `varchar` projections to the declared `text` return types; it
> changes no rows, table grants or RLS posture. The distinct actual pooled
> runtime proof passed all six checks without mutation; retain sanitized
> mode-`0600` evidence SHA-256
> `1125e28f4a94140ef82c39e74f6b28279d8eb8c16fb4e24337b5c4a98d8e1d89`.
> `Order` and `OrderItem` RLS remain off, predecessor Order CRUD is retained,
> and the separate Case correction is accepted from exact main
> `e0c17bc31d8da57b2418004ec451cdeb2b776854`, CI `33588063084`, and guarded
> run `33588992199`. It retained the three Case-family tables at ENABLE plus
> FORCE with zero direct runtime CRUD. The compatible application is live from
> exact main `bbf7afc1c105dc2a3ea9dadaeeb779ee971a5197`, CI `33590139765`,
> as READY deployment `dpl_3GTnqQGHGjGPSkCnEMq65yFAU91u`; all four canonical
> aliases, health and exact source provenance passed, and READY predecessor
> `dpl_Coyjd6rTXteBV9e4QZtZGFDaiEYc` remains retained. Next: authenticated
> smokes and predecessor drain; conversion of the remaining direct-`Order`
> source files; final compatible deployment, smoke, drain and zero-direct-access
> proof; then separate Order Phase A and FORCE releases.
> See `docs/order-core-pre-rls-audit.md` and
> `docs/order-compatible-production-release-20260901.md`.

> **Current zero-direct Order candidate (2026-09-05):** draft PR #429 leaves
> zero direct `Order`, `OrderItem`, and `OrderShippingRateQuote` access under
> `src`. The functional audit found two
> release-blocking design defects before RLS: the locked checkout source was
> accepted and then discarded before paid-order creation, and seller
> deauthorization was neither complete for already-held Orders nor restart-safe
> after clearing the current account ID. Sixteen byte-pinned compatible
> migrations are staged with disposable PostgreSQL proof for a bounded
> reservation `sourceSnapshot`, a
> made-to-order source-only reservation, explicit Order deauthorization fields,
> and a private immutable event-application ledger. The new columns and ledger
> are represented in Prisma and in this 67-model matrix. Nothing in this
> candidate has been applied to production.
> Both paid checkout writers and the post-payment Order graph/count read are
> now converted on the isolated branch. The latter is bound to the active
> signed-event generation, returns no PII for blocked/refunded Orders, folds the
> current low-stock read into one closed projection, and deterministically
> chooses the earliest legitimate first sale among visible committed Orders.
> The actual one-time congratulations delivery converges concurrent or
> signed-time out-of-order initial Orders on one seller-scoped outbox key.
> The paid and seller-deauthorization writers also preserve the shared signed
> Stripe event window: 30 days old, ten minutes of positive clock skew, and
> bounded database allowances around their respective 60-second platform and
> 30-second Accounts-v2 route ceilings. This closes a candidate-only
> 8-day/5-minute mismatch without weakening event-generation or source-object
> authority. The terminal seller cleanup is now bound to the reachable,
> provider-subscribed `v2.core.account.closed` notification on the separately
> signed Accounts-v2 route. The dead classic OAuth branch—which treated an
> application ID as an account ID—is removed and rejected by the fixed writer.
> Its closure-only Session sweep requires the server-written destination account
> as well as seller identity, revisits expired sessions after stock failures,
> and propagates unresolved failures for signed-event retry. Legacy ambiguity
> and the bounded scan/repair-worker contract are recorded under ORD-A24.
> The exact-session idempotency read is also converted: PostgreSQL now derives
> a closed existing/retry/processing decision from the active event generation
> and uses database time for stale refund-lock recovery instead of exposing raw
> Order review/refund fields to the route.
> Accept PostgreSQL 16 CI, promote the compatible prefix database-first, prove
> the deployed webhook, drain predecessor
> deployments, and reach zero direct access before Order Phase A. OrderItem and
> OrderShippingRateQuote remain later separate activation releases. See
> `docs/order-stripe-webhook-authority.md`.

> **Order authority audit correction (2026-09-07):** independent review of the
> complete candidate confirmed two pre-activation composition defects rather
> than the broader early-design assessment in the imported review. The staged
> zero-direct prefix now has 17 migrations (15 generated from drafts). Its final additive
> successor excludes database-derived conversion-dispute-blocked Orders from
> review eligibility, verification sales, revenue, conversion and completed
> sales while retaining actual shipping-performance history; it also requires
> `PENDING` fulfillment and no purchased/active label claim at both boundaries
> of blocked-checkout refund processing. Focused PostgreSQL, full repository
> tests, type checking and lint pass locally. Nothing in this successor is live.
> A separate live-table correction is still required for the null-outcome
> CheckoutStockReservation repair path, followed by PostgreSQL 16 prefix proof,
> the fresh authenticated Order smoke, compatible release/drain, Phase A and
> FORCE. `OrderItem` and `OrderShippingRateQuote` remain separate releases.

## Coverage Matrix

| Prisma model | Target | Activation owner/group | Data and actors | Blocking prerequisite or next proof |
|---|---|---|---|---|
| `User` | `RLS_LIVE_FORCE` | Identity and account core | Account identity, contact and shipping PII; self, public/relationship identity, staff, Clerk lifecycle and deletion jobs | Policyless ENABLE plus FORCE is accepted in Production. Phase A is bound to guarded run `37747980060`; FORCE is bound to exact main `85934f600f46c3e4b08046888d008970eaf8f171`, first-attempt CI `37763700848`, and guarded run `37766247341`. The retained postflight proves zero policies, zero runtime/staff/PUBLIC direct table or column authority, and all 150 reviewed readers remain security-definer functions. The separately tracked `AccountDeletionSideEffect` and `ClerkWebhookEvent` service ledgers are also FORCE-hardened. See `docs/user-rls-release.md`, `docs/user-cross-domain-authority-convergence.md`, `docs/user-indirect-access-pre-rls-audit.md`, and `docs/user-service-ledger-separation-decision.md`. |
| `UserEmailAddress` | `RLS_LIVE_FORCE` | Identity and account core | Private email history; account owner, Clerk lifecycle, signed-unsubscribe replay defense, export and deletion | Policyless ENABLE plus FORCE and zero direct runtime/PUBLIC table authority are live from exact main `e689e1ff1d76a65146d132ad25dc545a72b87aac`, CI `37133944427`, and guarded run `37136042748`; six exact fixed operations remain. See `docs/user-email-address-rls-release.md` |
| `UserClerkLifecycleSync` | `PREPARATION_CANDIDATE` | Identity and account core | Private per-user desired Clerk ban state, generations, provider-attempt claims and exact admin-audit correlation; admin workflow and isolated Clerk lifecycle worker | The #839 base holds the earlier version of `20261202020000_prepare_user_clerk_lifecycle_sync`. The revised dormant candidate incorporates the reviewed #828 preparation and the SQL requirements of #825 before the first apply. It forces RLS with no policies or table grants. Separate login proofs cover both roles. The protected release must leave three earlier migrations pending. Review the live ledger before replacing any held source. Keep the application worker separate until the database release, provider interruption checks and authorization are complete. See `docs/user-clerk-lifecycle-convergence-20261202.md`. |
| `SellerProfile` | `RLS_LIVE_FORCE` | Seller public-private split | Public shop profile, privacy-selected public location and public availability snapshots; public, buyer, seller, staff and service callers | The public row and private companion are both policyless FORCE in Production with zero direct runtime/staff/PUBLIC authority. Drew selected Option B on 2026-10-18, and Phase 0 closed on 2026-10-19. The exact-main baseline has 99 direct operations, 103 relation accesses and 17 raw SQL accesses across 100 files; all are classified, all opaque shapes are reconciled, and the catalog records 98 retained authorities, 32 internal functions and six direct triggers. The 55 scalar columns have fail-closed disclosure classes. The isolated Phase 1 candidate corrects raw public location output, defaults every existing map opt-in to a derived approximation, and permits exact output only after separate current versioned consent held in `SellerProfilePrivate`; source location/privacy changes revoke that consent. It also adds bounded directory-map, resource-bound detail, browse-membership, exact seller-name suggestion, exact sitemap, marketplace-count, rating/tag aggregates, public commission-interest count/cards plus actor-bound owner summaries and bounded service notification targets, metro-count, similar-maker, homepage featured-maker, public map-card, public blog-author, actor-bound account-feed, saved-listing, favorite-target, actor-bound review-vote target, participant-bound conversation-listing target, recently-viewed listing cards, follower-listing fanout target, blog-author sitemap seed, owner follow-export and saved-blog reads, customer-photo seller header, public maker profile/shop projection, Founding Maker grant service, seller metrics identity, signed welcome-name service, blocked-pair checkout targets, metro-directory, footer-metro, telemetry view-target, actor-bound block follow-cleanup, boolean seller-report target, bounded staff report-target labels, bounded staff broadcast labels, an exact staff verification target, atomic staff feature transition, actor-bound staff orderability transition, claim-bound account-deletion public-media projection, atomic owner featured-listing toggle, actor-bound owner avatar clear, metro assignment, onboarding state, Guild dashboard and Shop Settings state, actor-bound profile-editor state/update, owner account export and owner onboarding step-one/step-two writes, actor-bound owner-account/core/dashboard/bootstrap/Guild-application/blog-editor/listing-review/listing-metro/listing-publish-review/review-reply/vacation-update, conversation participant-card and three public-follow authorities; listing reviews reuse the seller card and ownership result already loaded by their authorized parent, while public blog, homepage and browse card surfaces use database-maintained mirrors or the bounded viewer-aware listing-card authority. The candidate now has zero direct operations, zero direct writes, zero relation accesses, zero raw SQL accesses, zero relation-bearing query factories and zero opaque SellerProfile target predicates across zero consumer files. The scanner still reconciles 143 non-target opaque shapes and 11 factory shapes. The final public-visibility cutover uses database-maintained scalar mirrors on Listing and BlogPost; private trigger functions bind listing orderability, seller display/rating state and blog-author eligibility to current SellerProfile state and overwrite forged caller values. Independent exact-head review remains required, and the Production ENABLE workflow refuses all secret/database access unless the five source-readiness classes remain zero. Exact-map consent is bound to the transaction-local authenticated owner. The 225-function catalog partitions into 98 retained, 34 internal and 93 converted authorities, with seven direct SellerProfile triggers. The 423-migration source candidate includes the fixed-authority scenarios, public-visibility mirror behavior, policyless ENABLE catalog posture, zero runtime/staff/PUBLIC direct authority, provisioning replay and grant-preserving rollback, and remains subject to exact-head CI. A protected restart-safe preparation workflow seals and applies only the 71 compatible migrations while holding ENABLE out; Git deployment remains disabled until its postflight succeeds. The separate ENABLE workflow binds exact successful main checks plus the exact live compatible deployment, admits only the reviewed ENABLE migration and retains sanitized evidence. Compatible preparations, source deployment and policyless ENABLE are live from exact main b56e226d327347fe155aa07ded0bde999ca929be; protected run 39869437488 records zero policies and zero non-owner direct authority. Policyless FORCE is live from exact main b42cb4993e215bcc7ebaaa9816f4e27e1a50723c through protected run 39898441606; retained artifact digest sha256:5fc4f65a037df843bc3bb5120a14c36cf04406c87c37b86c74b77a9a2b34e4d4 records zero policies and zero non-owner direct authority. See `docs/seller-profile-public-rls-options.md`, `docs/seller-profile-public-pre-rls-audit.md`, `docs/seller-profile-public-preparation-release.md`, and `docs/seller-profile-private-boundary-pre-rls-audit.md` |
| `SellerProfilePrivate` | `RLS_LIVE_FORCE` | Seller public-private split | Private provider, ship-from, package, workflow, staff/cron and analytics state; fixed application and service operations only | Policyless ENABLE is live from exact main `faed352bf0baa5bff8727539bdaec36eb18370ac`, CI `38813143503`, and protected run `38825901687`. Separate FORCE migration `20261015120000_force_seller_profile_private_rls` is live from exact main `994fc18da95d2d896cec5baf73d3cce2227966a7` through protected run `38837514490`. The retained postflight proves the forced catalog, zero policies, zero ordinary-runtime/PUBLIC authority and global grant integrity; artifact digest is `sha256:c21270de58c8c7e925c4cd71878e7bd6a7d20f6a9183414bbcba720bb56a5bcb`. Public `SellerProfile` is separately policyless FORCE in Production through protected run `39898441606`. See `docs/seller-profile-private-boundary-pre-rls-audit.md` and `docs/seller-profile-public-rls-options.md` |
| `SellerExactMapConsentEvent` | `ALTERNATIVE_REVIEW` | Seller public-private split | Candidate-only append-only evidence of exact public-map consent grants and withdrawals; owner actions and database triggers write it | The isolated candidate creates this table with zero ordinary-runtime, staff-read or `PUBLIC` direct authority, no foreign keys so evidence survives account deletion, a database-owner immutable trigger, and fixed owner/trigger writers only. The consent text hash and coordinate hash bind each event to the wording and point reviewed. It is not merged or live. Before release, retain the full-chain ACL/immutability proof and decide whether policyless ENABLE plus FORCE adds material defense beyond the reviewed zero-direct alternative. |
| `SellerFaq` | `ACTIVATION_CANDIDATE` | Seller public-private split | Public shop content embedded in the bounded public profile, with seller-owned writes, owner export and claim-bound deletion | The 2026-10-29 domain audit selected zero direct table access with purpose-bound operations. The preparation candidate converts all four direct callers to actor-bound create/remove/export and claim-bound deletion while retaining the viewer-aware public profile and owner editor projections. The combined activation candidate applies policyless ENABLE plus FORCE, revokes all non-owner table authority, retains only the bounded functions, and includes a database-first rollback to predecessor CRUD. The complete PostgreSQL 17 proof covers Unicode bounds, replay, concurrent twentieth-row creation, cross-owner denial, projections, export, deletion isolation, final direct denial and rollback. The 2026-11-10 independent diff review closed all security surfaces with no reportable finding. Production is unchanged; preparation release, compatible deployment at or after `47cec35f29d3bdea3376e10a52659f6587ca7af5`, exact-head CI, predecessor drain and explicit activation approval remain gates. See `docs/seller-faq-pre-rls-audit.md` and `docs/seller-faq-rls-options.md`. |
| `FoundingMakerGrant` | `ALTERNATIVE_CANDIDATE` | Service and allocation ledgers | System allocation and badge state; allocation job, staff and public badge consumers | Candidate keeps runtime SELECT for bounded repair scans and revokes direct INSERT/UPDATE/DELETE; allocation stays behind the fixed security-definer function. PostgreSQL 17 full-chain proof, independent review and protected release remain required. See `docs/service-reference-least-privilege-audit.md`. |
| `Listing` | `BLOCKED_DESIGN` | Catalog public-private split | Public inventory mixed with drafts, private reservations and review state; public, seller, reserved buyer, staff and cron | Model visibility states, participant access and private moderation fields before base-table RLS |
| `Photo` | `BLOCKED_DESIGN` | Catalog public-private split | Listing media; public readers, listing owner and cleanup jobs | Parent listing visibility and seller ownership policy with cleanup path |
| `Favorite` | `ACTIVATION_CANDIDATE` | Aggregate and fanout | Owner save history plus cross-user ranking and seller analytics | The 2026-10-28 audit selected the maintained raw-count projection from Option B while preserving the stricter quality-score eligibility aggregate. Compatible preparation adds `Listing.favoriteCount`, exact backfill/maintenance, a non-owner projection-write guard and eight bounded operations; converts every direct read, write, count, order, export and cleanup caller; forbids row UPDATE; blocks new saves across reciprocal blocks without destroying earlier saves; and keeps RLS plus predecessor table grants unchanged. The isolated combined ENABLE/FORCE candidate grants direct owner SELECT/DELETE only; guarded add remains the sole runtime insert path and direct UPDATE stays denied. The full 438-migration PostgreSQL 17 proof covers predecessor-gap reproduction, prepared races, direct count-forgery denial, final runtime/no-context/cross-user isolation, User/Listing cascades under FORCE, exact count reconciliation, database-first rollback and reactivation. Production remains unchanged; preparation/app release, skew drain, current-main workflow integration, exact-head review and explicit activation approval remain gates. See `docs/favorite-pre-rls-audit.md` and `docs/favorite-rls-options.md`. |
| `Review` | `BLOCKED_DESIGN` | Review and UGC | Public review, reviewer content, seller reply and staff moderation | Actor-specific read and write rules that preserve public approved content and moderation |
| `Conversation` | `RLS_LIVE_FORCE` | Conversation and message | Private participant thread state; two participants, exact reported-staff exception and deletion flows | ENABLE plus FORCE, one participant/reported-staff SELECT policy, SELECT-only runtime grant and fixed write authority are live. Retain protected run `30207825683`, actual pooled-runtime postflight and `docs/rls-conversation-message-plan.md` |
| `Message` | `RLS_LIVE_FORCE` | Conversation and message | Private message bodies and attachment references; sender, recipient, exact reported-staff exception and structured service messages. Legacy ordinary attachment bytes remain public bearer-link objects outside PostgreSQL; new public sends are disabled | ENABLE plus FORCE, one parent-derived SELECT policy, SELECT-only runtime grant and fixed write authority are live with the Conversation release and retained pooled-runtime proof. CM-A20 separately requires private object storage, participant-authorized reads and legacy-object classification before claiming byte confidentiality |
| `MessageAttachment` | `PREPARATION_CANDIDATE` | Ordinary private message images | Private one-to-one child with lifecycle reference, not duplicated object key; participant and exact reported/PIN staff reads, account-deletion cleanup | Isolated additive candidate starts policyless ENABLE plus FORCE with zero direct runtime/staff/deletion/PUBLIC authority. Three bounded operations reuse accepted Message and DirectUpload locks/lifecycle. Not migrated or enabled. Current audit/go-no-go and provider, PostgreSQL 17, CI and legacy gates are recorded in `docs/conversation-message-pre-rls-audit.md` under the 2026-12-08 supplement. |
| `ReviewPhoto` | `BLOCKED_DESIGN` | Review and UGC | Review media; public readers, reviewer and moderation cleanup | Parent review visibility and author-control policy |
| `ReviewVote` | `ACTIVATION_CANDIDATE` | Review and UGC | Private user vote history plus a public cached helpful-count projection | The A2 preparation is live: it converts toggle/export/deletion, repairs drift, enforces `value = 1`, adds the owner-leading index and insert/update/delete compatibility guards, and passed the complete PostgreSQL 17 chain plus mixed predecessor/new-operation and parent-Review-deletion serialization without changing RLS or predecessor grants. Fixed callers use canonical `User -> Review -> ReviewVote` locking; the delete-lock guard makes a predecessor child-first delete fail fast with `55P03` behind parent deletion instead of deadlocking. The isolated activation candidate retains that guard, adds owner-only `SELECT`, revokes direct runtime mutations, installs post-drain hard-delete count maintenance, and covers cross-owner denial, hard User/Review cascades, exact rollback to predecessor CRUD, predecessor concurrency after rollback and clean reactivation. Exact-head full-chain PostgreSQL 17 CI, protected release binding and final Production postflight remain gates. See `docs/review-vote-rls-options.md` and `docs/review-vote-pre-rls-audit.md`. |
| `Order` | `RLS_LIVE_FORCE` | Order, payment and shipping | Buyer PII, addresses, provider IDs, fulfillment and refunds; buyer, durable Order seller, staff, Stripe, Shippo and jobs | Policyless ENABLE and FORCE are live with zero direct runtime/PUBLIC table or column authority. Accepted fixed operations cover participant reads, checkout, fulfillment, refunds, labels, staff actions, account deletion and service lifecycles. The activation sequence is recorded by `20260927090000_enable_order_rls` and `20260929160000_force_order_rls`; see `docs/order-core-pre-rls-audit.md`, `docs/order-release-readiness-20260908.md`, and `docs/order-authenticated-route-smoke-plan-20260902.md`. |
| `OrderShippingRateQuote` | `RLS_LIVE_FORCE` | Order, payment and shipping | Shipping quote snapshots; buyer, relevant seller, Shippo and cleanup jobs | Policyless ENABLE and FORCE are live with zero direct runtime/PUBLIC table or column authority through `20261001050000_enable_order_shipping_rate_quote_rls` and `20261001060000_force_order_shipping_rate_quote_rls`. Quote access remains limited to the reviewed parent-bound and service operations. |
| `OrderDisputeRecovery` | `RLS_LIVE_FORCE` | Order Stripe-dispute provider recovery | Private generation-fenced transfer-reversal and restoration state; signed Stripe events and the isolated recovery worker only | Created policyless ENABLE plus FORCE with zero direct runtime/PUBLIC table authority in `20260930040000_prepare_order_dispute_recovery`; only the reviewed source-validating recovery operations retain access. |
| `OrderSellerPayout` | `PREPARATION_CANDIDATE` | Delivery-gated seller payouts | Private oldest-first payable projection created only after delivery/pickup; isolated payout worker and count-only operations | Source candidate `20261202010000_prepare_order_seller_payout_ledger` creates policyless ENABLE plus FORCE with zero direct runtime/PUBLIC table authority, same-transaction fulfillment eligibility, generation fencing and hold rechecks. It is not merged, deployed or live. Provider payout creation, signed lifecycle convergence, live manual-schedule evidence and separate Production migration authority remain required. See `docs/launch-money-lifecycle-design-20261202.md`. |
| `OrderSellerPayoutAttempt` | `PREPARATION_CANDIDATE` | Delivery-gated seller payouts | Retained provider-attempt history with connected account, idempotency scope, amount and lifecycle state; isolated payout worker only | Created with the same source-only private ledger candidate as `OrderSellerPayout`. Rows have no direct runtime/PUBLIC authority and each Order generation is unique. The current candidate exposes claim/finalize preparation only; no Stripe payout API caller or signed-event application is enabled. See `docs/launch-money-lifecycle-design-20261202.md`. |
| `OrderPaymentEvent` | `RLS_LIVE_FORCE` | Order, payment and shipping | Append-only payment/refund/dispute service evidence; signed Stripe, seller/staff refund authorities, bounded buyer/seller/staff projections and aggregate jobs | Dedicated audit pins a 26-file historical baseline and 25-file current source matcher and selects policyless ENABLE then FORCE with zero direct table authority. The compatible production stack now covers launch-safe full-refund semantics, canonical dispute consumers, refund-only export projections, UTC generation-fenced claims, restart-safe blocked-checkout handoff, atomic record/finalize plus participant delivery, two source-bound signed refund/dispute operations, evidence-bound ambiguous provider reconciliation, database-derived first-write recovery if the original seller becomes banned/deleted, and atomic staff Case finalization with durable buyer/seller Notification plus email-outbox reservation. Recovery reuses exact source-validating functions and adds no caller-controlled target or generic runtime operation. Exact main `8f4cf2df34a9f700adebc910107ac2dbb878054a`, CI `32792800761`, inspection `32793276224` and guarded run `32793394895` applied all five migrations and proved RLS remains off with predecessor CRUD retained. Exact main `5d3b402317084d9d2af6b8bdf52300a800eda0d8`, CI `32795444295`, and its actual pooled-runtime postflight accepted the prepared catalog and boundaries without mutation. Exact main `a09827e0a641ec2f7e228520661cd7e74625bb0d` is deployed as `dpl_8FMq11zfZT166Dve7Vf6sTJTXFzX`; blocked-checkout delivery and transfer-binding compatibility are live while RLS remains off. The first genuine paid automatic proof exposed a destination-transfer visibility race and was not accepted. Its exact 541-cent refund and 475-cent transfer were reconciled once, all temporary fixtures were removed, and sanitized evidence at SHA-256 `d3a6ab9a109de1d607920e72ec92ba8811c3971104f079cde7e8525c504ba4f7` explicitly records `automaticProductionProofPassed=false`. Guarded run `33176428000` applied the exact signed-refund omitted-identity successor; its original final scope failed only on obsolete predecessor-body proof composition. PR #303 merged as exact main `4ea201c411afd5e065200f81dbbf18d9dd5044d1` with CI `33190374131`; restart-safe run `33194758799` skipped migration replay and passed status, the global audit and corrected final scope. The distinct pooled-runtime postflight passed with sanitized evidence SHA-256 `7849c8383164ae46d94bd8522710c8dbfdd1037da1e23281db1c3ef3e5b9e477`, so signed-refund compatibility is accepted with RLS off and predecessor CRUD retained. The first genuine signed-dispute delivery then failed closed before side effects because the predecessor admitted synthetic `dp_` identifiers while Stripe uses canonical `du_`; the exact journal is preserved, success evidence is absent, and the isolated byte-pinned correction changes only that predicate with grants and RLS posture unchanged. The signed dispute, fresh automatic blocked-checkout, seller full-refund, and staff Case full-refund proof families are now accepted. The invariant and five-function read-authority migrations are accepted in production at exact main `513053dc6f2f6fb527f85e45fe3a18a8317fa701` with main CI `33295803412`, inspection `33296114340`, guarded runs `33296358390` and `33296422900`, and a distinct successful pooled-runtime read-only postflight. The converted application is live from exact main `07eb9fc57bcec4d2fbac4d9ffc58b814ff78f5a8`, CI `33297246142`, as READY deployment `dpl_7UeENeZebXL9yL481DWrXkDpWd4R`; predecessor `dpl_2WkGbkiDdD8ySQYnCTur7ND3n2kd` remains READY and undrained. The aggregate-authority migration is now accepted in production at exact main `298088d55901c7096579766adaf9f35f1ead8085`, CI `33303933012`, aggregate-only read-only inspection `33304264914` and guarded run `33304372055`: two anti-forgery Order projections, three runtime-private helpers and two exact triggers are live with zero projection mismatches. RLS remains off and predecessor CRUD remains retained. The distinct pooled-runtime postflight, compatible application deployment and bounded authenticated aggregate/review smoke are accepted at exact main `6a74f1dd385035f2ff376d79a482ca989cf4ab02`, CI `33309431664`, and sanitized evidence SHA-256 `5ec5518ccc3b0cdfd6c3e8542d9f57f722029d7dfdda5db9f4e50d22ddb633ee`. Phase A was accepted from exact main `aec47e6a104f1fa54b6ee0e894751850d51390ec`, CI `33361381594`, migration run `33358695448` and pooled-runtime evidence SHA-256 `d4acc792856d0a3260cff9d597a27d6335650b2820536175f4f725185e7c7bfd`. FORCE is accepted from exact main `6a20981b0af68f8322b6306715fc117e0826e36e`, CI `33443669979`, guarded run `33445073482`, and pooled-runtime evidence SHA-256 `d63cea7bd6a95232790aef4ecd4b279ae837bada1bad7cb80ef6aa604671eea1`; production is policyless ENABLE plus FORCE with zero direct runtime/PUBLIC table authority and the exact 16-runtime/13-private function partition. Do not bundle quote, Order or OrderItem activation. See `docs/order-payment-event-pre-rls-audit.md`, `docs/order-payment-event-aggregate-authority.md`, `docs/order-payment-event-compatible-production-preparation.md`, `docs/order-payment-event-refund-contract.md`, `docs/order-payment-event-dispute-state.md`, `docs/order-payment-event-account-export.md`, `docs/order-payment-event-refund-claim-generation.md`, `docs/order-payment-event-refund-record-authority.md`, `docs/order-payment-event-blocked-checkout-refund-delivery.md`, `docs/order-payment-event-case-refund-delivery.md`, `docs/order-payment-event-signed-authority-design.md`, `docs/order-payment-event-signed-refund-identity.md`, `docs/order-payment-event-signed-dispute-identity.md` and `docs/order-payment-event-refund-reconciliation.md` |
| `OrderMakerFee` | `PREPARATION_CANDIDATE` | Order, payment and shipping | Stripe card and tax cost taken from the maker's transfer, one row per paid order; owner-only triggers, the maker-fee cron and an actor-bound seller read | Not applied. `20261229010000_prepare_order_maker_fee` creates the table as policyless ENABLE plus FORCE with zero direct runtime, staff or PUBLIC authority. Four fixed operations claim, save, finish and read one fee; three helpers stay owner-only. `tools/database-full-chain/scenarios/order-maker-fee.mjs` proves direct denial, refund interplay, lost replies, takeover and concurrent claims |
| `OrderRefundReconciliation` | `RLS_LIVE_FORCE` | Order, payment and shipping | Immutable private evidence for manual classification of generation-fenced ambiguous refunds; current ADMIN plus fixed service functions only | Guarded run `32793394895` created the table as policyless ENABLE plus FORCE with zero direct runtime/PUBLIC CRUD and one immutable trigger. Four source-bound runtime operations derive the active claim, constrain the 23/25-hour provider evidence window, co-commit the exact Admin audit, and let only an exact immutable reconciliation finalize a failed blocked-checkout event after its lease is cleared. A byte-sealed successor also lets the existing seller-record and Case-apply functions derive the same exact authority when the original seller became inactive before the first local commit; no reconciliation identity is caller-supplied. Exact main `5d3b402317084d9d2af6b8bdf52300a800eda0d8` passed CI `32795444295`; its distinct actual pooled-runtime postflight proved policyless ENABLE plus FORCE, zero direct runtime/PUBLIC authority, the exact 14-function ACL/body catalog and direct private-table/helper denial without mutation. Retain sanitized mode-`0600` evidence SHA-256 `ecb1ce1b1f4dd6fa2ad62e23882c16f6021be6ed42698b54a663ca11bd236f10`. See `docs/order-payment-event-refund-reconciliation.md` |
| `OrderStaffCapability` | `RLS_LIVE_FORCE` | Order isolated staff authority | Five-minute one-use actor, target and restore-payload authorization; isolated staff mint and atomic ordinary-transaction consume only | Created policyless ENABLE plus FORCE with zero runtime/PUBLIC table authority in `20260905100000_prepare_order_ban_review_authority`. The accepted boundary retains one-use actor/target/operation-bound capability mint and atomic consume behavior. |
| `SellerPayoutEvent` | `RLS_LIVE_FORCE` | Order, payment and shipping | Retained payout-failure projection; seller, separately signed Stripe service and future audited staff support | Policyless Phase A remains accepted with exact main `bf9f353ed1d94f4d32933b5d6417a75f4c0f625e`, CI `32663849012`, migration run `32667518275`, and retained pooled-runtime evidence SHA-256 `01235ef9a0922d1d1b8feb17e53bf9bbf47589ef23c927a9e5e65312cebb27de`. Exact main `0eb360b9878698f45288ac3c1649871de9a8a33c`, CI `32672008187`, and guarded run `32672434812` then applied only `20260823220000_force_seller_payout_event_rls`, converged grants, and passed migration status, the global grant/RLS audit and exact FORCE scope. Exact main `fb350c31772938ef52ef796c61bf670d9cf0750e` passed CI `32675227286`; its distinct actual pooled-runtime FORCE postflight passed all nine checks inside an engine-attested repeatable-read/read-only transaction and recorded no mutation. Retain sanitized mode-`0600` evidence SHA-256 `f2be83824cf4f8a9354ae72a5d9a12498ba1b7c24bf10f9b1c92636a3490228e`. Production is policyless ENABLE plus FORCE with zero direct runtime/PUBLIC authority and exactly three source-bound fixed operations. Do not reuse Phase-A evidence or bundle `OrderPaymentEvent`, `OrderShippingRateQuote`, `Order`, or `OrderItem`. See `docs/seller-payout-event-compatible-authority-release.md`, `docs/seller-payout-event-compatible-app-conversion.md`, `docs/seller-payout-event-linked-production-proof.md`, `docs/seller-payout-event-predecessor-drain.md`, `docs/seller-payout-event-activation-release.md`, `docs/seller-payout-event-activation-production-wiring.md` and `docs/seller-payout-event-force-release.md` |
| `SellerDeauthorizationApplication` | `RLS_LIVE_FORCE` | Order and signed Stripe lifecycle | Immutable signed terminal-account closure replay evidence; fixed Stripe service operation only | Created policyless ENABLE plus FORCE with zero runtime/PUBLIC table authority in `20260905120000_prepare_order_seller_deauthorization_authority`. The retained fixed operation accepts only the reviewed signed terminal-account event family and preserves immutable replay evidence. |
| `OrderItem` | `RLS_LIVE_FORCE` | Order, payment and shipping | Purchased items and immutable checkout snapshots; buyer, durable Order seller, staff and provider workflows | Policyless ENABLE and FORCE are live with zero direct runtime/PUBLIC table or column authority through `20261001030000_enable_order_item_rls` and `20261001040000_force_order_item_rls`. Access remains parent-bound through the accepted Order-family operations; see `docs/order-item-pre-rls-audit.md` and `docs/order-item-force-release-plan.md`. |
| `Cart` | `RLS_LIVE_FORCE` | Cart and cart item | Direct user-owned cart; owner, checkout, webhook and deletion | Owner policies use transaction-local `app.user_id`. Production retains owner SELECT/INSERT/DELETE and column-level UPDATE on `updatedAt` only, with cross-user service work confined to existing checkout authorities or the two fixed listing-cleanup functions. Migration `20261023080000_activate_cart_cart_item_rls` combines ENABLE plus FORCE with `CartItem`; protected run `40098629729` applied it and restart-safe run `40106017717` verified the exact active posture, narrow grants, no pending migrations and no production change. See `docs/cart-cartitem-rls-release.md`. |
| `CartItem` | `RLS_LIVE_FORCE` | Cart and cart item | Items owned through parent cart; owner, checkout, webhook and listing cleanup | Parent-derived owner policies permit SELECT/INSERT/DELETE and column-level UPDATE only for quantity, price snapshot/version and selected variant IDs. Admin listing removal and owner listing deletion use separate actor-checked functions; checkout and webhook paths retain their reviewed security-definer authorities. Migration `20261023080000_activate_cart_cart_item_rls` is active with FORCE; restart-safe protected run `40106017717` verified the catalog, grants, functions, constraints and zero pending migrations without changing production. |
| `CheckoutStockReservation` | `RLS_LIVE_FORCE` | Order, payment and shipping | Reservation payload and buyer or seller identifiers; checkout, Stripe and expiry repair | Policyless ENABLE plus FORCE, zero policies, zero direct runtime/PUBLIC table or column authority, and the exact 16-runtime/9-private fixed-operation partition are live. Exact main `7c033eac8b18f2c7b6837dc8caafa5d3eda47f76`, CI `31911640477`, guarded migration run `31912265711`, and the separate pooled-runtime FORCE postflight are accepted. FORCE evidence SHA-256 is `4534d58c6a7872d7fae6169e12db56aa62414a16a5e71cad3f4e163c83752d51`. Retain `docs/checkout-stock-reservation-activation-plan.md`, `docs/checkout-stock-reservation-activation-release.md`, `docs/checkout-stock-reservation-activation-production-wiring.md`, `docs/checkout-stock-reservation-force-release.md`, and `docs/checkout-stock-reservation-force-production-wiring.md` |
| `ListingVariantGroup` | `BLOCKED_DESIGN` | Catalog public-private split | Public listing options with seller writes | Parent listing visibility and ownership policy |
| `ListingVariantOption` | `BLOCKED_DESIGN` | Catalog public-private split | Public option price and stock data with seller writes | Parent group and listing visibility plus ownership policy |
| `SiteConfig` | `ALTERNATIVE_CANDIDATE` | Reference and configuration | Singleton operational configuration; public-runtime readers and staff or deployment writers | Candidate narrows runtime to SELECT only; migration/operator ownership remains the mutation path. PostgreSQL 17 full-chain proof, independent review and protected release remain required. See `docs/service-reference-least-privilege-audit.md`. |
| `Case` | `RLS_LIVE_FORCE` | Case and case message | Dispute narrative, status and refund identifiers; buyer, seller, staff, cron and Stripe | Policyless ENABLE plus FORCE, zero policies, zero direct runtime table/column authority and the exact fixed-operation partition are live. Exact main `9e5d87f4c5b4a529bc84c6c2cf077778fe553186`, CI `30951067980`, migration run `30953378226`, and the separate pooled-runtime read-only postflight are accepted |
| `CaseResolutionClaim` | `RLS_LIVE_FORCE` | Case resolution service ledger | Private staff/provider handshake, refund intent, local payment evidence and reconciliation state; no ordinary participant table access | Created policyless ENABLE plus FORCE with zero runtime/PUBLIC table authority in `20260729024500_prepare_case_resolution_claim_schema`. Reviewed source-validating fixed operations own claim preparation, provider recording, reconciliation and finalization. |
| `CaseStripeDisputeApplication` | `RLS_LIVE_FORCE` | Case Stripe-dispute service ledger | Immutable exact payment-event-to-Case replay authority; no ordinary participant table access | Created policyless ENABLE plus FORCE with zero runtime/PUBLIC table authority in `20260729043000_prepare_case_stripe_dispute_authority`; only the exact signed payment-event application operation retains access. |
| `CaseSellerRefundApplication` | `RLS_LIVE_FORCE` | Case seller-refund service ledger | Immutable exact local-refund-event-to-Case replay authority; no ordinary participant table access | Created policyless ENABLE plus FORCE with zero runtime/PUBLIC table authority in `20260729044000_prepare_case_seller_refund_authority`; only the exact local refund application operation retains access. |
| `CaseOpenApplication` | `RLS_LIVE_FORCE` | Case buyer-open service ledger | Immutable exact Order-to-Case opening replay authority; no ordinary participant table access | Created policyless ENABLE plus FORCE with zero runtime/PUBLIC table authority in `20260729051000_prepare_case_open_authority`; only the exact buyer-open application operation retains access. |
| `CaseMessage` | `RLS_LIVE_FORCE` | Case and case message | Private dispute discussion; buyer, seller and staff | Policyless ENABLE plus FORCE and zero direct runtime table/column authority are live with parent-bound fixed reads/writes, invariant triggers and pooled-runtime denial proof in the accepted Case-family release |
| `CaseMessageAttachment` | `RLS_LIVE_FORCE` | Case and case message | Private dispute image evidence; inherits exact parent Case visibility | Policyless ENABLE plus FORCE and zero direct runtime table/column authority are live with the Case family. Case evidence stays disabled; signed-read promotion and cleanup scheduling remain separate operational releases rather than RLS gaps |
| `SavedSearch` | `RLS_LIVE_PHASE_B` | Bucket A SavedSearch | Direct user-owned search criteria; owner and bounded canary | Phase B FORCE is live; retain exact policies, grants, canary, rollback, and maintenance proof |
| `StockNotification` | `ACTIVATION_CANDIDATE` | Stock notification | Private subscriber-owned relationship with seller-only aggregates, listing-wide fanout and cross-owner cleanup | The 2026-10-26 audit selected Option A2: owner SELECT/DELETE policies, no direct INSERT/UPDATE, a race-safe fixed subscribe operation, and bounded functions for seller aggregates, restock candidates, listing cleanup and Block cleanup. The additive compatible application and preparation source fix C-759, C-708 and self-subscription and centralize all direct callers. The separate activation candidate combines ENABLE plus FORCE, keeps only owner SELECT/DELETE table authority, and passed the complete 437-migration PostgreSQL 17 chain with exact catalog inspection, cross-user/no-context denial, direct INSERT/UPDATE denial, User/Listing cascades, provisioning replay, executed database-first rollback, predecessor CRUD, and exact reactivation. Production remains unchanged: apply the preparation, deploy and drain the compatible app, independently review and merge the activation, then obtain Drew's exact-run approval. See `docs/stock-notification-rls-options.md` and `docs/stock-notification-pre-rls-audit.md`. |
| `MakerVerification` | `COMPATIBLE_CANDIDATE` | Verification | Private seller application evidence, staff review attribution and Guild lifecycle state; applicant, isolated staff and source-bound services | The Option B candidate converts all eight direct app operations, restores handmade/post-sanitization parity, atomically applies Member/Master and deletion/export operations, adds exact counts plus stable keyset paging for all five staff cohorts and an independent featured cohort, and serializes staff/cron transitions through one canonical lock order. The complete PostgreSQL 17 proof covers primary behavior, ACLs, 55-row pagination and both owner/staff and owner/cron winner orders without changing RLS or predecessor grants. Activation still needs every retained staff/service transition, the full denial/bounds matrix, direct-table denial and rollback proof. No Production authorization. See `docs/maker-verification-pre-rls-audit.md` and `docs/maker-verification-rls-options.md`. |
| `BlogPost` | `BLOCKED_DESIGN` | Blog public-private split | Public posts mixed with drafts and staff or seller authoring | Public published view plus author and staff controls for draft, publish and archive states |
| `BlogComment` | `BLOCKED_DESIGN` | Blog public-private split | Public approved comments mixed with pending moderation; author, public and staff | Approved-public read path plus author create and staff moderation policy |
| `NewsletterSubscriber` | `ALTERNATIVE_REVIEW` | Newsletter service | Subscriber email and confirmation token state; anonymous signup, email service and staff | Narrow subscribe and confirm RPC or service role; no ordinary broad reads of subscriber rows |
| `EmailSuppression` | `ALTERNATIVE_REVIEW` | Email service ledgers | Suppressed email addresses and delivery context; Resend webhook, mail sender and staff | Dedicated service access with ordinary user runtime denied and audited support lookup |
| `ResendWebhookEvent` | `ALTERNATIVE_REVIEW` | Provider event ledgers | Webhook idempotency and errors; Resend handler and operations | Service-only grants or narrow RPCs with no ordinary request reads |
| `ClerkWebhookEvent` | `RLS_LIVE_FORCE` | Provider event ledgers | Identity webhook idempotency and errors; Clerk handler and operations | Policyless FORCE is accepted from exact main `311fc18835ccdfac87b64b5c60584b2de3f85b49`, exact-head CI `38379489904`, merged-main CI `38383903381`, force-compatible inspection `38387534568`, and guarded run `38387919313`. The accepted catalog has RLS enabled and forced, zero policies, zero runtime/PUBLIC table or column authority, and five reviewed security-definer operations. See `docs/clerk-webhook-event-rls-audit.md`. |
| `CronRun` | `ALTERNATIVE_REVIEW` | Cron and operations ledgers | Job status and bounded result metadata; cron workers and operations | Cron service role or narrow job RPCs plus read-only ops visibility |
| `DirectUpload` | `RLS_LIVE_FORCE` | Direct upload | User-owned upload claim state with cleanup jobs; the compatible private-object schema can also retain non-public Case/Message keys | Policyless ENABLE plus FORCE, zero runtime/cleanup table CRUD, the 35-function partition, exact migration status and owner proof are live in recovery run `30877508811`. Exact-main pooled-runtime and protected cleanup-role postflights passed read-only in run `30924905247` |
| `DirectUploadReference` | `RLS_LIVE_FORCE` | Direct upload service ledger | Normalized shared-public and exclusive-private durable references; ordinary application SQL has no legitimate table-level access | Policyless ENABLE plus FORCE with zero runtime/PUBLIC/cleanup table grants is live and accepted with DirectUpload. Pooled-runtime and cleanup-role acceptance passed read-only; cleanup scheduling and private Case evidence remain separate releases |
| `SystemAuditLog` | `ALTERNATIVE_CANDIDATE` | Audit ledgers | Cross-system action evidence; provider, cron, staff and operations | Candidate keeps runtime SELECT/INSERT for exact receipt replay and append-only writers while revoking UPDATE/DELETE. PostgreSQL 17 full-chain proof, independent review and protected release remain required. See `docs/service-reference-least-privilege-audit.md`. |
| `EmailFailureCount` | `ALTERNATIVE_REVIEW` | Email service ledgers | Obsolete predecessor counters keyed by email; no writer remains after the C-715 candidate | Apply the reviewed C-715 cleanup, preserve bounded compatibility export/deletion behavior, then retire the empty table instead of adding RLS |
| `EmailOutbox` | `ALTERNATIVE_REVIEW` | Email service ledgers | Recipient PII and rendered email content; producers, sender cron and operations | Dedicated producer and worker operations, least-privilege reads and retention proof |
| `AccountDeletionSideEffect` | `RLS_LIVE_FORCE` | Account lifecycle service | Deletion payloads and retry state; account deletion, worker and operations | ENABLE run `38317962552` and pooled worker/application proof preceded exact-main `7510a371adfb02a82727f4acb00ee36d8ce11386`, CI `38334674654`, force-compatible inspection `38337628141`, and guarded FORCE run `38338019810`. The accepted catalog has RLS enabled and forced, one exact worker policy, dedicated worker CRUD, zero ordinary-runtime/PUBLIC table or column authority, and all twelve reviewed functions. |
| `SupportRequest` | `RLS_LIVE_FORCE` | Support | Private requester contact details, free-text support/legal requests, delivery evidence and staff closure evidence; anonymous intake, account owner export, PIN-verified staff and bounded services | Nine purpose-bound operations are live from protected preparation run `39933538640`, and all source consumers use the compatible application boundary. Policyless ENABLE was applied by run `39961147411`. C-1150 correction `20261023050000_correct_support_request_email_reuse_privacy` was applied by run `40057039732`, preserving stable-user-first ownership and conflict-filtered historical-email fallback. FORCE migration `20261023060000_force_support_request_rls` was applied by protected run `40070613144`; Production has zero policies, zero runtime, staff, or PUBLIC table/column authority, and the same owner-owned fixed-operation catalog. See `docs/support-request-rls-options.md`, `docs/support-request-pre-rls-audit.md`, and `docs/private-table-enable-release.md`. |
| `StripeWebhookEvent` | `RLS_LIVE_FORCE` | Provider event ledgers | Six source-pinned fixed lease/maintenance functions; direct ordinary source removed | Policyless ENABLE plus FORCE, zero policies, zero runtime/PUBLIC table or column authority, and exactly six fixed functions are live. Exact main `ea19fa0ace85dd61868667022c45afb3cf3218fa`, CI `31716577153`, and guarded migration run `31717354633` applied only `20260810172000_force_stripe_webhook_event_rls`; migration status, global grant/RLS audit and FORCE-only ledger proof passed with zero reservation-successor rows. After the accepted credential recovery sealed at `7bf07801152962eca4d3e5e3a0cfe9cb5b88ba89`, the final exact pooled-runtime postflight passed read-only with `productionChangedByPostflight=false`. Retain `docs/database-credential-exposure-recovery-20260813.md`. Connect v2 signed delivery and live-mode provider proof remain mandatory launch gates, not database-authority gaps |
| `SellerMetrics` | `BLOCKED_DESIGN` | Seller analytics | Seller performance and sales totals; seller, staff, guild logic and jobs | Separate seller-private metrics from any public eligibility projection; service-only calculation writes |
| `SellerRatingSummary` | `ALTERNATIVE_REVIEW` | Public aggregate projections | Derived public rating summary; public readers and calculation jobs | Read-only ordinary runtime plus service-only refresh and integrity proof |
| `SiteMetricsSnapshot` | `ALTERNATIVE_CANDIDATE` | Public aggregate projections | Derived site metrics; public readers and calculation jobs | Candidate keeps SELECT/INSERT/UPDATE for the shared-runtime singleton refresh and revokes DELETE. A dedicated metrics identity is deferred; PostgreSQL 17 full-chain proof and protected release remain required. See `docs/service-reference-least-privilege-audit.md`. |
| `Notification` | `RLS_LIVE_PHASE_B` | Bucket B Notification | Direct user-owned reads and mark-read updates with cross-user and system creation | `ENABLE` plus `FORCE`, two policies, narrow runtime grants, production catalog/direct-denial proof, and authenticated route postflight are live and retained. Preserve the policy, RPC, and grant contract; retain protected backup `br-hidden-tree-aa337i8v` through the rollback window |
| `ListingViewDaily` | `BLOCKED_DESIGN` | Seller analytics | Seller-private listing analytics with public event ingestion and aggregation jobs | Seller-through-profile reads plus service-only counter writes and hot-path plan review |
| `SellerProfileViewDaily` | `BLOCKED_DESIGN` | Seller analytics | Seller-private profile analytics with public event ingestion and aggregation jobs | Seller ownership reads plus service-only counter writes and hot-path plan review |
| `Follow` | `COMPATIBLE_CANDIDATE` | Aggregate and fanout | Owner relationship plus public follower counts and cross-user fanout | The 2026-10-28 audit selected Option B: zero ordinary runtime table authority after activation, retaining the reviewed create/delete, owner history/export, broadcast and block-cleanup operations. The dependent compatible candidate converts all nine direct callers, replaces the generic seller-id fanout with an exact listing/blog-source projection, and adds five bounded operations for public batch state, owner target IDs, raw owner count, seller-owner incoming count and deletion-claim cleanup. It keeps RLS off and predecessor CRUD intact. The full-chain PostgreSQL 16 and 17 proofs preserve predecessor direct access, exact-source fanout, raw-count and unavailable-shop behavior, actor isolation, function ownership/ACLs and exact account-deletion cleanup. Favorite preparation must release first. Separate activation still requires direct denial, race/cascade, rollback and deployment-skew proofs. See `docs/follow-pre-rls-audit.md` and `docs/follow-rls-options.md`. |
| `SavedBlogPost` | `RLS_LIVE_FORCE` | Saved blog post | Owner-only saved state, with public-blog eligibility checked atomically when a save is created | Combined ENABLE plus FORCE migration `20261023070000_activate_saved_blog_post_rls` is live from exact main `5b48f9dc5f67ec002e16929f40b09be7055f9be6` through protected run `40087080209`. Production retains owner SELECT, INSERT and DELETE only, no UPDATE authority, exactly three owner policies, and the runtime-private insert guard for active owners and currently public/orderable posts. The release completed its exact-deployment, predecessor-drain, current-schema PostgreSQL behavior, concurrency, rollback, source-seal, catalog and postflight checks. |
| `SellerBroadcast` | `BLOCKED_DESIGN` | Aggregate and fanout | Seller-authored broadcast and recipient fanout metadata | Seller ownership, follower fanout service path and recipient visibility decision |
| `CommissionRequest` | `BLOCKED_DESIGN` | Commission | Buyer request and location or reference media mixed with seller discovery | Public discovery projection, buyer ownership, location privacy and lifecycle states |
| `CommissionInterest` | `BLOCKED_DESIGN` | Commission | Seller interest connected to buyer request and optional conversation | Buyer and interested-seller participant rules plus conversation and fanout side effects |
| `Metro` | `ALTERNATIVE_CANDIDATE` | Reference and configuration | Public geographic reference data; public readers and administrative loaders | Candidate keeps SELECT/INSERT/UPDATE for public-locality auto-creation and revokes DELETE. A dedicated loader identity is deferred; PostgreSQL 17 full-chain proof and protected release remain required. See `docs/service-reference-least-privilege-audit.md`. |
| `AdminAuditLog` | `ACTIVATION_CANDIDATE` | Admin security | Sensitive action, undo and privacy-redaction evidence; staff, ordinary-user, automated and fixed domain writers | The 2026-11-02 domain audit rejects a broad actor/staff policy because `adminId` is not an ownership boundary. Option B is selected: policyless ENABLE plus FORCE with zero direct runtime/staff/PUBLIC authority, retained exact domain functions, isolated-staff bounded reads and source-bound actor, undo, ban-repair and account-deletion operations. Preparation PR #772 is accepted on exact main `fb79cd52f8dbc533d9b3b02d2c35e047024b0bda`: every direct application consumer is converted, 16 bounded operations plus a private insert fence are installed, RLS remains off, and predecessor CRUD remains intact. The separately restacked activation candidate seals the exact prepared and retained function catalog plus the two later Listing staff successors when present, 12 columns, two constraints, seven indexes and trigger, and revokes runtime, staff, account-deletion and PUBLIC direct table authority. Focused local tests cover current/legacy redaction payloads, private already-redacted retry plans, atomic plan/anonymization commit, SHA source binding, stale-source refusal, parallel normal writers, both insert/deletion orders, undo races, historical isolation replay and 100,000-row plans. Activation-source exact-head CI and review, a compatible deployment and predecessor drain, Production inventory, and separate explicit Production action authorization remain gates. Production is unchanged; database activation is unauthorized. See `docs/admin-audit-log-pre-rls-audit.md` and `docs/admin-audit-log-rls-options.md`. |
| `Block` | `ACTIVATION_CANDIDATE` | Safety relationship | Bidirectional enforcement with asymmetric disclosure, account management, deletion retention and cross-domain service filters | Option B zero-direct fixed operations is accepted. Preparation removes direct application Block ORM access through five actor-bound operations, makes Block/Follow/StockNotification cleanup atomic, and converts the two source-pinned messaging projections to fixed ownership. The combined activation candidate applies policyless ENABLE plus FORCE, zero direct non-owner table authority, direct-denial/race proofs and a database-first rollback to predecessor CRUD. The 2026-11-10 independent diff review closed actor binding, asymmetric disclosure, cleanup serialization and release safety with no reportable security finding. Production is unchanged; preparation release, compatible deployment at or after `47cec35f29d3bdea3376e10a52659f6587ca7af5`, exact-head CI, predecessor drain and explicit activation approval remain gates. See `docs/block-pre-rls-audit.md` and `docs/block-rls-options.md`. |
| `UserReport` | `ACTIVATION_CANDIDATE` | Trust and safety | Asymmetric reporter/reported exports, private narrative, staff queue/resolution, account deletion retention, notification and reported-thread service checks | Option B zero-direct fixed operations is accepted. Preparation adds a private staff-note column and eight bounded owner/staff/deletion operations while leaving RLS off and predecessor table CRUD intact. The combined activation candidate applies policyless ENABLE plus FORCE and zero direct runtime/staff table authority while retaining dedicated staff-role functions. The 2026-11-10 independent diff review found and fixed the last adjacent direct consumer in the admin sidebar, then closed participant export, active-staff isolation, target attribution, deletion claims, final direct denial and rollback with no reportable security finding. Production is unchanged; preparation release, compatible deployment at or after `47cec35f29d3bdea3376e10a52659f6587ca7af5`, exact-head CI, predecessor drain and explicit activation approval remain gates. See `docs/user-report-pre-rls-audit.md` and `docs/user-report-rls-options.md`. |

The dated `OrderPaymentEvent` updates below are the authoritative current gate
state and supersede earlier inline chronology in its matrix summary.

> **OrderPaymentEvent superseding gate update (2026-08-30):** aggregate
> authority is accepted through the actual pooled production runtime and its
> compatible application is live. PR #343
> exact head `9db58d87d45799e933e9b343f6d51f629a32e0d8` merged as exact main
> `87d01c692d0134be5b628076551f7d0e05ef2873`; exact-main CI
> `33306115759` passed. The engine-enforced repeatable-read/read-only postflight
> bound to inspection `33304264914` and migration run `33304372055` re-proved
> the five read functions, two projections, two triggers, three private helper
> denials and ordinary pooled-runtime identity without exporting rows or
> counts. Retain sanitized mode-0600 evidence SHA-256
> `903e4816c95437000337d870c62b312e7659e4e9a443881360f65194bf2d032f`.
> Exact main `4908bc7f377f5950da8de6b3398049d65a5fdfcb`, CI `33307107247`,
> and production deployment `dpl_UiZckAkuj8CSyLPBeQBUHF5Fq1Dj` are now
> accepted: Vercel reports the exact source SHA and `READY` state, all four
> canonical aliases point to it, both canonical health routes pass, and
> predecessor `dpl_7UeENeZebXL9yL481DWrXkDpWd4R` remains `READY` and
> undrained.
> PR #345 exact head `a111e4b30609b60db99765f3a41bd255f333c2f0`
> merged as exact main `6a74f1dd385035f2ff376d79a482ca989cf4ab02`;
> exact-main CI `33309431664` passed. The bounded authenticated smoke
> re-attested the exact deployment and predecessor, proved unauthenticated
> review denial, rendered `/account` with status 200 and reached the converted
> locked review-eligibility query, which returned the expected delivered-order
> 403 for a fresh nonexistent listing. It created zero database, payment,
> provider or review fixtures; revoked its one canary session; reset only exact
> transient review/account-cache state; and removed its restart journal. Retain
> sanitized mode-`0600` evidence SHA-256
> `5ec5518ccc3b0cdfd6c3e8542d9f57f722029d7dfdda5db9f4e50d22ddb633ee`.
> `OrderPaymentEvent` RLS remains off and predecessor CRUD remains retained.
> The current gate is conversion and proof of the remaining transition,
> webhook and local-evidence access paths. Predecessor drain,
> policyless ENABLE and FORCE remain later separate releases.

> **OrderPaymentEvent transition-authority acceptance (2026-08-30):** exact
> main `720f99522ab273332ee6ba577ecec1c356d86bc3`, CI `33317024869`,
> aggregate inspection `33323654599` and guarded migration run `33326252495`
> are accepted. Only
> `20260830020000_prepare_order_payment_event_transition_authority` applied;
> the global audit and exact scope proof passed. The independent actual pooled
> runtime postflight passed with sanitized mode-`0600` evidence SHA-256
> `63eadf89f23a6fa729814bc7a39c0ea18a126db241bff8ba2aef725a5f5fb81b`.
> Exact main `ce7550dae6c417440230f4d596f2239393075f31`, CI `33327064035`,
> migration run `33326252495` and production deployment
> `dpl_Coyjd6rTXteBV9e4QZtZGFDaiEYc` are now accepted: Vercel reports exact
> source provenance and `READY`, all four canonical aliases resolve to the new
> deployment, and canonical health returned HTTP 200 with `{"ok":true}`.
> READY predecessor `dpl_UiZckAkuj8CSyLPBeQBUHF5Fq1Dj` remains preserved and
> undrained. PR #353 exact head
> `32814fa7d73171ff79b0d4d26584a054e8b2bb7d` passed hosted CI
> `33329293870` and merged as exact main
> `df9997795ceb3163247052cabacb6feb095918c8`; exact-main CI `33329781065`
> passed. The bounded authenticated compatibility smoke then passed with
> current/predecessor deployment identity, aliases and health re-attested;
> account rendering returned 200 and the converted authoritative review
> denial returned 403. Cleanup removed its sole session and exact Redis
> transients, no fixture was created, and sanitized mode-`0600` evidence has
> SHA-256
> `9d0eacbf1062d8f2b370655d91e1f0e817a4a44edf4456d71a31c578cb07ab11`.
> The current gate is predecessor drain, then the zero-direct-access gate,
> policyless ENABLE and separate FORCE. `OrderPaymentEvent` RLS remains off
> and predecessor CRUD remains retained; do not bundle quote, `Order` or
> `OrderItem` activation.

> **OrderPaymentEvent credential-epoch drain acceptance (2026-08-30):** PR #355
> exact head `35b634614f59e20a2e3b5522292ff003150d0b11` merged as exact main
> `6ce4932adaa4d6b651a2a902d8e731aaad08e259`; exact-main CI
> `33332817851` passed. The read-only preflight re-proved the complete
> credential epoch and the authorized restart-safe run removed all 11 reviewed
> superseded READY Production deployments oldest-first. Final checks proved
> zero shared-credential predecessors, preserved current deployment
> `dpl_Coyjd6rTXteBV9e4QZtZGFDaiEYc`, all four aliases and canonical health,
> then removed the restart journal. Retain 3,874-byte mode-`0600` evidence
> SHA-256
> `1596ad71479f7a9bda51b00c94b3ac27bea6adf6a5454eb34e03c35618764e5d`.
> The run changed no migration, RLS bit, grant, credential, alias or provider
> configuration and does not claim zero direct access. The next gate is the
> separate exact-tree zero-direct-access proof, followed by policyless ENABLE
> and separate FORCE.

> **OrderPaymentEvent zero-direct-access acceptance (2026-08-30):** the
> repository-wide verifier scans all 738 tracked JavaScript/TypeScript source
> files and pins exactly seven fixed-authority consumers, 12 reference files
> and five fixed database operations. Exact main
> `d7bba0ef2a96ea13163e844979107b4bf2779f62` and CI `33336651230`
> passed. The separate read-only production proof bound the accepted drain
> bytes, exact main/CI, current deployment, full credential-epoch inventory,
> aliases and health, then found zero direct base-table access in both deployed
> source `ce7550dae6c417440230f4d596f2239393075f31` and the operator tree.
> Retain 3,642-byte mode-`0600` evidence SHA-256
> `6298a1dc376bec73f2abcb896d54913815e155717cd004596b622b6439208590`.
> The proof changed no migration, RLS, grant or provider configuration. RLS is
> still off and predecessor CRUD remains retained. Policyless ENABLE with
> direct-grant revocation is next; FORCE remains a later separate gate. See
> `docs/order-payment-event-zero-direct-access.md`.

> **OrderPaymentEvent Phase-A candidate (2026-08-30):** the isolated,
> unmerged activation package is byte-pinned as
> `20260830030000_enable_order_payment_event_rls`. It is policyless ENABLE
> with explicit `NO FORCE`, zero row DML, zero policy/function creation,
> direct runtime/PUBLIC table-grant revocation, and retirement of the two
> unused predecessor runtime entry points. The final source-composed catalog
> is exactly 29 functions: 18 runtime-callable before activation, 16 after,
> and 13 private after. Hard review corrected a stale composed catalog and
> strengthened exact trigger and rollback ACL/function-catalog checks before
> any persistent application. Draft SHA-256
> `4d7705f8a4d8f0156a05e4f87e6c62ccc42c9e48936dc0beeaf0f333242376c6`,
> migration SHA-256
> `0566632d372524667ad80e5cf6ed76250ca13abc838b8fdce60e3cb909fb83c1`,
> migration-tree SHA-256
> `389cfab874e29921027e6661f7abd8e8286a46db8505cac589d15823c57b3adf`
> and rollback SHA-256
> `4f85a61d18e0b53faec5b9abdbd3d52f53cf176392b61a0ca908be1abd957568`
> are exact. This preparation changes no production state: the matrix row
> remains `COMPATIBLE_PREPARATION_LIVE` until guarded production Phase A and
> a distinct actual pooled-runtime postflight pass. FORCE remains separate;
> do not bundle `Order`, `OrderItem` or `OrderShippingRateQuote`. See
> `docs/order-payment-event-activation-release.md`.

> **OrderPaymentEvent superseding gate update (2026-08-26):** the
> blocked-checkout delivery compatibility migration and corrected application
> are live, and the real authenticated provider proof reached a genuine paid
> test Session. That run failed acceptance because the buyer refund succeeded
> before Stripe's destination transfer became visible to the webhook, leaving
> the exact 475-cent test transfer unreversed and the Order transfer field null.
> The failed fixture and private journal are preserved. The additive
> transfer-binding correction, separately classified test-fixture
> reconciliation and a completely fresh automatic proof now precede
> predecessor drain or `OrderPaymentEvent` ENABLE/FORCE. Manual reconciliation
> is cleanup evidence, never activation evidence. See
> `docs/order-payment-event-blocked-checkout-refund-delivery.md`.
> The correction is now byte-pinned and guarded by a dedicated exact-main/CI
> production runner plus an engine-read-only absent/exact-applied restart
> verifier. The generic migration runner conditionally isolates it while
> unapplied. Final head `a092e4a4bf1608ab1e7231633db3da36d2fbd391`
> passed exact-head CI `33046657108` and merged as exact main
> `ea12d220b9809ac113e9d79c7e8996e103d8d641`, whose CI `33088415834`
> also passed. At that checkpoint the migration remained unapplied, the
> corrected app remained undeployed, and the preserved failed-proof fixture
> remained unchanged. Guarded run `33106083900`
> subsequently applied only the transfer-binding migration; migration status
> and the global grant/RLS audit passed. Its final read-only proof exposed a
> verifier-only dollar-quote boundary-newline mismatch after all security-
> relevant catalog fields matched. Correction head `8bd52c006a8637d6bf6009eb38212154541ab91d`
> merged as exact main `9736957e0700e1c41e3319148daa63a1d8f17602`;
> exact-main CI `33108121631` and restart-safe guarded production run
> `33109482365` passed. The restart classified exactly
> `transfer-binding-compatible`, skipped migration deployment, and passed final
> migration status, the global grant/RLS audit and corrected engine-read-only
> scope proof. The migration is accepted. Deployment, preserved-fixture
> reconciliation, predecessor drain and `OrderPaymentEvent` ENABLE/FORCE remain
> separate later gates. PR #292 merged the accepted record as exact main
> `a09827e0a641ec2f7e228520661cd7e74625bb0d`; CI `33110954923` passed and
> deployment `dpl_8FMq11zfZT166Dve7Vf6sTJTXFzX` reached `READY` with exact
> source metadata, canonical aliases and healthy runtime status. The post-
> deployment engine-read-only proof remained `transfer-binding-compatible`,
> while predecessor deployment `dpl_AJanN3zfnubB39Aj14NFziHAhfeB` remains
> `READY`. Preserved-fixture reconciliation, predecessor drain and
> `OrderPaymentEvent` ENABLE/FORCE remain separate gates.
> The first authorized reconciliation invocation from exact main
> `bfcd1ce44e66e9d68e7db498901bc513ae76dc72` / CI `33113589947`
> then failed closed before reversal, cleanup or journal mutation because its
> event rediscovery assumed Clover's `charge.refunded` charge object retained
> an embedded refund list. It does not. Read-only cross-provider proof found
> one exact signed charge event, one exact refund-created event, the durable
> 541-cent refund and the unreversed 475-cent transfer. The correction binds
> charge and refund identities independently and rejects mismatch or duplicate
> events. The fixture remains unreconciled, so fresh correction CI, separately
> reviewed reconciliation, a completely fresh automatic provider proof and
> predecessor drain still precede `OrderPaymentEvent` ENABLE/FORCE.
> PR #294 merged the event correction as exact main
> `3b11d8f95f402675bed0446cf32dd2db374603bb`; CI `33117395241`
> passed. The authorized reconciliation rerun failed closed before reversal or
> cleanup because its manual-only database predicate expected the normal
> automatic-success representation. Read-only proof found the exact preserved
> shape instead: `additional_external_refund`, null signed `latestRefundId`,
> the exact preserved-local-audit review note, and private-listing `SOLD_OUT`
> with stock one. All other checks passed and the 475-cent transfer still has
> zero reversals. The narrow correction accepts only that exact historical
> shape; automatic-proof verification stays strict. A final cleanup-path audit
> also found and corrected the shared cleanup fence: normal proof cleanup still
> defaults to exact `ACTIVE`, while only manual reconciliation requires exact
> `SOLD_OUT`; every other status fails before transaction start. Reconciliation
> remains a later separately authorized boundary after fresh correction CI.
> PR #295 then merged the correction as exact main
> `350133a9e67295e09a9238df09444326442b6585`; CI `33120674371`
> passed. Its authorized reconciliation failed before checkpoint or mutation
> because the proof required a `livemode` field that Stripe's current Refund
> object does not contain. Read-only proof confirmed the exact test Refund and
> zero reversals. The isolated class-wide correction pins `object='refund'`
> plus the exact refund ID, rejects explicit live-mode drift, and retains test
> mode through the validated test credential and surrounding Session, Charge,
> Transfer and signed Events. Fresh correction CI and authorization still
> precede reconciliation.
> PR #296 merged that correction as exact main
> `c0f706e8d92087dc51da8b1fefba976bc867296b`; CI `33127595577`
> passed. Its authorized reconciliation created exactly one idempotent
> 475-cent test transfer reversal, then failed closed before cleanup/evidence
> on the same nonexistent-field assumption for `TransferReversal.livemode`.
> Read-only proof found exactly one fully bound reversal, intact application
> rows and a mode-`0600` `reversal-pending` journal. The isolated correction
> pins the real transfer-reversal object discriminator and identity; fresh CI
> and a separate restart authorization still precede cleanup.
> PR #297 merged that proof correction as exact main
> `ad2a8546e9799a25bd77ae0dfae662da6ec2823f`; CI `33132430080`
> passed. The subsequent local restart preflight correctly refused to treat
> the prior operator-bound journal as current. The isolated restart correction
> requires the exact prior commit/CI, re-verifies old and new CI, accepts only
> `reversal-pending` with no persisted reversal identity, and requires exactly
> one existing marker-bound reversal before atomically advancing the journal
> to the current operator plus `reversal-confirmed`. It cannot create another
> reversal during rebind. Production remains unchanged; corrected restart,
> exact cleanup evidence, a fresh automatic proof and predecessor drain still
> precede `OrderPaymentEvent` ENABLE/FORCE.
> PR #298 merged that restart correction as exact main
> `c19be00957555ba09251b9a7369ba4ec11fcf431`; CI `33134429864`
> passed. The restart proved the existing reversal and advanced the private
> journal to `cleanup-started`, but the serializable deletion transaction
> rolled back after node-postgres returned `array_agg(name)` in a non-array
> representation. Read-only proof confirmed the fixture and disposable
> account remain intact and no evidence exists. The isolated correction casts
> the foreign-key catalog identifiers to `text[]`; engine-read-only production
> proof through node-postgres confirmed array decoding across all four cleanup
> roots. The same latent proof-only defect is corrected class-wide in the
> seller-refund and signed-payment operators. The restart accepts a prior-bound
> `reversal-confirmed` or `cleanup-started` journal only with the stored exact
> reversal ID; it re-proves provider and database state before atomically
> rebinding cleanup. Exact cleanup, a fresh automatic provider proof and
> predecessor drain still precede `OrderPaymentEvent` ENABLE/FORCE.
> PR #299 merged the catalog/restart correction as exact main
> `61ea7c0156838599d39ab621cdd4d93373c3c3ba`; CI `33135791154`
> passed. Its authorized restart committed the exact marker-bound database
> cleanup, restored the canary, retained both processed leases and removed the
> exact Redis keys. Stripe deleted the disposable test account, then the
> operator's redundant follow-up GET returned exact
> `StripePermissionError/account_invalid/403`; the complete test-mode account
> listing excludes the target. No evidence was written and the mode-`0600`
> journal remains `cleanup-started`. The isolated correction trusts only the
> exact successful DELETE response for the normal path and accepts restart
> absence only under the exact error plus complete-list exclusion. It re-proves
> the sole transfer reversal and accepts only the fully intact or fully cleaned
> database snapshot. Finalized reconciliation evidence, a completely fresh
> automatic provider proof and predecessor drain still precede
> `OrderPaymentEvent` ENABLE/FORCE.
> PR #300 merged that correction as exact main
> `8f31857bc6ca0f26c4965dfaae64f85089c0ede3`; exact-main CI
> `33137658339` passed. The authorized restart, also bound to prior cleanup
> journal `61ea7c0156838599d39ab621cdd4d93373c3c3ba` / CI
> `33135791154`, re-proved the exact Session, 541-cent Refund, 475-cent Transfer
> and sole reversal; accepted only zero temporary application rows, two
> processed leases and one restored canary; rechecked exact Redis cleanup and
> the reviewed deleted-account absence predicate; wrote mode-`0600`
> `reconciled-failed-proof` evidence; and removed both restart journals. Retain
> evidence SHA-256
> `d3a6ab9a109de1d607920e72ec92ba8811c3971104f079cde7e8525c504ba4f7`.
> The distinct automatic-success evidence remains absent and the evidence pins
> `automaticProductionProofPassed=false` plus
> `freshAutomaticProofRequired=true`. Therefore reconciliation is complete but
> the activation gate is not: a completely fresh automatic paid proof and
> predecessor drain still precede `OrderPaymentEvent` ENABLE/FORCE.
>
> PR #302 merged its signed-refund omitted-identity correction as exact main
> `f7491bf109a79ac7f34c29c604763c38396a7340`; CI `33149665189`
> passed. Guarded run `33176428000` applied only the reviewed migration, then
> passed migration status and the global grant/RLS audit. Its final read-only
> scope failed because the recursive predecessor proof still required the old
> signed-refund function body after the successor replaced it. Production has
> the compatible function with RLS off and predecessor CRUD retained, but the
> release is not accepted. Corrected exact-main CI, a restart-safe no-replay
> scope pass and the separate pooled-runtime postflight remain mandatory before
> a fresh automatic paid proof.
>
> PR #303 code head `55a4efe6e40dae9ea09be9146aa53d77ed723e65`
> passed exact-head CI `33178566813`, including the corrected successor-aware
> scope tests, the full disposable PostgreSQL chain, ordinary tests and build.
> Its expected Vercel Preview failure was caused only by the intentionally
> absent Preview `DATABASE_URL`. Exact reviewed merge, exact-main CI,
> restart-safe no-replay final scope and the distinct pooled-runtime postflight
> remain required; no production state changed from this validation.
>
> PR #303 merged as exact main
> `4ea201c411afd5e065200f81dbbf18d9dd5044d1`; CI `33190374131`
> passed. Restart-safe run `33194758799` classified the exact already-applied
> state, skipped migration deployment, and passed status, global audit and the
> corrected engine-read-only scope. The distinct pooled-runtime postflight
> passed from the same clean commit with sanitized mode-`0600` evidence SHA-256
> `7849c8383164ae46d94bd8522710c8dbfdd1037da1e23281db1c3ef3e5b9e477`.
> Signed-refund compatibility is accepted with `OrderPaymentEvent` RLS still
> off and predecessor CRUD retained. Fresh automatic provider proof,
> predecessor drain, remaining invariants and separate ENABLE/FORCE releases
> remain open.
>
> **Fresh automatic-proof update (2026-08-28):** exact deployed source
> `3431bb83fa16fabb9b9e18a729a7d138d48764d9`, CI `33211840251` and
> deployment `dpl_CcwbUVcaEsiVU1yscDT5fxX72P8S` completed a genuine Stripe
> test-mode payment and correct signed refund/reversal delivery. Verification
> failed closed before replay or cleanup because it still expected the old
> pre-payment hold note and `ACTIVE` status; the fixed authority correctly
> writes the canonical refund note and retains a private restored listing as
> `SOLD_OUT` with stock one. The preserved journal remains at
> `payment-completed`, automatic-success evidence is absent and production is
> unchanged. An isolated correction now pins the canonical/private outcome and
> all refund-accounting fields. Exact merge, exact-main CI and restart-safe
> resumption of this same journal remain required; no second payment is needed.
>
> PR #306 merged that correction as exact main
> `b3d11828e80723858c1e7ce59e90307f2615379f`; CI `33218192414` passed. The
> restart accepted delivery and both exact replays, then failed closed at
> `cleanup-started`: the automatic call site still inherited the cleanup
> helper's legacy `ACTIVE` default instead of explicitly requiring the private
> listing's `SOLD_OUT` status. Its serializable transaction rolled back before
> application-row deletion, Redis/account cleanup was not reached, success
> evidence is absent and the journal remains restartable. The isolated fix
> makes the automatic status explicit and adds a scoped regression so the
> separate reconciliation call cannot mask this omission. Exact merge/main CI
> and restart-safe completion remain required; no second payment is needed.
>
> **Signed-family proof update (2026-08-28):** the first signed
> refund/dispute proof ran from exact operator main
> `2836e51d0ceb91ce05756dc5138e7c337e02a503`, CI `33220013251`, against
> deployed source `3431bb83fa16fabb9b9e18a729a7d138d48764d9` and deployment
> `dpl_CcwbUVcaEsiVU1yscDT5fxX72P8S`. The genuine $5 test refund processed
> cleanly, but verification failed at `refund-event-ready` because the proof
> demanded the separately created `re_` ID even though the signed event omitted
> its nested refund list. With no prior fixed local refund evidence, production
> correctly used `external:<event-id>` under the accepted compatibility design.
> No dispute charge was created, success evidence is absent and the exact
> mode-`0600` journal is preserved. The isolated correction derives identity
> from the immutable source event and separates corrected operator/CI binding
> from the original journal/idempotency binding. Merge, exact-main CI and an
> exact restart remain required; this is not signed-family acceptance or RLS
> activation evidence.
>
> **Signed-dispute compatibility acceptance (2026-08-28):** PR #310 merged
> corrected head `d9a8069bf7422f68d01fb7499dcbfc3fe66d3da7` as exact main
> `72cac67e2b375f065a36821dcdccd76836b515df`; exact-main CI
> `33225769878` passed. Guarded production run `33227729046` started from the
> exact signed-refund-compatible predecessor, applied only
> `20260828020000_correct_order_payment_signed_dispute_identity`, and passed
> migration status, the global 65-table/179-function grant and RLS audit, and
> the final engine-read-only `signed-dispute-identity-compatible` scope.
> Runtime-only execute, predecessor CRUD and RLS-off posture are unchanged.
> Resume only the preserved `dispute-delivery-resend-pending` journal; do not
> create another payment, refund or dispute. Signed delivery/replay, bounded
> cleanup, a fresh automatic paid proof, remaining invariants/projections,
> predecessor drain and separate ENABLE/FORCE releases remain open.
>
> **Signed-provider proof acceptance (2026-08-28):** exact operator/main
> `b37246d06e65a37fd163484f07390b9044689379`, CI `33228466974`, resumed only
> the original `dispute-delivery-resend-pending` journal after compatibility
> run `33227729046`. The existing genuine `du_` event delivered, its exact
> retry was idempotent, both signed payment families verified and all bounded
> temporary application fixtures were removed. Exactly two processed webhook
> leases plus immutable Stripe test objects remain intentionally. The restart
> journal is gone; sanitized mode-`0600` evidence SHA-256 is
> `fda2a7570525fbd927498439f527584cf7724b32c075edc0136d8260290cdfaa`.
> No live money, deployment, provider configuration, grants or RLS posture
> changed. This closes the signed-provider gate only; other family proofs,
> invariants/projections, predecessor drain and separate ENABLE/FORCE remain.
>
> **Fresh automatic blocked-checkout acceptance (2026-08-28):** the distinct
> paid proof against exact deployed source
> `3431bb83fa16fabb9b9e18a729a7d138d48764d9`, CI `33211840251` and deployment
> `dpl_CcwbUVcaEsiVU1yscDT5fxX72P8S` passed the full automatic path: genuine
> Stripe test payment, 541-cent buyer refund, exact 475-cent seller transfer
> reversal, stock restoration, `REFUND_ISSUED` delivery, skipped test email and
> exact replay. Cleanup removed only marker-bound rows, Redis keys and the
> disposable account; restored the canary; revoked temporary sessions; and
> intentionally retained two processed leases. Sanitized mode-`0600` evidence
> SHA-256 is
> `dafb43dbe1de3e0b65da8a3554b465b1aaa74282ee56779f3fb34b209a6c27a7`.
> This supersedes the earlier failed-proof state as the automatic-provider gate
> result; it does not convert the historical reconciliation into success or
> authorize predecessor drain, remaining invariant/projection work, ENABLE or
> FORCE.
>
> **Seller full-refund proof correction gate (2026-08-29):** the separate
> authenticated seller authority proof remains unaccepted. Original attempt
> main `877610cbb12491d8e788e6948a3c9c31aced1e70` / CI `33231868504`
> failed before account creation on the Stripe metadata-key limit. The sole
> preserved journal then resumed through corrected operator/main
> `232f4b6f725caa193af51f214395f6019cddde63` / CI `33233774693` and
> failed at the same pre-account boundary because its legacy
> Custom/application-collected responsibility request does not match the
> platform profile. Complete read-only scans exhausted all 13 test accounts
> and found zero attempt markers after each failure; no payment or application
> fixture existed after those two attempts. A third execution from
> operator/main `792a088c7ab677942360176c6709481fd4548fcd` / CI
> `33242951704` completed private hosted onboarding and created exactly one
> 500-cent test PaymentIntent with one 475-cent destination transfer, then
> failed closed before application-fixture creation because the immediate
> create response was asserted. Read-only re-retrieval proves the retained
> objects pass the exact payment assertion. Keep the sole journal at
> `payment-create-pending`, retain the same idempotency namespace, and resume
> only after the retrieved-payment recovery correction passes exact-main CI.
> That corrected execution from exact operator/main
> `7131b586374758464db93659a51550f1044e0ab4` / CI `33264246072`
> recovered the same payment and advanced the journal to `payment-created`,
> then failed closed because the synthetic Case lacked its mandatory human or
> durable webhook opening evidence. PostgreSQL rolled back the whole fixture
> transaction; no refund or application fixture survived. The correction
> atomically inserts a buyer opening `CaseMessage`, audits it on restart and
> cleanup, and adds a production-equivalent deferred-trigger regression plus
> class-wide Case-fixture coverage. Preserve the same account, payment and
> journal; do not create another payment.
> This does not authorize provider execution, predecessor drain, ENABLE or
> FORCE.
>
> **Seller full-refund proof acceptance (2026-08-29):** exact corrected
> operator/main `0c5739e7a48ce361298a6d2af571de093fb2b01b` and exact-main
> CI `33265745679` resumed only original attempt
> `877610cbb12491d8e788e6948a3c9c31aced1e70` / CI `33231868504` and reused
> its sole idempotent 500-cent Stripe test payment/account. It atomically
> created the Case and buyer opening message, passed the exact 500-cent refund,
> 475-cent reversal, local/signed evidence, Case, stock, Notification,
> skipped-email and replay checks, and removed all bounded temporary rows,
> keys, sessions and the disposable account. Exactly one processed test
> `charge.refunded` lease remains as replay evidence. Sanitized mode-`0600`
> evidence SHA-256 is
> `35d13b9513e49c2f1ca101a0f9f2a1e5207520e28b845a03b99e2e2d1b76c9d4`.
> This supersedes the preceding correction gate as the current seller-family
> result. The separate staff Case refund proof, remaining invariants and
> projections, zero-direct-access conversion, predecessor drain, policyless
> ENABLE and posture-only FORCE remain open.
>
> **Staff Case-refund proof preparation (2026-08-29):** the isolated candidate
> re-audits the complete PIN-gated Case-resolution path, adds explicit client
> confirmation for each irreversible resolution, and prepares a separate
> restart-safe authenticated production operator. Unit and real PostgreSQL
> coverage pin private fixtures, exact 500-cent refund/475-cent reversal,
> source-bound local/signed evidence, participant delivery, replay and
> cardinality-checked cleanup. The canary stays `USER` outside the shortest
> possible PIN/API windows, has a dedicated role/session recovery command, and
> the raw PIN is loopback/memory-only. Preparation is not execution or
> acceptance; the staff family and every later activation gate remain open.
>
> **Staff Case-refund proof correction (2026-08-29):** exact main
> `711e9fa4b0d4f941fd9c0fcf9892d06110b1cc14` / CI `33274185617` reused the
> accepted seller predecessor and advanced its sole restart-safe journal to
> `fixtures-created`, then failed closed before the authenticated route because
> the new operator used an unproven Clerk ticket endpoint. Sessions were
> revoked and the canary role restored. The correction reuses the already
> accepted `POST /v1/client` plus `POST /v1/client/sign_ins` one-use ticket
> contract and forbids the divergent endpoint in regression coverage. The
> existing account, payment and private fixtures remain bounded to that one
> journal; no second attempt is permitted. This is not proof acceptance or RLS
> activation.
>
> The restart contract now keeps the original attempt commit/CI immutable while
> independently verifying the current corrected operator commit/CI. The
> original identity continues to derive the journal path, Stripe marker and
> idempotency namespace; evidence records both. This fixes provenance without
> editing the private journal or broadening execution authority.
>
> The authorized resume from corrected exact main
> `d1be35d22051d4bfd60fc701eeb8e4f1b71403bc` / CI `33277175761`
> completed the exact 500-cent refund and 475-cent reversal. After a bounded
> event-visibility timeout, the same journal found the one delivered signed
> event and proved every reviewed database effect except the operator's stale
> `ACTIVE` listing expectation. Engine-read-only inspection confirmed the
> established private-listing outcome is `SOLD_OUT` with stock one; only
> non-private refunded listings reactivate. The isolated proof/cleanup
> correction changes no application, migration, grant, RLS or provider state.
> Staff acceptance is now complete. Exact operator/main
> `4b2d4693ac03db773b766ca4c4c53c072ac0fdbe` passed CI `33287308262`, was
> deployed as `dpl_2WkGbkiDdD8ySQYnCTur7ND3n2kd`, and resumed only immutable
> attempt `711e9fa4b0d4f941fd9c0fcf9892d06110b1cc14` / CI `33274185617`.
> It reused the existing 500-cent refund, 475-cent reversal, signed event and
> fixtures, accepted terminal route plus signed-event replay without duplicate
> effects, and completed bounded cleanup. The canary is restored to `USER`,
> the restart journal is absent, and sanitized mode-`0600` evidence SHA-256 is
> `e55993b6e76f11a8aa48b0d5aefde588695944436ec7c5474655e1a43d8f18fb`.
> RLS and grants were unchanged. Fresh data classification, remaining
> invariant/projection gates, predecessor drain, policyless ENABLE,
> pooled-runtime proof and separate FORCE remain required.

## Program Rules

Current `OrderPaymentEvent` correction (2026-08-30): the long-form historical
row above records the 33-file inventory known at aggregate-authority release.
The transition-authority audit found one additional transitive semantic
consumer, `src/lib/orderRefundFinalization.ts`; the authoritative activation
tripwire is now 34 files. The isolated transition candidate removes direct
base-ledger access from all seven remaining ordinary-runtime transition,
webhook and local-evidence surfaces while keeping RLS off and predecessor CRUD
unchanged. See `docs/order-payment-event-transition-authority.md`. This note is
preparation evidence, not a live-status change.

1. A row can move to `RLS_LIVE_PHASE_A` or a later live status only with exact
   catalog, policy, runtime-role denial, route happy-path, service-path,
   rollback, monitoring, and production-deployment evidence.
2. An `ALTERNATIVE_REVIEW` row is incomplete until the chosen database control
   is documented, tested against the exact runtime and service roles, and
   promoted with evidence. Application authorization alone is not that
   alternative.
3. Each activation group gets an exact actor/read/write/update/delete/cleanup
   inventory. Schema inference in this baseline does not satisfy that gate.
4. Public or aggregate reads must be preserved deliberately. Do not weaken a
   policy to `USING (true)` without documenting what confidentiality and
   mutation protections remain.
5. Provider callbacks, cron, fanout, account deletion, retention, and staff
   workflows require explicit service or staff paths. Do not reuse an owner
   credential in application Functions.
6. Tightly coupled parent-child tables can share design and staging, but every
   production activation remains independently reversible and observable from
   unrelated groups.
7. The matrix must be updated in the same change as every Prisma model add,
   rename, or removal. Its regression test intentionally fails otherwise.

## Verified Source Preparation

The current source centralizes ordinary owner operations for three groups:

- `Notification` owner reads and mark-read updates use
  `src/lib/notificationOwnerAccess.ts`.
- `Cart` and `CartItem` owner reads and mutations use
  `src/lib/cartOwnerAccess.ts`.
- `SavedBlogPost` owner reads and mutations use
  `src/lib/savedBlogPostOwnerAccess.ts`.

`tests/rls-feasibility-plan.test.mjs` rejects new direct owner-style access
outside those helpers. This reduces later callsite refactoring. The isolated
Notification and Cart helpers require branded transaction-local user context,
and their cross-user or service paths target fixed-purpose functions. The Cart
candidate also removes the mutable CartItem fallback from legacy stock restore;
durable CheckoutStockReservation state remains the recovery authority.
SavedBlogPost's combined ENABLE plus FORCE activation is live. Notification's
prelaunch inspection, atomic activation purge, recipient RPC real-table/provider
proof, policy/grant activation, and every later group's service paths remain
explicit work. For groups that are not yet live, centralization and draft wiring
are preparation, not active RLS or staging proof.

## Future Saved-Search Match Alerts

The requested feature can build on the current `SavedSearch`, `Notification`,
and `EmailOutbox` systems, but it is not implemented today.

Verified current state:

- `SavedSearch` already stores the filters needed for matching and has
  `notifyEmail Boolean @default(true)`.
- The saved-search POST schema does not accept `notifyEmail`, and no current UI
  or route changes that field after creation.
- Phase A deliberately gives the runtime role no `UPDATE` on `SavedSearch` and
  has no UPDATE policy. A future notification toggle therefore requires a
  separately reviewed narrow update design; do not widen the current grants as
  an incidental feature change.
- There is no saved-search matcher, delivery ledger, matching notification
  type, or alert job in current source.

Required design before implementation:

1. Define the availability event precisely: newly created active listing,
   transition into public `ACTIVE`, and optionally restock from unavailable to
   available. Cache revalidation is not a durable delivery queue.
2. Reuse the canonical browse-filter semantics for query, category, listing
   type, shipping days, rating, location radius, price, and tags so alerts do
   not disagree with the saved browse URL.
3. Add a durable unique delivery ledger keyed by saved search and listing, or
   an equivalent idempotency key, so retries and repeated listing transitions
   cannot spam users.
4. Add an explicit notification type and email preference key, then enqueue
   in-app notifications and email outbox jobs through bounded, idempotent
   fanout.
5. Give the matcher an audited service path for cross-user `SavedSearch` reads
   and `Notification` or `EmailOutbox` writes. Ordinary end-user context cannot
   perform this fanout once those tables are protected.
6. If users can toggle email alerts after saving, choose a column-limited RPC
   or another narrowly reviewed owner update path and extend the exact grant,
   policy, audit, static-guard, staging, rollback, and canary contracts.
7. Prove new-listing, publish, approval, restock, retry, duplicate suppression,
   opt-out, account deletion, and high-fanout behavior before production.

This feature should be designed after Bucket B establishes the Notification
service-write model. It should not delay the already sealed SavedSearch Phase B
FORCE release because Phase B changes ownership-drift behavior only and does not
preclude a later reviewed policy or grant migration.

## Immediate Sequence

1. SavedSearch Phase B is complete in production.
2. Runtime/migration credential separation and superseded owner-credential
   invalidation are complete.
3. Bucket B Notification `ENABLE` plus `FORCE` is complete in production.
4. Conversation plus Message ENABLE/FORCE and the actual pooled-runtime
   postflight are complete in production.
5. Case-family FORCE and the exact pooled-runtime postflight are complete.
   Keep Case evidence enablement, cleanup scheduling and provider/token changes
   outside that database boundary.
6. Continue the Order/payment/shipping program: StripeWebhookEvent policyless
   FORCE and its recovered actual pooled-runtime postflight are complete.
   CheckoutStockReservation compatible authority, source-consistency
   successor, app deployment/smoke, predecessor drain, policyless Phase A,
   posture-only FORCE and both actual pooled-runtime proofs are complete. Then
   continue `SellerPayoutEvent` as the next separately reviewed service-ledger
   activation. Its domain audit, compatible candidate and zero-row/zero-anomaly
   production inspection and compatible production preparation are complete;
   the converted app is deployed with predecessor CRUD retained. The
   disposable linked-seller proof is accepted from exact main
   `854233e3b8729da60c0da46ff8af492e53e48438`, CI `32552336641`, with exact
   retry stability, complete temporary-row/account cleanup and only the
   processed test-mode webhook lease retained. The zero-direct-access proof is
   CI-enforced and the exact-ID predecessor drain passed from exact main
   `9947a9e485a686dc801befcdea285cddc5b3aff7`, CI `32583228592`, preserving the
   current deployment, aliases and health. The byte-pinned, restart-scoped
   activation release passed exact-main CI `32608753825`. The stale
   Notification cross-release payout fixture
   exposed by run `32608753821` was corrected at exact main
   `d9518f5545fac722f208d12fcdc48be41ec89d97`; exact-main CI `32610218785` and
   Notification FORCE proof `32610218792` passed. Restart-safe Production
   Migrations wiring merged at exact main
   `af56bf99c4eac4366b6bcecbabaabd84992f0e62`; CI `32611954204` passed.
   Dispatch `32659750056` failed closed before Prisma or mutation because the
   SellerPayoutEvent authority successor remained visible to the strict older
   reservation FORCE tree seal. The ordering correction merged at exact main
   `bf9f353ed1d94f4d32933b5d6417a75f4c0f625e`; exact-main CI `32663849012`
   passed. Guarded migration run `32667518275` applied only the reviewed
   activation, converged grants, and passed migration/global audit plus exact
   scope. The separate actual pooled-runtime read-only postflight passed with
   evidence SHA-256
   `01235ef9a0922d1d1b8feb17e53bf9bbf47589ef23c927a9e5e65312cebb27de`.
   SellerPayoutEvent Phase A is complete. Exact main
   `0eb360b9878698f45288ac3c1649871de9a8a33c`, CI `32672008187`, and guarded
   run `32672434812` applied its posture-only FORCE successor and passed the
   owner-side migration/global/exact-scope proofs. Exact main
   `fb350c31772938ef52ef796c61bf670d9cf0750e` then passed CI `32675227286`,
   and its distinct actual pooled-runtime FORCE postflight passed all nine
   engine-read-only checks with evidence SHA-256
   `f2be83824cf4f8a9354ae72a5d9a12498ba1b7c24bf10f9b1c92636a3490228e`.
   SellerPayoutEvent is accepted `RLS_LIVE_FORCE`; begin the next remaining
   table only after its own fresh domain audit.
   See
   `docs/seller-payout-event-pre-rls-audit.md`,
   `docs/seller-payout-event-compatible-authority-release.md` and
   `docs/seller-payout-event-compatible-app-conversion.md` plus
   `docs/seller-payout-event-predecessor-drain.md`,
   `docs/seller-payout-event-activation-release.md` and
   `docs/seller-payout-event-activation-production-wiring.md`; keep Order,
   OrderItem, quote and payment as later separate audits. Keep Connect v2 plus
   live-mode provider topology and
   signed delivery as distinct mandatory launch gates; the v2 route shares the
   fixed lease functions and does not reopen the Phase-A database boundary.
   `OrderPaymentEvent` is now the active next table. Its compatibility stack is
   live with RLS still off. The first paid blocked-checkout proof failed on a
   destination-transfer visibility race; that fixture is fully reconciled and
   removed, but its evidence explicitly remains a failed proof. The mandatory
   pre-RLS/domain audit then found that pinned `charge.refunded` payloads can
   omit the nested refund identity, causing the live signed function to
   misclassify an exact local confirmation. The isolated fail-closed successor
   is documented in
   `docs/order-payment-event-signed-refund-identity.md`. It must merge, apply
   and pass its pooled-runtime postflight before a new automatic paid proof.
   Only a completely fresh proof, predecessor drain and the remaining
   invariant/projection gates may lead to separate ENABLE and FORCE releases.
   The fresh 2026-08-29 protected inspection from exact main
   `0c113046a720c8d19ba127b9f8575c61f5dd5cbd` / run `33289217900`
   still found zero OrderPaymentEvent rows and zero payment-specific defects.
   A historical webhook metric mislabeled one released synthetic proof event
   as stale; the fixed runtime aggregate proved zero active-stale leases and
   one failed/released test-mode `charge.dispute.funds_withdrawn` issue after
   its temporary Order was removed. The 81-field successor separates those
   states. Keep marker-bound test-residue finalization separate; do not weaken
   the signed Order-source check or hold the zero-row payment invariant design
   behind that unrelated ops item.
   The invariant release is byte-pinned at migration
   `20260829010000_prepare_order_payment_event_invariants`, SHA-256
   `e5da430056c32d2a4d754f08e5ea3fa79dfb0ab401f71375d73ae6d14e39943c`.
   Exact main `513053dc6f2f6fb527f85e45fe3a18a8317fa701`, CI
   `33295803412`, fresh inspection `33296114340` and guarded runs
   `33296358390` / `33296422900` applied the invariants and five bounded read
   functions. The distinct actual pooled-runtime postflight passed with
   sanitized mode-`0600` evidence SHA-256
   `da16187441681f0bf5bfd394cb3ec14c59ea5fc0f496812ae20bb5d4b0749a17`.
   RLS remains off and predecessor CRUD remains retained. Compatible app
   deployment and smoke plus conversion of every remaining direct consumer
   precede predecessor drain and separate ENABLE/FORCE releases.
7. Continue the remaining matrix groups separately. Order/payment/shipping
   retains high sensitive-data priority; aggregate/fanout, public/private split and service-ledger
   groups remain required and must not be silently dropped or bundled into the
   messaging activation.

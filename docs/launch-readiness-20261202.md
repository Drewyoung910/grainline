# Launch Readiness — December 2, 2026

This is a dated priority snapshot, not a replacement for
`docs/launch-checklist.md` or `docs/deferred-launch-backlog.md`. Its purpose is
to keep the hard-launch path proportional: close risks that can lose money,
expose private data, strand customers, or prevent recovery; defer broad
defense-in-depth and polish that does not materially change launch safety.

## Current Decision

Grainline is **not ready to accept live marketplace transactions yet**. The
remaining critical path is no longer a broad RLS program. The private and
money-sensitive domains already have the strongest database controls, and a
December 2 source-security scan found no reportable exploit in the reviewed
launch-critical application paths. The open stop-ship work is commercial/legal
design, live provider configuration, authenticated end-to-end money and account
flows, backup/alert evidence, and deployment of one exact verified candidate.

Current evidence baseline:

- December 3 provider follow-up: the exact-main Shippo quote and Cloudflare R2
  write/read/delete proofs passed; Sentry remained blocked by a 403 read-token
  scope. See `docs/launch-provider-evidence-20261203.md` for the exact scope,
  retained artifact hashes, and gates that remain open.
- December 3 source follow-up: new Stripe Checkout Session creation now fails
  closed unless the server-only `MARKETPLACE_TRANSACTIONS_ENABLED` value is
  exactly `true`. This prevents an accidental source release from opening live
  transactions, but it does not close any legal, provider, or deployment gate.
- December 3 browser follow-up: desktop and mobile homepage structure had no
  page-level horizontal overflow, broken images, or heading/landmark drift. The
  live skip link exposed one keyboard defect: fragment activation returned focus
  to the document body instead of bypassing shared navigation. The source
  candidate makes `#main-content` programmatically focusable; repeat the
  keyboard proof on the exact deployed launch commit before closing the browser
  accessibility gate.

- Source baseline before this candidate: `35a39d9c4a4dd979f8c83478460f4595058d893a`.
- Production observed during the audit: deployment
  `dpl_D41pp3BRPSzjARNEp12V5Y8SSu6K`, commit
  `048b56a0800ca34d145e69a8b2c70a4acb2e6db4`; it predates the final candidate.
- Managed security scan `759a2c12-1a32-47f9-86c2-e5e497242418`, snapshot digest
  `codex-security-snapshot/v1:sha256:1e5cbd29531b60d9f58edfc4c1facbc8c6d117941b8bd42413677374ddffd5b8`:
  completed with 0 reportable findings across seven launch-critical surfaces.
  This was a static, prioritized source review, not exhaustive line coverage or
  live-provider validation.
- Public desktop/mobile home, browse, listing, and sign-in smoke was clean;
  `/api/health` returned 200; deployed header proof passed; SSL Labs reported A+
  with TLS 1.2/1.3.
- Dependency audit reported 0 high and 0 critical findings. Eight moderate
  findings remain and do not justify extending expired high-severity exceptions.

## Stop-Ship Before Live Transactions

1. **Finish the commercial and legal model.** Attorney-approved Terms and
   Privacy must replace the visible DRAFT documents. Counsel/accounting must
   resolve Connect loss liability and money-transmitter posture. The product
   must implement and disclose one real negative-balance recovery model and one
   reliable delivery/pickup-based seller payout-hold/release model; current copy
   promises behavior the application does not yet provide.
2. **Prove money movement and fulfillment end to end.** In Stripe/Shippo test
   mode, complete buyer checkout, seller transfer, partial/full refund, transfer
   reversal, dispute, label purchase/clawback, payout failure, and deleted-buyer
   webhook replay. Reconcile each provider object to the local order/event/audit
   records. Do not substitute source tests for this proof.
3. **Verify live provider topology and effective secrets.** Prove the exact three
   Stripe webhook surfaces and signing-secret bindings, Clerk and Resend webhook
   deliveries, R2 private/public posture and upload smoke, Shippo label smoke,
   Sentry cron/alert delivery, and Clerk staff security controls. Several
   expected Vercel project-level variable names were absent during read-only
   inspection; verify whether they are effective linked shared variables or
   restore them before the next deployment. `UPLOAD_VERIFICATION_SECRET` is a
   required launch variable.
4. **Prove recovery and privileged access.** Retain Neon backup/PITR and restore
   evidence, owner/admin hardware-MFA evidence, an offline recovery key,
   security-mailbox routing, provider-side account-erasure handling, and an
   authenticated buyer/seller/staff browser smoke. Resolve or explicitly accept
   the current GitHub CodeQL and Dependabot-security-update gaps.
5. **Release one exact candidate.** Require exact-main CI, confirm no pending
   migrations and expected database/grant posture, deploy that same commit,
   verify effective environment bindings, then run public plus authenticated
   smoke and the launch-evidence inventory. Merging alone is not deployment or
   launch authorization.

## Source Work In This Candidate

- Removes private shipping and ship-from address autocomplete. Those addresses
  remain validated manual entry and no longer reach public Nominatim. The
  separately authenticated workshop search remains limited to city/state or ZIP.
- Removes the two expired dependency-audit exceptions. Every high or critical
  advisory is fail-closed again; the current real audit has none.
- Adds the missing `UPLOAD_VERIFICATION_SECRET` launch requirement.
- Adds the fail-closed marketplace transaction gate to both cart and Buy Now
  Checkout Session creation paths. The example and launch checklist keep the
  flag disabled until the exact authorized launch environment is ready.
- Surfaces that server-only gate on listing and signed-in cart screens before a
  buyer enters an address or requests shipping rates. Buyers can still save
  pieces, and an already-open Checkout Session remains resumable; the POST gate
  remains authoritative if the environment changes after a page was rendered.
- Aligns the Admin PIN challenge with the server contract: configured values may
  contain letters or symbols and may be longer than six characters. The field
  now has a programmatic label, one announced error, and no duplicate lockout
  message.
- Closes the repo-wide set of 47 genuinely unassociated form labels found by
  `jsx-a11y/label-has-associated-control`, including listing, seller profile,
  shop settings, blog authoring, commission, location, and variant controls.
  The rule is now a standard lint error so the defect class cannot silently
  return.

The first exact-head full-chain run failed closed at the legacy reviewed
production-middleware fingerprint. The candidate intentionally removes the
deleted public `/api/address/autocomplete` route from `isPublic`; the complete
middleware diff contains no other change, and the temporary RLS context-gate
route and exemption remain absent. The reviewed fingerprint was therefore
repinned from
`a4149e903c397aa873b8a189448ab7035b73856b665a3f6a5a1658bd54915775`
to the exact current middleware bytes,
`2d021c60c5a071b5bf5bf633bf7c6624cdef343fe30c6fc2476925e932cd1cec`.
The 342-case targeted deploy-guard suite passed. The checkout-receipt verifier
advanced past the middleware fingerprint and then stopped at its expected
local-tree boundary because the isolated CI migration inventory is not
reproduced in the full development checkout. The candidate can now be updated;
the failed full-chain run is not blindly restarted before the focused evidence
is committed and reviewed.

## Evidence Gaps That Need A Bounded Answer

- The Sentry read-only proof received HTTP 403; use a monitor-read credential or
  retain an equivalent dashboard export and notification-delivery test.
- The shipping-currency drift proof was correctly denied by the zero-direct
  runtime role. Use a protected owner read-only aggregate, or record written
  not-applicable evidence if Production has no historical order/shipping data.
- HSTS preload-list acceptance and Google Search Console improve launch quality
  but do not outrank legal, money movement, authentication, backups, and alerts;
  the evidence inventory tracks them as conditional rather than stop-ship.
- SecurityHeaders.com was Cloudflare-challenged; retain equivalent deployed
  header evidence rather than weakening bot protection to satisfy a scanner.
  That third-party scan and GitHub CodeQL/Dependabot settings also remain visible
  as conditional follow-ups instead of inflating the launch-blocker count.

## Explicitly Off The Critical Path

- Expanding RLS across every remaining low-risk/reference table.
- Re-running the hour-long full chain for documentation-only or narrowly scoped
  presentation changes when the tier classifier and focused checks suffice.
- HSTS preload submission, additional analytics, broad performance tuning,
  large-counter migrations, and general UI polish that does not block a core
  buyer, seller, staff, or recovery flow.

## Efficient Closure Order

1. Decide and implement payout holds, negative-balance recovery, and the matching
   attorney-reviewed copy.
2. Close live provider/security settings and run one coherent test-mode
   transaction/account lifecycle.
3. Prove backup restore, alerts, MFA/recovery, and authenticated core journeys.
4. Cut one exact release candidate, run only the checks selected for its real
   risk, deploy it, and retain the final launch-evidence inventory.

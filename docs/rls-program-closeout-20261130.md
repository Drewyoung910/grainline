# RLS program closeout

Date: 2026-11-30 (America/Chicago)

## Decision

The site-wide, table-by-table RLS campaign is complete at the current
Production boundary. Do not treat every remaining model without RLS as an
unfinished release queue.

This is a return-on-investment cutline, not a claim that RLS is the only
security control. Authentication, application authorization, fixed database
operations, least-privilege grants, provider verification, and the global
grant audit remain required.

## Current boundary

The current 70-model schema has:

- 49 models with Production RLS protection retained through the accepted
  releases, including the final Listing, Commission, and AdminAuditLog groups;
- 11 additional models behind accepted zero-direct or least-privilege database
  alternatives; and
- 10 models deliberately left outside the campaign because another bespoke
  RLS release does not currently justify its implementation and maintenance
  cost.

The 11 accepted alternatives are:

- `SellerExactMapConsentEvent`;
- `SiteConfig`, `SystemAuditLog`, `FoundingMakerGrant`, `Metro`, and
  `SiteMetricsSnapshot`; and
- `NewsletterSubscriber`, `EmailSuppression`, `ResendWebhookEvent`,
  `EmailOutbox`, and `EmailFailureCount`.

The 10 deferred models are:

- `Review` and `ReviewPhoto`;
- `BlogPost` and `BlogComment`;
- `CronRun`;
- `SellerMetrics`, `SellerRatingSummary`, `ListingViewDaily`, and
  `SellerProfileViewDaily`; and
- `SellerBroadcast`.

These are not a standing activation backlog. Reopen one only when a concrete
threat, product change, authorization defect, or materially overbroad database
grant makes the expected risk reduction worth the operational cost. Prefer a
small public view, bounded write, dedicated service identity, or narrower grant
when it solves the actual problem more simply than RLS.

## Work that is explicitly not required

- No new generic RLS workflow, catalog framework, release harness, or
  table-by-table audit campaign.
- No migration solely to make the coverage count reach 70 of 70.
- No conversion of public, aggregate, reference, or service data to RLS when a
  narrower grant or fixed operation provides the useful boundary.
- No additional release ceremony for already accepted Production tables unless
  a real regression or schema change invalidates their retained evidence.

## Ongoing guardrails

Keep the global database grant audit, migration-status check, authorization
tests, and exact runtime-role denial checks that already protect the accepted
boundaries. New models or new access paths must receive a proportionate threat
review, but they do not automatically restart this program.

The detailed historical dispositions remain in
`docs/rls-coverage-matrix.md`. Where that dated matrix still calls a now-live
group a candidate, the accepted Production releases and this closeout are the
newer authority.

# Grainline Prelaunch Legal Readiness

Snapshot date: 2026-12-02
Repository baseline: `18d25e9d7e11f1ab87aa5536b0eedb97eb7f9163`

This is an engineering and operations risk assessment, not legal advice. It identifies factual
misstatements, product/legal mismatches, and evidence Grainline should obtain from qualified US
marketplace counsel, a tax professional, insurers, and service providers before taking live orders.
Primary sources linked below must be rechecked when launch occurs because law and agency guidance
change.

## Executive Decision

Grainline should not take a live marketplace transaction yet. The main risk is not a missing legal
page. It is that several public promises are not yet backed by the product or retained operational
evidence.

The minimum protective posture is:

1. launch as a US-only, age-18-and-over marketplace;
2. obtain counsel-approved Terms and Privacy Policy that describe the product actually being shipped;
3. release those documents as one immutable, versioned clickwrap package with exact evidence of what
   every user accepted;
4. close tax, shipping-delay, payment-liability, INFORM, DMCA, product-safety, privacy-provider, and
   incident-response operations before the first transaction; and
5. temporarily prohibit a product category or feature when Grainline cannot yet operate its legal
   requirements reliably.

Do not try to solve this with more disclaimers. Operational controls and accurate evidence protect the
business better than broad public claims.

## Verified Current-State Failures

### L0-1 — Accepted legal version does not identify the displayed text

- This review branch keeps the December 2 Terms and updates the December 15 Privacy draft on
  location, storage, activity counts, internal marketplace reporting and Guild decisions.
  The checkout draft describes tab-scoped gift selections, the account or guest
  marker and transfer on sign-in. Verify the release clears older unowned notes
  and ships the matching cart before publishing that description.
  Optional permission here covers page counts only. Main at `545ce55c9` also
  includes Speed Insights. Verify the deployed script set, past collection and
  retention before replacing or publishing either disclosure. See the
  [December 14 review](analytics-review-20261212.md#december-14--optional-measurement-and-843).
  Both already differed from the accepted package. Review the use of existing order and shop
  records for reporting separately from the optional public page-count pilot. The weekly
  shop summary is a disabled draft. Have counsel review the comparison of shop creation
  and order payment dates for first-sale timing, including small-group suppression and
  the possibility of inferring changes across reads. This adds no new storage or
  retention period. Align the notice with what actually ships, including
  storage, withdrawal, retention and who can read each result. Reconcile the Guild language
  with counsel before publication. See the December 12 addendum for the dispute draft.
  This record cannot establish what any particular user saw.
  Review the [measurement and release checklist](marketplace-measurement-20261212.md) before publication.
- `CURRENT_TERMS_VERSION`, the owner mutation function, and provenance inspection all identify the
  accepted package as `2026-06-14`.
- The acceptance record stores a version and timestamp, but not a digest or immutable snapshot of the
  exact Terms and Privacy text.
- Both public documents still say `DRAFT — Under Attorney Review`.

This prevents Grainline from reliably proving that a user accepted the currently displayed text. Do not change
only the TypeScript constant: the database authority is pinned to the old value and the documents
still require counsel approval.

Closure evidence:

- final counsel-approved Terms and Privacy files;
- one new package version shared by UI, API, and database authority;
- SHA-256 digests or immutable document snapshot IDs recorded with every acceptance;
- conspicuous clickwrap text for arbitration and the class-action waiver;
- a re-acceptance rule for every account on material changes;
- a successful inspection proving version, document digests, acceptance time, user, and audit event;
- ordered release evidence showing the compatible database authority exists before the application
  begins sending the new version.

### L0-2 — Tax representations exceed retained evidence

The application uses Stripe Tax calculation, but source code does not prove state registrations,
nexus analysis, filing calendars, returns, remittance, exemption handling, or reconciliations.
Calculating tax is not the same as being registered and filing/remitting it. The old copy also used a
stale fixed federal Form 1099-K threshold and said Stripe issues the form even though responsibility
depends on Grainline's Connect configuration.

Closure evidence:

- accountant/counsel nexus memo covering seller and buyer locations and launch volume;
- permits/registrations for every launch jurisdiction where required;
- marketplace-provider certifications actually delivered where required;
- written owner and calendar for returns, remittance, amendments, notices, and four-year Texas
  records;
- live test proving checkout calculation, accounting ledger, return report, remittance reconciliation,
  refund adjustment, and seller statement agree;
- written determination of the responsible Form 1099-K filer for the exact Stripe Express setup,
  including federal and state thresholds, TIN solicitation, backup withholding, corrections, and
  delivery.

### L0-3 — Shipping promises lack the required delay operation

The product has processing and estimated-delivery dates, but this review found no complete workflow
that detects a missed promised ship date, gives the buyer a legally sufficient delay notice, records
the buyer's consent, and cancels/refunds when consent is not obtained. The FTC Mail, Internet, or
Telephone Order Merchandise Rule requires a reasonable basis for the promised ship time and a delay
or cancellation/refund process when that promise cannot be met.

Closure evidence:

- immutable order-level promised ship date and the evidence used to calculate it;
- automated missed-date detection;
- buyer notice stating the revised date and cancellation/refund choice;
- affirmative consent record when the rule requires consent;
- automatic cancellation/refund when consent is refused or not obtained by the applicable deadline;
- provider and email delivery/retry evidence plus staff exception tooling;
- tests for in-stock, made-to-order, custom, multi-seller, pickup, seller suspension, and provider
  failure cases.

### L0-4 — Marketplace money liability is not finalized

Grainline controls checkout, platform fees, tax handling, refunds, disputes, transfer reversals,
seller payout timing, and negative-balance recovery. The current Connect v2 setup makes the
application responsible for fees and losses. Public payout language still describes the current
model, while the selected launch design includes delivery-based holds and explicit negative-balance
handling that are not yet the shipped contract.

Closure evidence:

- counsel memo on marketplace/collection-agent and money-transmission posture for the exact funds
  flow;
- accounting approval of fee, loss, reserve, refund, dispute, label, tax, and negative-balance
  allocation;
- Stripe contract/configuration evidence for responsibilities and prohibited activities;
- completed payout-hold and money-movement launch gates already tracked in the launch checklist;
- final Terms and seller disclosures matching the implementation exactly.

### L0-5 — INFORM Consumers Act operations are incomplete

The Terms describe the federal high-volume third-party seller threshold, but the repository records
that no dedicated threshold tracker exists. A statement of intent is not an operating program.

Closure evidence:

- rolling 12-month transaction and gross-revenue tracking per seller;
- collection and verification of required identity, tax, bank, and contact information;
- deadline tracking, annual certification, change notices, suspension, and reinstatement;
- required consumer-facing seller disclosures for qualifying sellers;
- a clearly accessible suspicious-activity reporting channel and response ledger;
- counsel-approved treatment of refunds, cancelled sales, multiple accounts, and pre-launch history.

### L0-6 — DMCA safe-harbor operations are not proven

The Trust and Safety page claimed Grainline had registered a Copyright Office designated agent, while
the existing legal register said registration was unconfirmed. The unsupported public claim has been
removed. Grainline should not represent or rely on section 512 safe harbor until it can prove the
whole operating package.

Closure evidence:

- current Copyright Office agent registration with matching public contact details and renewal owner;
- notice intake that validates required elements and preserves original evidence;
- prompt takedown/disablement, uploader notice, counter-notice, claimant forwarding, and the statutory
  restore window;
- repeat-infringer policy with consistent enforcement and appeal evidence;
- trademark and non-copyright reports kept distinct from DMCA notices.

### L0-7 — High-risk goods need a narrower launch scope or verification

Children's products, food-contact items, furniture, finishes, recalled goods, and products making US-
origin claims create obligations that a general seller promise cannot discharge. CPSC says recalled
products may not be sold and covered children's products require testing and certification. The
repository has no complete certificate, insurance, recall, incident, or evidence-review operation.

Safest launch choice: prohibit children's products and food-contact products until verification is
implemented; consider prohibiting weight-bearing furniture unless insurance and safety evidence are
reviewed. This is cheaper and safer than building a superficial document-upload feature.

Closure evidence for any allowed high-risk category:

- category-specific seller attestation and required certificate/insurance schema;
- staff review, expiry, change, and re-verification workflow;
- CPSC recall and prohibited-product screening before publication and on a recurring schedule;
- immediate listing disablement, buyer/seller notification, evidence preservation, and regulator/
  insurer escalation for recalls or safety incidents;
- counsel-approved Made in USA and product-claim guidance.

### L0-8 — Privacy promises require provider-side proof

Keep optional Web Analytics disabled until the [provider traffic, retention and withdrawal checks](analytics-review-20261212.md) and legal review are complete.

The application has substantial account export/deletion and retention controls, but provider copies
and legacy media remain an acknowledged launch gap. The prior Privacy text also inaccurately described
Clerk passwords as collected by Grainline, Sentry data as anonymous, and California breach reporting as
a 72-hour rule. Those source-level errors have been corrected in this branch.

Closure evidence:

- signed DPA and current subprocessor/transfer review for each production provider;
- data inventory mapping every field to purpose, legal basis, recipient, retention, deletion, export,
  and security owner;
- end-to-end deletion/export proof covering Clerk, Stripe limits, R2, legacy UploadThing, Resend,
  Sentry, OpenAI, Upstash, Neon, backups, logs, and legal holds;
- precise-location consent and revocation proof;
- state-law request identity verification, appeal, authorized-agent, and response-SLA runbook;
- incident matrix using current deadlines by affected jurisdiction, plus insurer and provider notice
  steps;
- annual threshold/applicability review for state comprehensive privacy statutes.

### L0-9 — Entity, notice channels, and insurance must be real

The public documents identify Grainline LLC, a registered-agent address, and legal, privacy, security,
and support mailboxes. Before launch, verify that these are legally and operationally usable rather
than treating the page text as evidence.

Closure evidence:

- entity formation, good standing, assumed-name/domain ownership, and any foreign qualification;
- authority to publish the stated mailing address and a tested process for receiving legal process;
- delivery/reply/escalation tests for every public mailbox and support form;
- general liability, product liability, cyber/privacy, technology/E&O, and marketplace coverage, or a
  signed risk acceptance stating limits, exclusions, retention, notice duties, and responsible owner;
- seller insurance policy and verification decision for each allowed product category.

## Important Prelaunch Controls

These are not substitutes for the L0 gates, but should close before public hard launch.

| Area | Current posture | Required protection |
| --- | --- | --- |
| Arbitration and class waiver | Terms contain AAA arbitration, opt-out, and waiver; old clickwrap did not call them out | Counsel review, conspicuous assent, accessible opt-out intake, retained delivery and opt-out evidence |
| Returns/custom work | Seller policies and Cases exist; custom deposits may be described as non-refundable | Ensure mandatory consumer rights override policy; capture the policy shown at purchase; define cancellation and custom-work milestones |
| Reviews/endorsements | Verified-order review path and anti-fake-review terms are strong | Ban paid positive sentiment, undisclosed insiders, suppression, and retaliatory conditioning in product and staff playbook |
| Marketing email | Physical address and unsubscribe/double opt-in controls exist | Retain consent/source, suppression, sender identity, content classification, and ten-business-day unsubscribe proof |
| Accessibility | Public accessibility page and partial audits exist | Complete keyboard, screen-reader, zoom, contrast, errors, checkout, account, seller, and support evidence; keep public claims aligned with results |
| AI content review | OpenAI use is disclosed | Human appeal, accuracy monitoring, prohibited-data controls, vendor retention settings, and Texas AI applicability review |
| Security/breach | Security page, security.txt, RLS, audit logs, and launch security work exist | Incident roles, evidence preservation, regulator/consumer/insurer matrices, tabletop, backup restore, and current vendor contacts |
| Sanctions/export | US-only positioning and country-header block exist | Risk-based OFAC assessment; Stripe screening scope; staff escalation for name/location hits; do not treat a missing country header as proof of US location |
| Seller status | Sellers are independent marketplace participants | Avoid employment-like control; counsel review seller agreement, tax classification, licenses, home-business compliance, and indemnity/insurance |
| IP/UGC license | Terms contain user-content license and moderation rights | Counsel scope review; preserve authorship, report, takedown, counter-notice, appeal, and repeat-abuse evidence |
| Made in USA claims | Terms require substantiation | Structured claim choice, seller evidence, staff review for unqualified claims, and takedown/complaint workflow |
| Records and litigation hold | Numerous audit and retention systems exist | Written schedule, hold authority, suspension of deletion, export integrity, access log, and documented destruction |

## Deliberately Out Of Launch Scope

Keep these out unless separately designed and reviewed:

- accounts for anyone under 18;
- international buyers, sellers, or shipping;
- SMS marketing;
- stored-value gift cards, platform wallets, or withdrawable credits;
- subscriptions or automatic renewals;
- auctions;
- seller-financing or buy-now-pay-later offered by Grainline;
- health, biometric, or precise-location collection beyond the separately consented workshop pin;
- children's products and food-contact products until L0-7 closes.

Adding one of these features requires a new legal/product review before implementation, not after
release.

## Source Corrections Made In This Branch

- removed the unverified statement that Grainline registered a DMCA designated agent;
- aligned Terms and Privacy copy with the actual age-18 acceptance gate;
- made arbitration and the class waiver conspicuous in clickwrap copy;
- removed the stale fixed Form 1099-K threshold and corrected responsible-filer language;
- made marketplace-facilitator claims conditional on applicable law and operational registration;
- aligned seller self-service refunds with the full-refund-only implementation;
- removed a fixed chargeback fee that could drift from provider terms;
- corrected Clerk password, Sentry pseudonymous-data, and breach-notification descriptions.
- removed unsupported SCC/GDPR coverage claims and made state privacy-rights language conditional on
  the laws that actually apply while preserving a request channel for every user.

These are factual risk reductions, not final legal approval. DRAFT banners remain. The accepted
version remains unchanged until the complete counsel-approved package and compatible database change
are ready.

## Primary Sources To Recheck At Launch

- [FTC Mail, Internet, or Telephone Order Merchandise Rule](https://www.ftc.gov/legal-library/browse/rules/mail-internet-or-telephone-order-merchandise-rule)
- [FTC business guide to shipping promises and delay options](https://www.ftc.gov/business-guidance/resources/business-guide-ftcs-mail-internet-or-telephone-order-merchandise-rule)
- [FTC INFORM Consumers Act](https://www.ftc.gov/legal-library/browse/statutes/inform-consumers-act)
- [FTC INFORM guidance for third-party sellers](https://www.ftc.gov/business-guidance/resources/what-third-party-sellers-need-know-about-inform-consumers-act)
- [Copyright Office section 512 and designated-agent system](https://www.copyright.gov/512/)
- [Copyright Office designated-agent directory FAQ](https://www.copyright.gov/dmca-directory/faq.html)
- [CPSC online sellers' safety guide](https://www.cpsc.gov/Business--Manufacturing/Online-Sellers-Safety-Guide)
- [CPSC children's product certificate guidance](https://www.cpsc.gov/Business--Manufacturing/Testing-Certification/Childrens-Product-Certificate)
- [FTC consumer reviews and testimonials rule](https://www.ftc.gov/news-events/news/press-releases/2024/08/federal-trade-commission-announces-final-rule-banning-fake-reviews-testimonials)
- [FTC CAN-SPAM compliance guide](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business)
- [FTC Made in USA standard](https://www.ftc.gov/business-guidance/resources/complying-made-usa-standard)
- [IRS Form 1099-K general FAQ](https://www.irs.gov/newsroom/form-1099-k-faqs-general-information)
- [IRS Form 1099-K third-party filer FAQ](https://www.irs.gov/newsroom/form-1099-k-faqs-third-party-filers-of-form-1099-k)
- [Texas Comptroller marketplace providers and sellers](https://comptroller.texas.gov/taxes/sales/marketplace-providers-sellers.php)
- [Texas Data Privacy and Security Act guidance](https://www.texasattorneygeneral.gov/consumer-protection/file-consumer-complaint/consumer-privacy-rights/texas-data-privacy-and-security-act)
- [Texas Attorney General breach-reporting requirements](https://www.texasattorneygeneral.gov/consumer-protection/data-breach-reporting)
- [California consumer privacy guidance](https://oag.ca.gov/privacy/ccpa)
- [California breach-reporting guidance](https://oag.ca.gov/privacy/databreach/reporting)
- [FTC COPPA guidance](https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions)
- [ADA web accessibility guidance](https://www.ada.gov/resources/web-guidance/)
- [OFAC framework for risk-based sanctions compliance](https://ofac.treasury.gov/media/16331/download?inline)

## December 12 addendum for review before publication

Commit `c73bef29a` proposed changes to payment disputes and case timing. Commit `2e9e65850`
restored the Terms wording under attorney review and kept the handbook and Help changes.
Review the current text in Sections 5.6, 5.8, 8.4, 9 and 10 alongside those pages with
marketplace counsel. The Terms still ask buyers to use Grainline first, mention suspension for
skipping that step and describe a dispute following an adverse decision as fraudulent. Section
5.8 also recognizes direct disputes with the issuer at any time. The proposal at `c73bef29a`
separates intentional misrepresentation from a good-faith payment dispute. Verify provider deadlines,
buyer notices, staff procedures, fee allocation, appeal handling, the proposed review timelines
and all remedies before committing to a policy. The [FTC’s credit card billing guidance](https://consumer.ftc.gov/articles/what-do-if-youre-billed-things-you-never-got-or-you-get-unordered-products)
explains why waiting for an internal decision could jeopardize an independent deadline.
Different payment methods have different procedures.

The application uses the recorded delivery or pickup timestamp, falling back to the estimate,
for the normal 30-day deadline. The function still checks a future estimate even after handoff.
For an early delivery the time to file can shrink to zero. There is no automatic extension for
contacting support. Establish staff handling for these reports, for missing dates, and for
a refund awaiting confirmation. An order without a reference time has no computable deadline.
Pending orders with a deauthorized seller have a specific deadline exception. Verify notice
timing against real operating procedures. The guidance is an interim measure pending CASE-04.
The maker response window and the discussion period use different starting events.

Keep publication, notice, effective dates and any acceptance-version change together in a
separately authorized release. The application still uses the existing acceptance version.
Do not publish new obligations under an old assent record. Verify the privacy checklist and
[optional measurement limits](analytics-review-20261212.md) in the same review.

## December 12 candidate for internal marketplace reporting

Keep the weekly report disabled pending review. The [measurement specification](marketplace-measurement-20261212.md) describes the draft. No new cookie, persistent customer identifier, provider request or table is needed for this report. The SQL reads existing personal information before returning group counts. Treat that processing as a separate purpose to evaluate.

- Document the business question for each input. Verify whether the original notices and provider terms cover reuse of account status, payment connection and paid order references, listings and delivery setup. Origin fields may include a home address. The query tests completeness without returning addresses, coordinates, payment identifiers or account IDs. Confirm the necessity of every field and whether an existing lower-detail flag suffices.
- Review coverage for each relevant jurisdiction, affected sellers and account holders, collection dates, rights and exceptions. Determine whether prior records must be excluded, a new notice or affirmative choice is required, and how an objection or deletion propagates. An optional public page-count preference does not authorize this use. Review [California purpose and proportionality guidance](https://cppa.ca.gov/faq.html) and the [FTC guide on data minimization and retention](https://www.ftc.gov/business-guidance/resources/protecting-personal-information-guide-business).
- Before enabling repeat purchase reporting, review the use of historical paid and refunded orders to group accounts across shops. Check what staff could infer by comparing buyer and shop outcomes for the same periods with one another, with early payment counts and with operational records. Test sparse groups and changes after account removal. Ten participants per outcome alone cannot establish anonymity.
- Check small-group reconstruction across updates and other reports, restricted staff access, logs and backups, retention, incident handling and misuse. Verify the final output and data routes against the signed-off notice. Keep historical acceptance versions unchanged until the publication decision. Record the decision, reviewers, product commit, date and any geographic limits.

### Checkout reporting before any activation

- Review historical use of order deadlines and maker action times, including pickup readiness. Verify the notice, retention, deletion effects and restricted access against the final implementation. Keep these counts separate from individual seller evaluations. Confirm that descriptions distinguish a label purchase from transfer to a carrier and readiness from collection.

- Before publishing the account figures, have counsel review the use of existing local creation dates, current roles, deletion status and recorded payments to measure account growth, first payments and early repeat payments. Review the first-payment share separately because it can appear 30 days after the signup week ends even when the repeat share stays hidden. Check notice timing for prior records, delayed or backfilled account creation, suspended and test accounts, and what staff can infer by comparing changing totals. The draft excludes staff and deleted accounts. It does not authorize activation or a new source of tracking.

- Inventory the buyers, sellers, dates and jurisdictions covered by existing reservations and orders. Include incomplete checkouts. Document which inputs are needed to connect reservations to orders, compute shipping bands and limit small groups. The query processes buyer, shop and checkout identifiers even though staff only see counts.
- Recalculate applicability without assuming all payment data is excluded. The [Connecticut Attorney General](https://portal.ct.gov/ag/sections/privacy/the-connecticut-data-privacy-act) describes exclusions for data processed solely to complete payment transactions. Have counsel assess the additional reporting purpose separately, including historical records, compatible use, notices, rights and any required choice. Assess other states independently. If older records are outside the approved scope, enforce the approved cutoff in the query and test it before activation.
- Verify terminal cleanup against actual job results and investigate unresolved reservations through operations. No analytics extension of retention, duplicate transaction history, new measurement cookies or advertising disclosures to third parties are authorized by this draft. Confirm access, deletion and any opt-out handling before enabling. Review small group changes between reads, including what one high-volume shop can reveal. Review the draft Privacy text against actual behavior before publication.
- Review linking signup dates to payment times under the same account separately from processing a sale. Check the justification for the 12-week lookback, exclusion of deleted identities and scrubbed orders, permitted staff use and response to an objection. No per-buyer output or saved tracking profile. Do not describe a payment gap as a verified new visit.
- Check whether the proposed use constitutes a material change under section 12 of Grainline’s own draft Privacy Policy. That text promises at least 30 days of advance notice by email and a prominent site notice for material changes. If applicable, record the notices, audience, applicable version and earliest effective date. Review any additional choice or consent requirements separately. Keep the report disabled pending publication review.

### Delivery option counters and first-sale reporting

The weekly shop report can calculate the share reaching a first payment within 60 days using the two already disclosed monthly groups. Both day-60 measures must share the same suppression rules. Verify the calculation and the reporting purpose against the candidate Privacy notice.

Treat the [quote counter](marketplace-measurement-20261212.md#delivery-options-per-request) separately from the staff database report. This optional feature sends incremental counts to Upstash. Confirm that the twelve v2 fields describe only broad delivery outcomes and never include the number of boxes, package measurements, prices, carrier names or destinations. Before enabling, record the dedicated database, region, access scope, processing terms, backups, command logs and expiry evidence. Verify whether timing or logs could link records to individuals. Check the Global Privacy Control exclusion through the deployed proxy, assess any other required choices with counsel and reconcile the actual behavior with the notice. Verify no writes after shutdown and expiry of the last retained day. A database for security or checkout operations does not establish approval for measurement.

## Release Rule

The launch owner must attach evidence for every L0 closure to one dated release record. Counsel or an
accountant saying “looks good” without identifying the exact documents, product commit, provider
configuration, jurisdictions, and operating procedure is not closure. A code test proves behavior; it
does not prove registration, insurance, legal advice, or a provider setting.

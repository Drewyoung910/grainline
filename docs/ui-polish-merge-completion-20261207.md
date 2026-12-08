# UI polish merge completion

## Scope and authority

Drew asked Codex to take over Claude's unfinished work and merge the reviewed
candidate to main. Continue the existing PR #804, not the old superseded RLS or
Claude branches. Production deployment, migrations/RLS activation, credentials,
provider/account changes, real uploads, payments and email remain out of scope.

Starting committed head: `5dc5c92bcb903c0f5f1d9e2c9e75f7a352f77f8d`.
Reviewed main base: `363a26541f2a4983c495393ba868c50d0ffd8fe8`.
Claude's five modified source files and new focused test at takeover were
preserved and completed in place. Dirty main at `1217b732118241804d3985e2b10a76379f9a4892`
is not the release checkout and must not be pulled, reset or overwritten.

## Finite P54/P55 corrections

- Checkout success distinguishes confirmed same-group, foreign and unknown
  secondary sessions. Only confirmed same-group sessions reach receipt totals.
  Unknown sessions retain retry/sign-in state and honest bounded refresh.
  Buyer-bound receipt authority, the 50-session consuming bound, webhook-only
  order creation, and all SQL/provider contracts are unchanged.
- ActionForm preserves newer plain-field edits after successful saves as well
  as refusals. Only changed editable names are restored after success; fresh
  hidden server revisions are not overwritten. Existing upload coordination,
  form-scoped feedback and unsaved-navigation behavior remain intact.
- Variant/tag button mutations and location click/drag/search report draft
  intent through the existing helper. The map callback still clears exact-pin
  consent and binding together. Profile image completion/removal uses that same
  signal; initialization does not acquire a blanket dirty effect.

No new form framework, SQL migration, authority expansion or desired-state
database protocol was added. The earlier scoped featured-toggle correction and
the recorded inherited/deferred launch risks remain as reviewed; this merge is
not a claim that every historical launch/legal/money issue is closed.

## Verification and limits

- 48 focused checks plus 97 adjacent checks passed. The new behavior tests
  execute the actual receipt page with explicit no-network auth/Stripe/receipt
  ports, actual ActionForm effects with explicit hook/DOM ports, and actual tag
  and variant removal handlers. They are not claims of live SQL/provider proof.
- A read-only current-main control reproduced receipt misgrouping: an older
  buyer-owned receipt was counted in a two-order/60000-cent total for the
  10000-cent current purchase. The corrected actual-page control reads only
  primary on unknown validation; healthy same-group and foreign/buyer controls
  pass. The successful-save regression also fails against current-main source.
- Actual Next 16.4.6 Server Action/React reset integration passed in an isolated,
  empty-environment, loopback-only, no-write fixture. A map-only edit from
  artificial A=30/-97 to B=40.7/-74 retained B with exact consent off after
  refusal. The next actual POST carried B with exact consent absent. A successful
  save retained the newer Boston text draft and emitted one success event.
  A fresh tag-only removal serialized handmade and armed the guard. The map is
  an explicit artificial event port, not a real map/GPU/geolocation service.
- Full lint found one new test variable naming error, corrected with focused
  lint passing. An existing cart useEffect warning remains; no suppression was
  added. Full pristine CI must still pass.
- The inherited checkout's installed Clerk package identifies itself as
  `0.0.0-grainline-audit-lab`. Its four local auth TypeScript errors and broad
  stub-backed test attempt are **not release acceptance**. That broad attempt
  was stopped. Preserve the audit dependency setup and skip-worktree preview
  config, and use matching clean dependencies/pristine CI for final verification.

## Merge gate

Push one coherent completion update to PR #804. Require the exact resulting
head's repository-selected PostgreSQL 16/application chain, PostgreSQL 17 parity,
required `check` aggregation and every auxiliary PR workflow. Inspect only
actionable failures; do not manufacture trigger commits or bypass protection.
Merge with the normal merge-commit strategy, then verify the merge and candidate
are ancestors of fetched main and recheck the protected checkout fingerprint.
Repository main does not imply Production deployment.

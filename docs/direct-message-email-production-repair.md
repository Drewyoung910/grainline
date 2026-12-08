# Direct-message delivery repair

The deployed send action requires
`grainline_conversation_enqueue_message_email(text,text,text,text,text,text)`.
Production's previously verified predecessor has 462 applied migrations and
five pending sources; this function is missing. The Message insert and email
intent are atomic, so SQLSTATE42883 rolls back the send. Do not suppress it or
retry the Message outside the transaction.

The user explicitly authorized creating
`.github/workflows/direct-message-email-production.yml` on December8,2026.
That authorization is **creation only, not dispatch**. The workflow does not
run automatically on merge or push.

## Narrow release

- Only apply the existing, byte-pinned
  `20261201020000_enqueue_direct_message_email_outbox` migration.
- Keep the four unrelated pending Case, featured-listing, payout and Clerk
  lifecycle migrations out of Prisma's executable source tree.
- Require exact current main, its successful full push CI and all auxiliary
  push workflows, the protected Production environment, the existing owner
  identity/digest/role gate, and the exact ledger/routine predecessor.
- Run normal Prisma migrate deploy. No manual SQL plus migrate-resolve, ledger
  edits, zero-step exception, RLS activation, provider or credential change.
- Audit global grants against the installed sources with the unchanged
  Production auditor. Do not use its loopback-CI stage override in Production.
- Restore held source directories even on failure, then verify463 applied,
  the same four unrelated pending sources, and exact function source/ACLs.
- A completed target may be inspected/audited again without reapplying it;
  failed or ambiguous ledger attempts require reconciliation, not blind rerun.

## Existing evidence and remaining acceptance

The full-migrated PostgreSQL17 actual-callee proof, missing-function negative
control, Message/outbox rollback, concurrent throttle and grant-denial proof
were completed in P73 of the site's audit ledger. P77 additionally exercised
the exact462-to463 scoped Prisma transition, unchanged peer ledger rows,
repeat-deploy no-op and scoped global grant audit with a real forbidden-grant
negative control. These are disposable-database proofs, not live delivery.

The new workflow's JavaScript main/CI binding is executed by focused tests,
including stale/foreign/missing/failed run refusals. Its source-order and
secret-scope assertions are guardrails, not substitutes for database proof.

Before dispatch, obtain explicit authorization for this one Production repair
and use its reviewed exact-main release inputs. Afterward require catalog,
ledger and grant postflight plus a deliberately authorized message send/read.
A provider email attempt is a separate external effect of that acceptance;
do not send a real message or email just to manufacture a green smoke test.
Private attachments and native Safari remain separate work.

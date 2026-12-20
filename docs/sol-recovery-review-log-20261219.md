# SOL recovery review log

This log records independent review of candidate
`78502940c28d83a93ce43250216a7b6bbb98bee9` against merge base
`a50d8e63b516c59f97f80efdd36608b1069dfb53` and current review baseline
`9cd4467c0eabdb5101d03ad3cdf8a703026b11d4`.

It is intentionally stricter than the candidate's tests. A test that repeats
an implementation assumption is not independent evidence that the browser,
provider, database, or user workflow behaves that way.

## Evidence labels

- **Fact-backed:** confirmed by current source, installed framework source or
  documentation, an exercised route/component, or exact external evidence.
- **Repository inference:** follows from multiple current source contracts but
  still needs runtime acceptance where the platform matters.
- **Assumption-backed:** asserted only by candidate code, a synthetic fixture,
  or commentary. This does not ship without independent proof.
- **Decision:** product or architecture choice, not a discovered fact.
- **Hold:** useful-looking work whose dependencies or runtime proof remain open.
- **Superseded:** the candidate implementation is replaced by a smaller or
  safer extraction.

## Extracted review batches

| Batch | State | Independent review result |
| --- | --- | --- |
| Staff Case reply isolation and participant support | PR #857, exact head `418077e2391519001b553ee027199307061bda0a` | Extracted from the candidate and corrected after checking the real nonthrowing email queue helper. Focused tests, typecheck, lint and diff checks pass. Exact-head PostgreSQL 16/application CI is still required. |
| Direct-message acknowledgement after durable commit | PR #858, exact head `1451d64ad14f9b3801d5a0962b5675b79a55cdf5` | Fact-backed by the atomic message/outbox transaction, nonthrowing immediate worker, five-minute cron fallback, and installed Next 16.4.6 `after()` behavior. No provider success is claimed before acknowledgement. Exact-head PostgreSQL 16/application CI is still required. |
| Structured message-envelope safety | PR #859, exact head `5bb894aa01d811015830aa8d39f844d113a3ce65` | Extracted with a stricter public route-ID contract than the candidate. Deleted, malformed and mismatched structured messages cannot expose stale storage payloads or dead actions. Exact-head PostgreSQL 16/application CI is still required. |
| Basic message interaction guardrails | local Batch 4 branch | Small extraction only: Safari IME fallback, repeated-Enter suppression, and a non-navigable current conversation row that keeps the authoritative unread count until a later inbox response confirms the read. Direct event and rendered-component tests pass. |

Green source tests do not authorize a Production database change, provider
change, feature-flag activation, merge, or deploy.

## Messaging commit review

| Candidate commit | Disposition | Evidence and reason |
| --- | --- | --- |
| `67d739651` | partial ship | The two-line composer change is independently valid: Safari may surface composition as key code 229. Batch 4 adds direct event coverage and also blocks repeated Enter before pending state paints. The listing and pickup portions remain separate review work. |
| `813016c69` | hold / revise | This is a 27-file notification and read-receipt architecture change, not a polling cleanup. Account hints, cross-tab broadcasts, header polling, read timing and list refreshes move together. Synthetic hook fixtures do not establish browser lifecycle behavior. Review smaller contracts separately. |
| `67d236d1f` | hold / split | Contains useful account-switch and filter preservation ideas, but also couples archive actions, inbox URL ownership, search drafts and the private composer. The account-bound server checks are worth extracting only with their actual route consumers. |
| `b6da85adb` | hold | Partial private-image recovery depends on private object storage, exact viewer/conversation key validation, feature activation and authenticated smoke evidence. Those gates are not satisfied merely because the picker fixture passes. |
| `1b879a33e` | hold / revise | Strict cursor/page parsing and retryable history are promising. The combined stream, read, history, scroll and duplicate-delivery state machine needs browser-level sequencing evidence before adoption. |
| `44330bcb7` | hold / revise | Strict inbox response parsing is sound in principle, but the candidate rewrites debounce, focus, online, breakpoint and abort ownership together. Its fixture supplies an artificial timer/browser rather than proving actual navigation and resize behavior. |
| `a2337ebc5` | hold | Preserving locally loaded history across an identical server refresh is useful, but full-payload `JSON.stringify` comparison and stream replacement semantics require measured real-thread behavior. Do not treat the fixture as performance or lifecycle proof. |
| `353785318` | hold / split | Account-bound custom-request confirmation and server-derived listing context are useful. Archive/draft reconciliation, responsive action replacement and private upload state are unrelated and must not be shipped as one unit. |
| `99beb923b` | hold / revise | The candidate changes timeout, visibility, activity and idle polling semantics together. The fake-timer test proves its own schedule, not browser suspension/wakeup behavior. Keep the present polling contract until separately exercised. |
| `8418ad8fc` | hold | Server-first reply reconciliation and 15-second recovery are tightly coupled to the unaccepted stream/read architecture. Useful cases should be retained as acceptance scenarios, not accepted as implementation proof. |
| `8322eebf7` | hold | Assumes and locally reconciles archive clearing after a message insert. The exact database mutation and replay ordering must be independently verified before adopting the client state transition. |
| `0b6267558` | hold | Replaces a server refresh with a local archive context and cursor-time comparison. This can preserve scroll position but creates a second archive-state authority; it needs real database and reconnect evidence. |
| `94f44b915` | partial ship / hold | Batch 4 extracts only current-row nonnavigation and truthful unread display. Installed Next 16.4.6 source confirms native `replaceState` copies its router internals for application state, correcting an initial review suspicion. The custom Back/Forward guard still needs browser acceptance. |
| `30a572d7b` | hold | Interrupted upload recovery is thoughtful but remains gated by private-storage/provider readiness. Its same-render state transition also deserves refactoring before adoption. |
| `929c0e836` | superseded by split batches | The durable acknowledgement behavior is PR #858; structured envelope retirement is PR #859. The remaining cumulative message rewrite is not approved through association. |

## Explicit non-conclusions

- Candidate source assertions are not proof that a Production function,
  migration, bucket, provider setting or feature flag exists.
- A synthetic `window`, timer, history stack, EventSource or hook runner is not
  physical Safari or browser navigation acceptance.
- A local archive badge is not database truth unless the exact insert/archive
  transaction and reconnect ordering are proven.
- A successful upload fixture is not proof of private object authorization,
  signed-view delivery or cleanup behavior.
- No unreviewed file inherits approval because it shares a commit with an
  extracted fix.


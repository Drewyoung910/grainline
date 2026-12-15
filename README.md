# Grainline

Grainline is a US-only woodworking marketplace built with Next.js, Prisma, Clerk, Stripe Connect, Shippo, Cloudflare R2, Resend, Upstash Redis, OpenAI, and Sentry.

The product supports seller shops, listings with variants, cart and embedded Stripe checkout, stock reservation, custom orders, messaging, reviews, cases/refunds, shipping labels, AI listing review, blog content, SEO city pages, admin moderation, notifications, and production monitoring.

## Local Setup

1. Install dependencies:

```bash
npm ci
```

2. Create environment files:

```bash
cp .env.example .env
```

Fill the required values in `.env`. Do not commit real secrets.

3. Generate Prisma Client:

```bash
npx prisma generate
```

4. Run database migrations against the configured database:

```bash
npx dotenv-cli -e .env -- npx prisma migrate deploy
```

5. Start the dev server:

```bash
npm run dev
```

Open `http://localhost:3000`.

## Verification

Run these before committing production changes:

```bash
npx prisma validate
npx prisma generate
npx tsc --noEmit --incremental false
npm run lint
npm run build
```

`npm run lint` is expected to pass with warnings until the remaining warning backlog is cleaned up.

## Deployment

Production is deployed on Vercel and aliased to `https://thegrainline.com`.

Typical production flow:

```bash
git status --short
npx dotenv-cli -e .env -- npx prisma migrate deploy
git push origin main
npx vercel --prod
```

If a Prisma migration has already been applied in production, do not rename its migration directory. Prisma stores migration names in `_prisma_migrations`; renaming an applied directory can make Prisma try to replay schema changes.

## Operational Docs

| I need to… | Start here |
| --- | --- |
| Understand a request, payment or shipment | [Architecture](docs/architecture.md) and [project contracts](CLAUDE.md) |
| Find an issue or a candidate fix | [Open findings](audit_open_findings.md) and [how to record a change](docs/maintainability-plan.md#tracking-a-fix-through-release) |
| Check why an issue was closed | [Verified closures](audit_closed.md) and [historical evidence](CLOSED_AUDIT_HISTORY.md) |
| Respond to an incident or roll back | [Operations runbook](docs/runbook.md) and [RLS operator guide](docs/rls-operator-guide.md) |
| Decide whether a release is ready | [Launch checklist](docs/launch-checklist.md), [deferred work](docs/deferred-launch-backlog.md) and [legal risks](docs/legal-risk-register.md) |
| Review security or maintainability | [Hardening plan](docs/security-hardening-plan.md), [security review notes](docs/security-audit-log.md) and [maintenance plan](docs/maintainability-plan.md) |
| Configure a development environment | [Environment variable examples](.env.example) |

For live status, verify the deployed commit, database release evidence and feature flags. A dated report describes the snapshot its author tested.

## Current Launch Notes

- Keep admin PIN enabled as an extra staff gate, and complete the Clerk/admin MFA evidence items in `docs/launch-checklist.md` before live operations. Do not treat the PIN as a substitute for provider/account MFA.
- Clerk and Stripe production webhooks must be configured in their dashboards before live payments.
- Rotate any database credentials that were exposed in terminal output.
- Attorney/business decisions remain for final Terms/Privacy wording, money-transmitter analysis, and INFORM Consumers Act scope. Clickwrap and age-attestation are implemented technically, but counsel should still review wording.

# Database

Open Fieldwork keeps all business data in PostgreSQL, accessed from the API through Prisma. The schema changes only through versioned SQL migrations, many of which add constraints and triggers that protect money, states and company ownership inside the database itself.

## Components

| Item           | Where                                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database       | PostgreSQL. The local `compose.yaml` runs PostgreSQL 17 on `127.0.0.1:55432` (`POSTGRES_PORT` changes the port) with database and user `open_fieldwork`. |
| Connection     | `DATABASE_URL`, for example `postgresql://open_fieldwork:<password>@127.0.0.1:55432/open_fieldwork?schema=public`.                                       |
| ORM            | Prisma 6.19.3: `prisma` CLI and `@prisma/client` pinned to the same version in `packages/database`.                                                      |
| Schema         | `packages/database/prisma/schema.prisma`                                                                                                                 |
| Migrations     | `packages/database/prisma/migrations/<YYYYMMDDNNNN>_<name>/migration.sql`                                                                                |
| Seed           | `packages/database/prisma/seed.ts`                                                                                                                       |
| Access in code | `PrismaService` in `apps/api/src/common/prisma.ts`; only the API connects to the database.                                                               |

The Prisma client is generated with `pnpm db:generate` (`prisma generate`); builds and the Docker image do this before compiling the API.

## Migrations

### Naming

Each migration directory is named `<date><sequence>_<name>`, for example `202610200113_email_feedback`: an eight-digit date followed by a four-digit sequence number that increases across the whole chain. Documentation refers to migrations by that sequence number ("migration 113").

### Conventions

- **One new migration per schema change.** Write the SQL in a new directory and update `schema.prisma` to match.
- **Never edit an applied migration.** Prisma records each migration's checksum, and installations have already applied it. Fix mistakes with a new, corrective migration.
- **Never run `prisma db push`, `prisma migrate dev` or `prisma migrate reset` against a database that matters.** The migrations contain SQL that `schema.prisma` cannot express: `CHECK` constraints (from the initial migration on), partial unique indexes (for example one running timer per employee in migration 005), composite company foreign keys, and PL/pgSQL functions and triggers (from migration 010 on). `db push` and `migrate dev` compare the database with `schema.prisma` and would drop or never create those objects; `migrate reset` deletes all data. The workspace scripts only generate the client, deploy migrations and seed.
- **Database rules back up API rules.** Triggers and checks guard money totals, document states, deletions, sealed files and company ownership, for example `fieldwork_quote_acceptance_guard` (migration 016) keeps an accepted quote's terms from changing, and `invoice_delivery_append_only` keeps invoice delivery history append-only.
- **Existing rows stay valid.** A migration that adds a rule decides explicitly what happens to rows created before it (a default, a backfill, or leaving historical values unknown); feature contracts note this, for example "rows created before migration 022".

### Function and trigger names

Database functions created by migrations keep the historical `fieldwork_` prefix, for example `fieldwork_quote_acceptance_guard`, `fieldwork_invoice_status_guard` and `fieldwork_check_invoice_paid`. They are created by applied migrations, so renaming them would mean rewriting migration history. New functions may follow the same prefix for consistency.

### Applying migrations

| Command                                        | What it runs                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `pnpm db:migrate`                              | `scripts/database.mjs migrate` with `.env` loaded, which runs `prisma migrate deploy` in `@open-fieldwork/database` |
| `tools` image (default command)                | `prisma migrate deploy` with the container's `DATABASE_URL`                                                         |
| `migrate` service in `deploy/compose.app.yaml` | The `tools` image; the API container starts only after it succeeds                                                  |
| `pnpm test:integration`                        | `prisma migrate deploy` against the separate `open_fieldwork_test_<n>` databases before the suites run              |

`prisma migrate deploy` applies pending migrations in order and records them in the `_prisma_migrations` table. It never generates migrations, drops data or asks questions, so it is safe to run on every deployment. Take a backup first ([backup and restore](../operations/backup-and-restore.md), [upgrades](../operations/upgrades.md)).

### Migration guard tests

`tests/migrations/*.mjs` check that migrations upgrade **populated** databases safely. Each script:

1. requires a loopback `DATABASE_URL` and the local PostgreSQL container (`MIGRATION_TEST_CONTAINER` names another one);
2. creates an exactly named, disposable database, never the main or integration database;
3. applies the chain up to the migration under test, inserts representative data, then applies that migration;
4. checks that existing rows are preserved or converted as intended and that the new constraints reject invalid writes;
5. drops the database, verifies it is gone, and writes a JSON result to `test-results/evidence/<name>-migration.json`.

`tests/migrations/fresh-chain.mjs` applies the whole chain twice to an empty database (the second run must apply nothing) and compares the result with `schema.prisma`. The only differences it allows are the SQL-only constraints and indexes that Prisma cannot model, and relations that the database backs with a stricter foreign key, such as one that includes the company.

`pnpm test:migrations` runs all of them, several at a time, after `pnpm infra:up`; `pnpm test:migrations deposits crews` runs those with a word in their name. CI runs them all. A new migration that changes existing data or adds constraints should come with its own guard script.

## Seeding

`pnpm db:seed` runs `prisma/seed.ts` (through `tsx`) with `.env` loaded. The `seed` service in `deploy/compose.app.yaml` (profile `bootstrap`) runs the same script in the `tools` image.

| Variable                   | Rule                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `BOOTSTRAP_ADMIN_PASSWORD` | Required, at least 12 characters; a value still starting with the `CHANGE_ME` placeholder is refused. `pnpm setup:env` generates one. |
| `BOOTSTRAP_ADMIN_EMAIL`    | The first administrator's email; default `admin@open-fieldwork.local`.                                                                |
| `BOOTSTRAP_COMPANY_NAME`   | Default `My Company`.                                                                                                                 |
| `BOOTSTRAP_CURRENCY`       | Three-letter ISO 4217 code; default `USD`.                                                                                            |
| `BOOTSTRAP_TIME_ZONE`      | IANA time zone; default `UTC`.                                                                                                        |

- The seed creates the single company (id `main-company`), eight lead sources (Referral, Google, Facebook, Instagram, Flyer, Vehicle wrap, Event, Other) and the administrator with that password (scrypt hash).
- Every record is upserted: running the seed again never overwrites existing records or passwords.

`pnpm demo:seed` is separate. It fills an empty company with made-up clients, jobs, quotes and invoices through the REST API of a running development installation, so every business rule applies to them, and it refuses to run when `NODE_ENV=production`.

The company's currency can change in company settings (it follows the chosen country) only until the first quote, job or invoice exists, so set `BOOTSTRAP_CURRENCY`, or choose the country, before creating them.

## Money

- Amounts are integers in minor units ("cents"): columns and API fields ending in `Cents` (`INTEGER`). Every currency is kept in hundredths.
- Tax rates and percentage discounts are integers in basis points (`taxBps`, `discountBps`; 10000 = 100%).
- Quantities are `DECIMAL(12,3)` with at most three decimal places.
- Totals are calculated only on the server (`apps/api/src/common/money.ts`) with integer arithmetic: line totals round half away from zero, and percentages round half up to a cent. A single line's unit price is limited to ±100,000,000 minor units.
- Stored totals are what documents print; PDFs and reports never recalculate historical values. Database checks verify totals and balances (for example `fieldwork_check_quote_totals` and `fieldwork_check_invoice_paid`).
- Each company has one currency (`Company.currency`); amounts are never converted.

## Transactions, concurrency and idempotency

- **Serializable transactions.** Workflows that read and then write (payments, numbering, conversions, reminders, invoicing, uploads) run in `PrismaService.serial()`: a `SERIALIZABLE` transaction with a 10-second default timeout, retried up to four attempts on serialization failures, deadlocks (`40001`, `40P01`) and unique conflicts. If the retries run out, the API answers 409 "Concurrent update; retry the request" (a persistent unique conflict is returned as 409 "A record with this identifier already exists").
- **Numbering.** Quote, job and invoice numbers come from per-company counters (`nextQuote`, `nextJob`, `nextInvoice`) incremented inside the same transaction.
- **Optimistic versions.** Records edited from several screens (time entries, expenses, checklists, reminders, invoicing plans, deposits) carry a `version` that each update must match.
- **Idempotency keys.** Creates that may be retried, including offline sync, accept an `idempotencyKey` (8 to 150 characters). The first result is stored, with a fingerprint of the request, in a mutation table (`TimeMutation`, `ExpenseMutation`, `ReminderMutation`, `InvoicingMutation`) or as a unique key on the created record. A retry with the same key returns that result; the same key with different content is refused with 409.
- **Audit and outbox in the same transaction.** `record()` writes `AuditLog` and `enqueue()` writes `OutboxEvent` inside the business transaction, so a change, its audit entry and its email either all commit or none do ([overview](overview.md#background-processing), [security](security.md#audit-log)).

## Company scoping

Every business table has a `companyId` column, and queries filter by the signed-in user's company. An installation holds one company; see [security](security.md#company-scoping).

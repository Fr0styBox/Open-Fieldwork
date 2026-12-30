# Changelog

All notable changes to Open Fieldwork are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and version numbers follow
[Semantic Versioning](https://semver.org).

Until version 1.0, a new minor version (0.2, 0.3 …) may contain changes that need action from operators or API users. They
are marked **Breaking** and explained. Patch versions (0.1.1 …) contain only fixes.

## [Unreleased]

## [0.1.0] - 2026-12-30

The first public release.

### Added

- Clients with properties, contacts, tags, lead sources and custom fields; import, export and merging of duplicates.
- Requests, online request forms, online booking and assessments.
- Quotes with optional items, discounts, taxes, deposits, templates, kept versions and online approval; a sales pipeline.
- One-off and repeating jobs, a calendar with drag and drop, crews, tasks, events, checklists, job costing and signatures.
- Field screens that work offline, timers, timesheets with approval, and expenses with receipts.
- Invoices, batch and progress invoicing, repeating plans, recorded payments, refunds, statements and reminders.
- A client portal with links instead of passwords.
- Roles, detailed office permissions, two-step sign-in and an audit log.
- Reports with CSV export, an insights dashboard, revenue goals and automation rules.
- Docker Compose set-up for self-hosting, and `pnpm quickstart` for a local copy with demo data.

### Known limitations

- Online payments work only with the simulated gateway. No real payment provider is included.
- See the [product overview](docs/product/overview.md#current-limitations) for the rest.

[Unreleased]: https://github.com/niyasnext/Open-Fieldwork/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/niyasnext/Open-Fieldwork/releases/tag/v0.1.0

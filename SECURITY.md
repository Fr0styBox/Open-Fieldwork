# Security Policy

Open Fieldwork stores business records, customer contact details, invoices and payments. We take vulnerabilities
seriously and appreciate responsible disclosure.

## Supported versions

Security fixes go into the latest release and the `main` branch. Older releases do not get separate fixes; please upgrade.

| Version        | Supported |
| -------------- | --------- |
| Latest release | Yes       |
| `main` branch  | Yes       |
| Older releases | No        |

## Reporting a vulnerability

**Do not open a public issue, discussion or pull request for a security problem.**

Use GitHub's private form: [Report a vulnerability](https://github.com/niyasnext/Open-Fieldwork/security/advisories/new) (also under
**Security → Report a vulnerability** on the repository page). Only the maintainers can see what you send, and we can
discuss and fix the problem together there. You need a GitHub account; the project publishes no email address.

Please include:

- the affected component (API, web app, database migration, Docker configuration …) and version or commit;
- steps to reproduce, a proof of concept, or the request and response that shows the problem;
- the impact you expect (for example data from another company, privilege escalation, stored script injection);
- whether the issue is already public anywhere.

## What to expect

- An acknowledgement within **5 working days**.
- A first assessment, with the severity, within **10 working days**.
- Regular updates while we prepare a fix. We aim to release fixes for critical and high-severity problems within 30 days.
- Credit in the release notes if you want it, once a fix is available.

Please give us a reasonable time to fix the problem before you disclose it publicly, and avoid accessing, changing or
deleting data that is not yours while you investigate. Test only against an installation you run yourself.

## Scope

In scope: the code in this repository (`apps/api`, `apps/web`, `packages/database`, the Dockerfile and Compose files,
scripts and documentation that would lead an operator to an insecure setup).

Out of scope: installations run by third parties, vulnerabilities in dependencies that are already public and tracked
upstream (please still tell us if Open Fieldwork is affected in a non-obvious way), social engineering, and
denial-of-service through traffic volume.

## Operator security guidance

See [docs/architecture/security.md](docs/architecture/security.md) for the security model and
[docs/operations/security-updates.md](docs/operations/security-updates.md) for how to keep an installation up to date.

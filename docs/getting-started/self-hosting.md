# Self-hosting

This guide runs Open Fieldwork on a Linux server with Docker Compose: PostgreSQL, S3-compatible storage, the API and the
web app as containers on one host. It needs no external services; email, maps and online payments are optional.

## Requirements

- A Linux server (2 vCPU and 4 GB RAM are comfortable for a small team; building the images needs about 4 GB RAM) with
  Docker Engine 24+ and the Compose v2 plugin.
- A domain name and a TLS-terminating reverse proxy (Caddy, nginx, Traefik or a load balancer).
- Node.js 22.12+ on the machine where you generate the configuration (only `scripts/setup-env.mjs` needs it; you can
  also write `.env` by hand from `.env.example`).
- Optional: an SMTP relay or Amazon SES for email; an S3 bucket if you prefer managed storage to the bundled SeaweedFS.

## 1. Get the code and create the configuration

```bash
git clone https://github.com/niyasnext/Open-Fieldwork.git open-fieldwork
cd open-fieldwork
git checkout <release-tag>        # use a release, not an arbitrary commit
node scripts/setup-env.mjs        # generates .env with unique passwords and keys
```

Edit `.env` and set at least:

```dotenv
NODE_ENV=production
BOOTSTRAP_ADMIN_EMAIL=you@your-company.example
BOOTSTRAP_COMPANY_NAME=Your Company
BOOTSTRAP_CURRENCY=USD            # ISO 4217
BOOTSTRAP_TIME_ZONE=America/New_York
DEPLOY_WEB_ORIGIN=https://fieldwork.your-company.example
DEPLOY_S3_PUBLIC_ENDPOINT=https://files.your-company.example
```

`.env` holds every secret (database password, storage key, administrator password, MFA key). Keep it readable only by
the operator (`chmod 600 .env`) and back it up securely. Never commit it. The full list of settings, including email,
maps and storage options, is in the [configuration reference](configuration.md).

## 2. Build and start

```bash
docker compose -f compose.yaml -f deploy/compose.app.yaml --profile app up -d --build --wait
```

This builds three images (`open-fieldwork-api`, `open-fieldwork-web`, `open-fieldwork-tools`), starts PostgreSQL,
storage and Mailpit, applies all database migrations with the one-shot `migrate` container, then starts the API and the
web app. Containers run as a non-root user with dropped capabilities; the API filesystem is read-only.

## 3. Create the first administrator

```bash
docker compose -f compose.yaml -f deploy/compose.app.yaml --profile bootstrap run --rm seed
```

The seed creates the company and the administrator from `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD`. It is
safe to run again: existing records and passwords are never changed. After signing in, change the password if the
generated one was shared anywhere, and enable two-step sign-in (needs `MFA_ENCRYPTION_KEY`, which `setup-env` generates).

## 4. Put a reverse proxy in front

The web container listens on `127.0.0.1:3100` and forwards `/api/v1` to the API internally. Expose it through HTTPS, for
example with Caddy:

```caddyfile
fieldwork.your-company.example {
    header Strict-Transport-Security "max-age=31536000"
    reverse_proxy 127.0.0.1:3100
}

# Browsers upload and download files directly from storage with signed URLs.
files.your-company.example {
    reverse_proxy 127.0.0.1:59000
}
```

- The proxy must append the client address to `X-Forwarded-For` or replace the header (Caddy replaces it by default; with nginx use
  `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`). Rate limits count requests per client address.
- `DEPLOY_WEB_ORIGIN` must equal the public web address exactly; the API refuses state-changing requests from any other
  origin.
- `DEPLOY_S3_PUBLIC_ENDPOINT` must be the address browsers use for storage. With managed S3 instead of the bundled
  storage, see [storage](../features/storage.md).
- Keep PostgreSQL (55432), storage (59000) and Mailpit (51025/58025) on loopback; never publish them directly.

## 5. Configure email

By default the containers use `MAIL_MODE=disabled`: messages are queued but not sent. To send email set, for example:

```dotenv
DEPLOY_MAIL_MODE=smtp
DEPLOY_SMTP_HOST=smtp.your-provider.example
DEPLOY_SMTP_PORT=587
DEPLOY_SMTP_SECURE=starttls
DEPLOY_SMTP_USER=...
DEPLOY_SMTP_PASSWORD=...
DEPLOY_MAIL_FROM=Your Company <billing@your-company.example>
```

then `docker compose -f compose.yaml -f deploy/compose.app.yaml --profile app up -d --wait`. See
[mail delivery](../features/mail-delivery.md) for SES, sender addresses, allowlists and holding mail.

## 6. Verify

```bash
curl -fsS https://fieldwork.your-company.example/api/v1/health
docker compose -f compose.yaml -f deploy/compose.app.yaml --profile app ps
```

Sign in, create a client, upload a file to a note (checks storage) and send a test quote to yourself (checks email).

## Operating the installation

- [Backups and restore](../operations/backup-and-restore.md) — set this up before you enter real data.
- [Upgrades](../operations/upgrades.md)
- [Monitoring and logs](../operations/monitoring-and-logs.md)
- [Security updates](../operations/security-updates.md)
- Recommended in production: `DEPLOY_UPLOAD_CLEANUP=on` (the default in the container setup).

## Without Docker

You can also run the API (`node apps/api/dist/main.js`) and web app (`next start`) as services with your own PostgreSQL
17 and S3-compatible storage: build with `pnpm build`, apply migrations with `pnpm db:migrate`, seed once with
`pnpm db:seed`, and provide the same environment variables. The Dockerfile documents the exact steps.

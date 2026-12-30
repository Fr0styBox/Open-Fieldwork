# Provider integrations

Open Fieldwork talks to outside services (object storage, email, maps, payments) only through provider boundaries in the API, each switched on by deployment settings. Everything optional is off by default, test-only providers refuse to start in production, and a missing provider never breaks unrelated features.

This document describes the boundaries and their settings; each feature contract has the details. All settings are environment variables read by the API ([configuration](../getting-started/configuration.md)).

## Summary

| Capability                   | Setting                                                   | Default                                  | Test-only modes                     | Feature contract                                                                   |
| ---------------------------- | --------------------------------------------------------- | ---------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------- |
| Object storage               | `S3_ENDPOINT` or `S3_REGION`, plus bucket and credentials | Not configured: file features answer 503 | —                                   | [storage](../features/storage.md), [upload cleanup](../features/upload-cleanup.md) |
| Email                        | `MAIL_MODE`: `disabled`, `local`, `smtp`, `ses`           | `disabled`: emails wait in the outbox    | `local` (Mailpit only)              | [mail delivery](../features/mail-delivery.md)                                      |
| Bounces and complaints       | `SES_FEEDBACK_TOPIC_ARNS`                                 | Off                                      | —                                   | [email feedback](../features/email-feedback.md)                                    |
| Maps, geocoding, drive times | `MAPS_MODE`: `off`, `fake`, `google`                      | `off`                                    | `fake` (refused in production)      | [maps](../features/maps.md)                                                        |
| Online payments              | `PAYMENTS_MODE`: `off`, `simulated`                       | `off`                                    | `simulated` (refused in production) | [payments](../features/payments.md)                                                |
| WhatsApp                     | None                                                      | Always available                         | —                                   | [WhatsApp](../features/whatsapp.md)                                                |

An invalid value for `MAPS_MODE`, `PAYMENTS_MODE`, `SES_FEEDBACK_TOPIC_ARNS` or the storage settings stops the API at start-up, with a message that names the variable but never its value. A mail setting that is missing or wrong turns sending off and shows the reason to staff instead.

## Conventions

These rules apply to every provider boundary in `apps/api/src`:

1. **One boundary per capability.** Business code works with Open Fieldwork's own types (a message to send, a file to store, a checkout to create) and never with a vendor SDK, credential or response shape. An adapter translates. Current boundaries: `StorageService` (`storage/storage.module.ts`), `LocalMailAdapter` with `LocalMailMessage` (`communications/local-mail.adapter.ts`, which also implements the SMTP relay and SES modes), `MapsProvider` (`maps/maps-provider.ts`) and `PaymentProvider` (`payments/payment-provider.ts`).
2. **Declared capabilities.** An adapter states what it supports, for example maps `geocode`, `driveTimes`, `tiles` and `test`, or payments `card`, `bank`, `refunds`, `savedMethods`, `payouts` and `test`, and callers check before using a feature.
3. **Two kinds of configuration.** Infrastructure (endpoints, keys, credentials, modes) comes from the deployment environment and is never an application setting. Business choices (whether the company accepts online payments, sender display name, Reply-To, document wording) are company settings and never hold credentials. Provider accounts are per installation; there are no per-company provider accounts.
4. **Secrets** are never committed, logged, returned to the browser or stored in the database. Provider errors are reduced to safe codes before they reach users, logs or the database.
5. **Honest state.** A request sent is not an outcome. Statuses say what happened: captured by the local sandbox (`DELIVERED_LOCAL`), accepted by the relay or SES (`DELIVERED`), bounced, paid. A payment is recorded only when the provider confirms it; test results are labeled as tests.
6. **External calls** have timeouts. Webhooks are verified by signature with a freshness window, recorded once by the provider's event id, and applied idempotently. Reconciliation asks the provider about anything still pending. Financial operations are never retried blindly or switched to another provider.
7. **Optional means optional.** A provider that is not configured shows a clear "not configured" state (503 with a reason, or a message on screen), and workers that do other work keep running.

## Object storage

`StorageService` uses the AWS SDK S3 client with presigned URLs. Two layouts are supported (`storage/storage-config.ts`):

- **An S3-compatible store** (the local SeaweedFS, MinIO or similar): `S3_ENDPOINT`, optionally `S3_PUBLIC_ENDPOINT` (the address browsers use for signed URLs), `S3_REGION` (default `us-east-1`), path-style addresses and static keys.
- **AWS S3:** no endpoint, the bucket's `S3_REGION`, virtual-hosted addresses, and either static keys or the AWS default credential chain (for example an instance role).

Other settings: `S3_BUCKET` (default `open-fieldwork`); `S3_ACCESS_KEY` and `S3_SECRET_KEY` (both or neither); `S3_KEY_PREFIX` to place every object under one prefix of a shared bucket (lower-case path segments ending in `/`; the database keeps keys without the prefix); `S3_MANAGE_BUCKET` (default `true`).

- With `S3_MANAGE_BUCKET=true` the API creates a missing bucket on first use (naming its region outside `us-east-1`) and sets its CORS rule: `PUT` from the `WEB_ORIGIN` origins, headers `content-type` and `x-amz-*`, exposing `ETag`. Use this for a dedicated local or self-hosted bucket.
- With `S3_MANAGE_BUCKET=false` the operator owns the bucket and its CORS rule, and the API sends no bucket commands. A key prefix requires `false`.
- Object permissions needed: put and get objects (get also covers the `HEAD` checks), and delete objects when upload cleanup is on (`UPLOAD_CLEANUP=on`). On AWS S3, also grant `s3:ListBucket` limited to the prefix, so that a missing object answers 404 instead of 403; the API never lists the bucket.
- Signed upload URLs last 5 minutes and download URLs 60 seconds. The bucket stays private. Upload checks and sealing: [security](security.md#files).
- Without storage settings, file features answer 503 "File storage is not configured"; everything else works.

`deploy/compose.app.yaml` points the API at the bundled SeaweedFS (`http://storage:8333`) unless `DEPLOY_S3_ENDPOINT` overrides it.

## Email

The outbox worker sends email through one adapter in one of four modes (`communications/mail-config.ts`):

| `MAIL_MODE`                          | Behavior                                                                                                                                                                                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| unset, `disabled` or any other value | Nothing is sent; emails wait in the outbox as `PENDING`.                                                                                                                                                                                                      |
| `local` (alias `sandbox`)            | Mailpit only. `SMTP_HOST` must be loopback or `mailpit` and `SMTP_PORT` 1024 to 65535 (default `127.0.0.1:51025`). Subjects get a `[Local sandbox]` prefix and a fixed sender; outcome `DELIVERED_LOCAL`. For development and tests.                          |
| `smtp`                               | Any SMTP relay: `SMTP_HOST`, `SMTP_PORT` (default 587), `SMTP_SECURE` (`starttls` default, `tls`, or `none` for a relay on the same machine only), `SMTP_USER` and `SMTP_PASSWORD` (both or neither). Outcome `DELIVERED` when the relay accepts the message. |
| `ses`                                | The Amazon SES API in `SES_REGION`, with credentials from the AWS default credential chain. Outcome `DELIVERED` when SES accepts the message.                                                                                                                 |

`smtp` and `ses` also need:

- `MAIL_FROM`: the verified sender, `Name <address>` or an address. `MAIL_SYSTEM_FROM` optionally gives account-security email (password resets, two-step sign-in notices) its own sender.
- `MAIL_ALLOWED_RECIPIENT_DOMAINS`: comma-separated domains. **Required unless `NODE_ENV=production`**; mail to other domains is refused. In production it is optional and, when set, still restricts recipients.
- `MAIL_SEND_FROM`: an ISO date and time. Emails queued before it stay held in the outbox for review, so a backlog collected while mail was off is not sent by accident.

A missing or wrong setting turns sending off and shows the reason in `GET /api/v1/communications`. Messages carry a plain-text part and, when the company has a logo, an HTML part with the logo inline. Delivery is at least once with a stable Message-ID.

**Bounces and complaints** are supported for Amazon SES through Amazon SNS (`communications/email-feedback.ts`). Set `SES_FEEDBACK_TOPIC_ARNS` to up to 10 SNS topic ARNs and subscribe `https://<site>/api/v1/webhooks/email/ses` to them; the API confirms the subscription. Each message must come from a listed topic, be at most an hour old and carry a valid SNS signature, checked against SNS's certificate fetched from an SNS host. No AWS credentials are needed. Unset, the webhook answers 503 `EMAIL_FEEDBACK_NOT_CONFIGURED`. Permanent bounces and complaints (other than `not-spam`) suppress the address for future email. The operator creates the SES identity, the SNS topic and the subscription in the AWS account. This adapter is tested with signed test messages but not against a live SES account.

## Maps

`MapsProvider` has two adapters (`maps/google-maps.adapter.ts`, `maps/fake-maps.adapter.ts`):

- `MAPS_MODE=off` (default): no map and no lookups. Staff can still place pins by entering coordinates.
- `MAPS_MODE=fake`: made-up test locations with no network calls, labeled as tests. **Refused when `NODE_ENV=production`.**
- `MAPS_MODE=google`: Google Maps Platform. `GOOGLE_MAPS_SERVER_KEY` (Geocoding API and Routes API, used only by the API, with an 8-second timeout per call) and `GOOGLE_MAPS_BROWSER_KEY` (Maps JavaScript API, sent to browsers by design; restrict it to the site in Google Cloud) are required; `GOOGLE_MAPS_MAP_ID` is optional.

Provider coordinates and "not found" results are deleted after 30 days and looked up again; pins placed by hand are kept. The background sweep runs every `MAPS_SWEEP_INTERVAL_MS` ([overview](overview.md#background-processing)). Client addresses are sent to Google when geocoding. See [maps](../features/maps.md) for privacy and cost notes.

## Online payments

`PaymentProvider` (`payments/payment-provider.ts`) is provider-neutral: create a checkout, verify a webhook, fetch a checkout for reconciliation.

- `PAYMENTS_MODE=off` (default): clients cannot pay online.
- `PAYMENTS_MODE=simulated`: a gateway inside the API for development and tests (`payments/simulated-gateway.ts`). It never moves money. Checkouts open the app's own `/test-checkout/<session>` page, where the tester pays, declines or cancels; the gateway then posts a signed webhook to the API. Sessions live in process memory. `PAYMENTS_SIMULATED_WEBHOOKS=off` holds the webhooks back to exercise reconciliation. **Refused when `NODE_ENV=production`.**
- The company must also turn on online payments (`acceptOnlinePayments`) in its settings.

Webhooks arrive at `POST /api/v1/webhooks/payments/:provider`. They are verified against the exact raw body (signature `t=<unix seconds>,v1=<HMAC-SHA256>`, accepted for 5 minutes), recorded once by event id, and applied through the same rules as staff-recorded payments. Pending payments are reconciled with the provider every 5 minutes unless `PAYMENTS_RECONCILE=off`. A confirmed amount that would overpay is held for staff review instead of being applied.

**No real payment provider adapter is included.**

### Adding a payment provider

1. Write an adapter in `apps/api/src/payments/` that implements `PaymentProvider` (`payment-provider.ts`):
   - `createCheckout` opens a hosted checkout at the provider for the amount, currency and return addresses it is given,
     and passes Open Fieldwork's own payment id as the reference;
   - `verifyWebhook` checks the signature against the exact raw body, refuses old messages, and translates the event into a
     `ProviderEvent`. It throws `PaymentProviderError('SIGNATURE')` when the check fails;
   - `fetchCheckout` returns the provider's own view of a checkout. Reconciliation uses it when a webhook never arrives.
2. Add the mode to `paymentsModes` and check its settings in `paymentsConfig`, so that a missing key stops the API at
   start-up with a clear message. Keys and the webhook secret come only from the environment.
3. Create the adapter where `simulated` is created today (`online-payments.service.ts`).
4. Leave the rest alone. Recording a payment, preventing duplicates, holding an amount that would overpay, receipts and
   the audit trail are already provider-neutral.
5. Test it like the simulated gateway: signature, repeated events, wrong amounts, and a lost webhook. The provider's own
   test mode must never be reachable with `NODE_ENV=production`.
6. Document the settings in the [configuration reference](../getting-started/configuration.md), `.env.example` and
   `deploy/compose.app.yaml`, and say on the [online payments](../features/payments.md) page how it was tested.

## WhatsApp

Manual click-to-chat only (`communications/whatsapp.ts`). `POST /api/v1/whatsapp/messages` returns the client's number in E.164 form, a prepared message and a `wa.me` link; the staff member reviews the message and sends it in WhatsApp themselves. Open Fieldwork records `whatsapp.opened` in the audit log and never records a message as sent or delivered. No provider, account or setting is involved.

## Other outbound connections

- The API's outbound connections are the configured storage endpoint, the SMTP relay or SES, the SNS certificate and subscription addresses, and the Google Maps APIs. The simulated gateway posts to the API's own loopback address.
- In the browser, the web app loads the Google Maps JavaScript API only when `MAPS_MODE=google`, and links to Google Maps search and directions. It uses no CDNs, analytics or web fonts; PDFs embed bundled Noto fonts.
- Telemetry: Next.js telemetry is disabled in the Docker images and CI, and the bundled SeaweedFS runs with telemetry off. Host runs of `pnpm dev` and `pnpm build` and the Prisma CLI keep those tools' defaults; set `NEXT_TELEMETRY_DISABLED=1` to turn off Next.js telemetry.

## Not implemented

- Payment provider adapters, refunds through a provider (a refund made in the provider's dashboard can be recorded as an offline refund), saved payment methods, bank (ACH) payments, payouts, recurring charges and card-present payments.
- Text messages (SMS) and automated WhatsApp (templates, webhooks, two-way inbox). Phone numbers store whether the client receives messages, but nothing sends them.
- Delivery and bounce webhooks for email providers other than Amazon SES.
- Route optimization.
- Accounting and payroll integrations; reports and payroll batches export CSV.
- Electronic signature providers; signatures are drawn PNG images stored with quotes, jobs and checklists.
- Outgoing webhooks and automation connectors; automations run internal actions only (email notices, tags, archiving quotes).
- AI features.

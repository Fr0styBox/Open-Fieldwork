# Batch invoice delivery

Office staff can send several invoices at once, by email or as printed letters. All routes use `/api/v1` and cookie authentication. Field users get 403 and other companies' records are 404. Office users need to view invoices to read, and to edit invoices to preview or create a delivery; the printed invoices also need Show pricing ([permissions.md](permissions.md)).

Delivery is separate from creating drafts ([batch-invoicing.md](batch-invoicing.md)) and recording payments. It never changes invoice amounts, records payments or closes jobs. Emails are queued in the outbox and leave through the configured mail mode ([mail-delivery.md](mail-delivery.md)): in `local` mode only the test mailbox receives them, and with an SMTP relay or Amazon SES they go to real recipients.

## Groups and methods

Invoices are delivered by method first (email or standard mail), then by status. Open Fieldwork groups invoices with balance > 0 as:

- `DRAFT`: status DRAFT (email only).
- `AWAITING_PAYMENT`: ISSUED or PARTIALLY_PAID, no due date or due today or later in company time.
- `PAST_DUE`: ISSUED or PARTIALLY_PAID with `dueAt` before the start of today in the company time zone (the reminder due-date rule).

PAID, VOID and zero-balance invoices are not deliverable. Print never includes drafts; issue, mark as sent or email drafts first.

## Routes

`GET /invoice-deliveries/options?method=EMAIL|PRINT&search=` (strict query; search ≤200 matches title, client name or exact number) returns `{method, groups:[{group,total,items}], truncated, today, companyTimeZone, limits:{invoices:100}}`. Groups appear in DRAFT, AWAITING_PAYMENT, PAST_DUE order (no DRAFT for PRINT); each lists at most 100 newest items with its full `total`. At most the newest 1000 candidate invoices are considered (`truncated`). Items: `{id, number, title, status, group, client:{id,name}, totalCents, balanceCents, dueAt, issuedAt, lastDelivery:{method,outcome,createdAt}|null}`.

`POST /invoice-deliveries/preview` accepts `{method:'EMAIL', attachPdf?:boolean (default false), invoiceIds}` or `{method:'PRINT', labelFormat:'AVERY_5160'|'AVERY_7160'|'ENVELOPE_10', invoiceIds}`, strict, 1–100 unique ids. Unknown or foreign ids are 404. It returns `{eligible, reasons, previewToken|null, method, attachPdf, labelFormat, items, summary, today, companyTimeZone, limits}`; items are ordered by client name then invoice number and carry `{invoiceId, number, client, statusBefore, group, totalCents, balanceCents, dueAt, outcome, reason, startsReminders, recipients, excludedRecipients, labelAddress}`; `summary.remindersStarted` counts re-sends that start reminders. A preview with no deliverable item is ineligible (`NOTHING_TO_DELIVER`, no token). Preview writes nothing.

Planned outcomes:

| Method | Group                       | Outcome                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------ | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EMAIL  | DRAFT                       | `ISSUE_AND_EMAIL`: the shared single-invoice issue path (status ISSUED, or PAID at zero total; `issuedAt`; original send event; new reminder episode).                                                                                                                                                                                                                                                                                       |
| EMAIL  | AWAITING_PAYMENT / PAST_DUE | `EMAIL`: a new `invoice.send_requested` event. When the invoice already has a current reminder episode, the event carries none and that episode, its due-date clock and delivered slots are untouched (a new episode would re-schedule already past-due reminders). When it has none (the invoice was marked as sent, not emailed), this first email captures the episode, so reminders start from an accepted original (`startsReminders`). |
| PRINT  | AWAITING_PAYMENT / PAST_DUE | `PRINT`: no status or outbox change.                                                                                                                                                                                                                                                                                                                                                                                                         |
| any    | none                        | `SKIP` with `NOT_DELIVERABLE_STATUS`.                                                                                                                                                                                                                                                                                                                                                                                                        |
| EMAIL  | any                         | `SKIP` with `NO_EMAIL_RECIPIENTS` (no billing email in scope) or `TOO_MANY_RECIPIENTS` (>100; a draft is then not issued).                                                                                                                                                                                                                                                                                                                   |
| PRINT  | DRAFT                       | `SKIP` with `DRAFT_NOT_PRINTABLE`.                                                                                                                                                                                                                                                                                                                                                                                                           |

Email recipients use the existing document rule: primary client email plus active billing contacts authorized for every property in the invoice's scope (source properties for combined invoices). Excluded contacts are listed. At send time the worker re-derives recipients (episode snapshot for issued drafts, current eligible recipients for re-sends). With `attachPdf`, the worker renders the current invoice PDF at send time and attaches it; a rendering failure marks that event `NEEDS_CONFIGURATION` (`INVOICE_PDF_UNAVAILABLE` or `INVOICE_PDF_TEXT_UNSUPPORTED`).

A label is the client name plus non-empty lines of the free-text billing address; clients without one get no label (`labelAddress: null`, counted in `summary.labelsMissing`). One label per distinct client in the run, because a client's invoices travel in one envelope.

`POST /invoice-deliveries` takes the same body plus `previewToken` (64 hex) and `idempotencyKey` (8–150). In one serializable transaction it locks the invoices, re-runs the preview, rejects any difference (status, payment, dueAt, client or contact change, recipients, label address, company date) with 409 and writes nothing, then issues/queues/records each item and stores the ledger. It returns 201 `{deliveryId, createdAt, method, attachPdf, labelFormat, items:[{position, invoiceId, number, clientId, clientName, statusBefore, statusAfter, outcome:'ISSUED_AND_QUEUED'|'QUEUED'|'PRINTED'|'SKIPPED', reason, outboxEventId, labelAddress, remindersStarted}], summary, downloads}`. An exact retry returns the stored result; the same key with different input or actor is 409. `GET /invoice-deliveries/:id` returns the stored result.

`GET /invoice-deliveries/:id/print/invoices` and `/print/labels` (PRINT runs only, else 409) stream private `no-store` PDF attachments. The invoices file merges each printed invoice's **current** customer PDF in run order (balances as of download). Labels use the addresses **reviewed at creation** (stored in the result): Avery 5160 (Letter, 3×10, 2⅝×1 in), Avery 7160 (A4, 3×7, 63.5×38.1 mm) or #10 envelopes (9½×4⅛ in, one per page, company return address). Text uses the document fonts; unsupported scripts or an address that does not fit at 6 pt are 422, never truncated. No addresses is 409.

Audit records: `invoice.issued` (with `deliveryId`), `invoice.delivery_queued`, `invoice.delivery_printed`, `invoiceDelivery.created`.

## Files from notes

An email of one invoice can carry files from the invoice's notes: `attachmentIds` (at most 10, each once) beside `attachPdf`, checked in both preview and delivery against the files the person sees on that invoice and against the 10 MB limit for everything attached. The preview returns `attachments` ({id, fileName, size}); several invoices with files are refused (400). Queued emails carry the choice, the files become client-facing (`sentToClientAt`), and `invoice.delivery_queued` (or `invoice.issued` for a draft) lists them. See [notes.md](notes.md#files-in-emails).

## Mark as sent and single-invoice email

`POST /invoices/:id/mark-sent` (no body; needs editing invoices) marks an invoice as sent: a DRAFT becomes ISSUED (or Partially paid or Paid, see [invoice-states.md](invoice-states.md)) with `issuedAt`, audited as `invoice.issued` with `{delivery:'MARKED_SENT'}`. No message is queued and no reminder episode is created. Payment reminders follow an accepted original email, so they start only when the invoice is first emailed. A sent invoice is returned unchanged; VOID is 409. Re-sending one invoice uses this delivery API with a single id (the invoice detail "Email invoice" action), so it gets the same review, recipient rule, optional PDF, stale-preview 409, idempotent ledger and reminder handling as a batch.

## Ledger and database guard

`InvoiceDelivery` stores the method, `attachPdf`, label format, idempotency key, fingerprint and result. `InvoiceDeliveryItem` stores the company, delivery, method, invoice, client, position, `statusBefore`, outcome, reason and outbox event. SQL-only rules (migration 011):

- actor, invoice and client, delivery and method, and outbox references are company-scoped composite foreign keys;
- the combinations of method, label and attachment, and of outcome, reason, outbox event and status, are CHECK constraints (`InvoiceDelivery_method_check`, `InvoiceDelivery_record_check`, `InvoiceDeliveryItem_outcome_check`);
- one item per invoice and per outbox event, at positions 0–99;
- both tables are append-only (`*_append_only` triggers, SQLSTATE 55000).

`tests/migrations/invoice-delivery.mjs` checks them.

## The message for a batch email

The template is editable in the send preview.

- **The template:** an email delivery of any number of invoices may carry `template: {subject, body}`, the invoice email template with its variables. It is validated like Settings → Email templates: the invoice variables only, a one-line subject of up to 200 characters and a message of up to 5,000.
- **Per invoice:** each queued email carries the template (`messageTemplate`). When it is composed, the template is filled with that invoice's values (client, number, total, balance, due date), and the balance lines follow as usual.
- **Not saved:** the saved template is not changed.
- **One or the other:** `message` (the filled text, for one invoice) and `template` are exclusive (400 "Change the message or the template for this delivery, not both"). Printing takes neither.
- **Audit:** `templateEdited: true` on the queued invoices.
- **Web:** the Email step of Deliver invoices has "Message for these emails", open when changed, with:
  - the saved invoice template in Subject and Message, Insert variable and **Preview with the first selected invoice**;
  - **Use the saved template** while changed;
  - Review disabled while the template has a problem.

## Print files by email

Standard mail can email the user one printable PDF plus a label document.

- **Route:** `POST /invoice-deliveries/:id/print/email {}` (administrators, and office users with Show pricing; everyone else 403, another company 404, an email delivery 409, a body field 400) queues `invoice.print_files` to the person who asks and records `invoice.delivery_print_emailed`.
- **Composed at send time:** the files are rendered when the email is composed, by the same code as the downloads (`apps/api/src/finance/delivery-print.ts`): the printed invoices in one PDF and, when any client has a billing address, the mailing labels.
- **The email:** it goes to the requester's own address only and carries no Reply-To.
- **Too large:** files over 10 MB together are refused as `PRINT_FILES_TOO_LARGE` (needs configuration in the outbox); download them instead.
- **Web:** the print result has **Email both files to me**, which then reads "Queued to <address>…". The files are sent only when asked for; the downloads stay available.

## Not supported

- Attachments other than the PDF and note files.
- Emailing the print files automatically.
- Showing on the delivery whether each recipient's message arrived; with Amazon SES, bounces and complaints are recorded per address ([email-feedback.md](email-feedback.md)).
- External print, mail or postage services.
- A delivery-history panel on the invoice page.
- Text message delivery.

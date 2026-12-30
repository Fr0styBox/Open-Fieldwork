# Legal documents

Companies publish versioned legal documents with public links, effective dates, publication status, version history, and the acknowledgment records the Client Hub Terms may require. The documents are:

- **Privacy Policy** (`PRIVACY_POLICY`, public address `privacy-policy`).
- **Client Hub Terms** (`CLIENT_HUB_TERMS`, `client-hub-terms`), the only one that can ask clients to accept it.
- **Data Retention and Deletion Policy** (`DATA_RETENTION_POLICY`, `data-retention-policy`).

The final legal text, business details, legal review and publishing remain the operator's responsibility; the starter drafts are not legal advice.

## Rules

- **Nothing is automatic.** No document exists until an administrator starts a draft, and a draft is never published unless an administrator publishes it. Nothing is deleted automatically, and no retained record is deleted because of these documents.
- **Versions.** Each document has numbered versions (1, 2, …, per company and document). At most one draft at a time.
  - A **draft** can be edited, saved and discarded (deleted). Each save names the `revision` it was edited from (409 `STALE_REVISION` otherwise), and the company row is locked while it saves or publishes.
  - A **published** version can never be edited, unpublished or deleted (API 409 `VERSION_PUBLISHED`; database `LegalDocumentVersion_published_immutable`).
- **Effective dates** are company-local days (`YYYY-MM-DD`).
  - A version is published to take effect today or later (`EFFECTIVE_DATE_PAST`), never before the previous version's date (`EFFECTIVE_BEFORE_PREVIOUS`, also a database check).
  - The version **in effect** is the latest effective date on or before today; on the same day the higher version wins. Later ones are scheduled. Before its day a scheduled version is not public.
- **Placeholders.** Text in double square brackets, such as `[[Legal name of your business]]`, is unfinished. A version cannot be published while its title or text contains `[[` (`PLACEHOLDERS_LEFT`, also the database check `LegalDocumentVersion_status_check`). An empty text cannot be published either (`EMPTY_TEXT`).
- **Text.** Plain text up to 60,000 characters: a line starting `## ` is a heading, `- ` a list item, and a blank line starts a new paragraph. Pages render it as text, never HTML, with `dir="auto"` so right-to-left languages such as Arabic read naturally. There is no language field, and no market or law is assumed.

## Starter drafts

`startFrom: STARTER` fills a draft from `apps/api/src/legal/legal-drafts.ts`.

- **What they describe:** what Open Fieldwork actually records and does: client and property records, requests, quotes, jobs, visits, checklists, notes, files, signatures and typed names, billing records, emails, client hub actions, staff roles, client hub links that expire or are replaced, invoices that are voided rather than deleted, client deletion only without kept records, and timer locations.
- **What they leave as placeholders:** every legal name, address, contact detail, retention period, governing law, regulator, provider and market-specific right. The unattached-upload clean-up is also a placeholder, because it is off unless the deployment turns it on (`UPLOAD_CLEANUP`).
- **Review note:** each draft starts with a review note in a placeholder, so it cannot be published until someone has read it and deleted the note.
- **Other starting points:** `BLANK` (for text a lawyer prepared) and `PREVIOUS` (a copy of the latest published version, with its acceptance setting).
- **Check:** a unit test checks that the text outside placeholders has no email address, web address, phone number, year, currency, named law, certification or retention period.

## Routes

- **Staff (administrators only; office and field users 403, another company's version 404):**
  - `GET /legal-documents` returns `{today, timeZone, documents[]}`. Each document has `kind`, `title`, `publicUrl`, `current`, `upcoming`, `draft`, `history` (published, newest first, each with `acknowledgments`) and `capabilities {canStart, canCopyPrevious, canAskForAcceptance}`.
  - `GET /legal-documents/:id` returns one version with `body`, `placeholders` and `acknowledgments`. A draft also has `publishProblems` (for its planned date, or today) and `earliestEffectiveDate`.
  - `POST /legal-documents` `{kind, startFrom}` starts the next version as a draft. 409 `DRAFT_EXISTS` or `NO_PUBLISHED_VERSION`.
  - `PATCH /legal-documents/:id` `{revision, title?, body?, effectiveDate? (a planned date, or null), requiresAcknowledgment? (Client Hub Terms only, else 400), changeSummary?}`.
  - `POST /legal-documents/:id/publish` `{revision, effectiveDate}`. 409 `CANNOT_PUBLISH` with `problems`.
  - `DELETE /legal-documents/:id` `{revision}` discards a draft.
  - `GET /legal-documents/:id/acknowledgments` returns `{version, total, items[{id, acknowledgedAt, client {id, name}}]}`, newest first, at most 500.
- **Public (no sign-in; sixty page loads per sender in ten minutes):**
  - `GET /public/legal/:key` returns `{companyName, documents[]}`, the documents in effect.
  - `GET /public/legal/:key/:slug?version=N` returns the version in effect, or an earlier one that was in effect, with `versions`, `upcoming` and the other documents. A draft, a scheduled version, an unknown key, document or version are 404.
  - The key is the company's client hub key ([client hub sign-in](client-hub-sign-in.md)), so replacing the sign-in address also changes these addresses.
  - The web page is `/legal/<key>/<slug>`.
- **Client hub:**
  - `GET /portal` (and the staff preview) includes `legal {documents[{kind, title, version, effectiveDate, url}], termsToAccept}`.
  - `POST /portal/legal/accept` `{versionId}` accepts the Client Hub Terms in effect. 409 `TERMS_NOT_CURRENT` for any other version; accepting again returns the first acceptance.
- **Request forms:** the published form (`GET /public/request-forms/:slug`, online booking included) has `legal`, the documents in effect.

## Accepting the Client Hub Terms

When the Client Hub Terms in effect have `requiresAcknowledgment`, a client who has not accepted that version sees the terms first in the client hub.

- **Accepting:** they tick "I have read and accept" and choose Accept and continue.
- **Until then:** approving or choosing quote items, requesting changes, confirming visits or assessments, sending a request and paying online (invoice or deposit) are 409 `TERMS_ACCEPTANCE_REQUIRED` with the `versionId`. Reading and downloading PDFs keep working.
- **New versions:** a new version that asks again is accepted again from its effective date.
- **Staff preview:** it shows a note instead of the terms.
- **Record:** `LegalAcknowledgment` keeps the version, the client, the client hub link used and the time, and is audited as `legal_document.accepted` (actor none, the client as entity). It is append-only. A client merge ([client-merge.md](client-merge.md)) moves it to the kept client, so one client can then hold two acceptances of a version. A client with an acceptance cannot be deleted (blocker "1 client hub terms acceptance"; [client lifecycle](client-lifecycle.md)).

## Audit

`legal_document.draft_started` (kind, version, startedFrom), `legal_document.draft_saved` (the fields changed), `legal_document.published` (kind, version, title, effectiveDate, requiresAcknowledgment), `legal_document.draft_discarded` and `legal_document.accepted`.

## Database

SQL-only rules (migration 111):

- **`LegalDocumentVersion`:** unique (company, kind, version) and one draft per document (partial unique index).
  - **Shape checks:** kinds, statuses and starting points; a trimmed title of 1–200 characters; text up to 60,000 characters; a valid date; a trimmed change summary; acceptance only for the terms.
  - **Status check:** a published version has its publisher, time, date and text, and no `[[`.
  - **Trigger:** a version starts as a draft numbered after the last one; a draft keeps its identity, and each save moves the revision on by exactly one; a published version never changes and is never deleted; effective dates follow publication order; authors, editors and publishers belong to the company.
- **`LegalAcknowledgment`:**
  - **Trigger:** only for published Client Hub Terms that ask for it; the client and their client hub link belong to the company; no update or delete except a client merge move.

## Web

- **Settings → Legal documents (administrators):**
  - Each document shows its status line (in effect, scheduled, draft), Start a draft or Start a new version (starter, blank or copy), Edit draft and Public page, the published versions and, for terms that ask for it, the count and list of who accepted.
  - **Editor:** title, text with a Preview, the placeholders left, a planned date, a change summary, "Ask clients to accept this version" (terms only), Save, Discard and Publish… (a confirmation with the effective date that says it can never be edited).
- **Public page:** the title, version and effective date, a note for an earlier version or one scheduled next, the change summary, the text, the version list and links to the other documents.
- **Client hub:** the footer links the documents in effect, and the terms gate is described above. The public request form shows the links above its buttons.

## Not supported

- Links in client emails (no footer is added to client emails).
- Translations of one version.
- Staff acknowledgments.
- Withdrawing a published document without a new version.
- Any automatic deletion or retention enforcement.

## Tests

`tests/integration/legal-documents.test.mjs` (who may act; nothing public until published; the placeholder, date, revision and immutability rules; scheduling and history; public 404s and isolation; acceptance in the client hub, deletion and merge; request form links), `apps/api/src/legal/legal-policy.test.ts`, `apps/web/tests/legal-documents.test.cjs`, and the migration guard.

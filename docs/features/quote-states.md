# Quote states and archiving

A quote moves through six states: Draft, Awaiting response, Changes requested, Approved, Converted and Archived.

- A quote that was sent never returns to Draft.
- Converted is final, even after the linked job is deleted.
- Archived is final; archived quotes cannot be restored.

Permissions: the quote Delete level covers archiving (see [permissions.md](permissions.md)).

## Matrix

| From              | Action                                                                                                       | To                | Who                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------ | ----------------- | ------------------------- |
| Draft             | send                                                                                                         | Awaiting response | quote Edit                |
| Draft             | archive                                                                                                      | Archived          | quote Edit and Delete     |
| Awaiting response | resend                                                                                                       | Awaiting response | quote Edit                |
| Awaiting response | approve (staff-recorded or portal)                                                                           | Approved          | quote Edit, or the client |
| Awaiting response | request_changes (staff or portal)                                                                            | Changes requested | quote Edit, or the client |
| Awaiting response | archive                                                                                                      | Archived          | quote Edit and Delete     |
| Changes requested | send                                                                                                         | Awaiting response | quote Edit                |
| Changes requested | archive                                                                                                      | Archived          | quote Edit and Delete     |
| Approved          | convert                                                                                                      | Converted         | quote Edit and job Edit   |
| Approved          | archive                                                                                                      | Archived          | quote Edit and Delete     |
| Approved          | request_reapproval (only once an edit superseded the acceptance, see [quote-versions.md](quote-versions.md)) | Awaiting response | quote Edit                |

Converted and Archived accept nothing. Nothing returns to Draft.

**Resend:** `action: "resend"` sends a quote that is awaiting a response again, with the same message, attachment, recipient, reply-to and copy choices as a send.

- **What changes:** the quote stays Awaiting response and its `sentAt` moves to the resend. Audit `quote.resend`; the Quotes report's first send is unchanged.
- **Follow-ups:** the new email starts a new follow-up schedule, and the pending one is cancelled as superseded.
- **Why an action of its own:** `send` stays refused while the quote awaits a response, so a repeated send request never emails the client twice by accident.
- **Web:** **Resend** on an awaiting quote opens "Resend quote", with the To box, attachments, reply-to and "Send me a copy". The notice reads "Quote sent again. Follow-ups start over from today."

Edits (`PATCH /quotes/:id`) are allowed in Draft, Changes requested and Approved (see [quote-versions.md](quote-versions.md)); otherwise 409.

## Enforcement

- **API:** `nextQuoteStatus` (`apps/api/src/common/money.ts`) holds the matrix. `POST /quotes/:id/transition` returns 409 with a message such as "A quote that is archived cannot be sent". Conversion is 409 unless Approved. Converting a Converted quote again returns its job (idempotent).
- **Database** (migration 026):
  - `Quote_status_transition_check`: a new quote starts as a Draft, and status changes follow the matrix.
  - `Quote_conversion_link_check`: a quote becomes Converted only when its job exists.
  - `Job_quote_converted_check`: deferred to commit. A job linked to a quote commits only if that quote is Converted.
  - `Job_quote_link_check`: a job keeps the quote it came from. The link cannot be set later, changed or cleared.
  - `Job_quote_scope_fkey`: the job and its quote share a company.
  - The acceptance guard requires a superseded acceptance before re-approval.
- **Web:** `apps/web/lib/quote-states.ts` (`quoteActions`) shows only the buttons the matrix allows. A unit test checks it against the API matrix.

## Archiving

- Needs the quote Edit and Delete levels. Field users and office users without Delete get 403. It is audited as `quote.archive`.
- Pending quote follow-ups are cancelled (`DOCUMENT_INELIGIBLE`).
- The quote leaves the client portal: the list hides it, and approve or request-changes return 404.
- It stays in staff lists and records, with its PDF.
- Deposits already recorded for the quote stay with the client as credit for future invoices. New quote deposits are refused.
- The confirmation states these consequences, and that archiving cannot be undone. The archived quote shows a note saying it is archived.

## Conversion links

- `GET /quotes/:id` includes `job` for a converted quote. The page subtitle shows "Converted to job #N".
- `GET /jobs/:id` (office) includes `quote {id, number, title}`. The job subtitle shows "From quote #N".

## Not supported

- Restoring (unarchiving) a quote.
- Bulk archive.

A job with nothing recorded can be deleted ([job-statuses.md](job-statuses.md)); its quote stays Converted. Archiving quotes automatically is possible through [automations.md](automations.md).

# Email recipients and "Send me a copy"

The person sending a quote, invoice or job follow-up email can blind-copy themselves, leave out some of the usual recipients, or add other addresses for that one email.

## Send me a copy

The sender can blind-copy themselves. Code: `apps/api/src/communications/email-copy.ts`.

- **Where.** `copyToSender: true` on the quote transition for `send` and `request_reapproval` (Mark as sent, Send for re-approval; 400 with another action), on `POST /invoices/:id/issue`, on an EMAIL delivery of one invoice (`POST /invoice-deliveries/preview` and `POST /invoice-deliveries`, Email invoice; 400 "A copy can be sent to you when one invoice is emailed" for more), and on `POST /jobs/:id/follow-ups`.
- **Recorded.** The queued email keeps who asked (`copyToId`, the person sending it); the send's activity entry (`quote.send`, `invoice.issued`, `invoice.delivery_queued`, `job.follow_up_queued`) carries `copyToSender: true`. A delivery's retry fingerprint includes the choice only when made.
- **When it is sent.** The copy goes to that person's address when the email goes out (a changed address gets it); nobody gets one once the person is inactive or in another company, and none when their address already receives the email (ignoring case), so nobody gets it twice. The client's email is the same either way: the copy is a blind one (SMTP envelope only), with no Bcc header. Every address, the copy included, must be accepted by the mail server, or the email is retried.
- **Only that email.** Quote follow-ups, invoice reminders, receipts and the other emails a send leads to are separate messages and carry no copy. The copy is the same email, so a follow-up's copy holds the survey link too.
- **Web.** Mark as sent, Send for re-approval, Issue invoice, Email invoice and Send job follow-up end with a "Send me a copy" checkbox (off each time) and "A blind copy to <your email>".
- **Tests.** `tests/integration/email-copy.test.mjs` (each send, the audit, a batch and a non-send refused, a changed address, a person who left, the sender as the client), `apps/api/src/communications/email-copy.test.ts`.

## Choosing who one email goes to

The sender can change the recipients of one email or add other addresses. Code: `apps/api/src/communications/recipient-choice.ts` (the rules) and `apps/api/src/communications/email-recipients.ts` (the options).

- **Options.** `GET /email-recipients?kind=QUOTE|INVOICE|JOB_FOLLOW_UP&id=` (office users who may view that quote, invoice or job; a follow-up also needs Client communications) returns `recipients` (who the email would go to now: the client and the billing contacts for its properties, or for a follow-up the client and contacts who have not turned follow-ups off), `clientEmails` (the client's other addresses not already among them) and `maxOthers` (10).
- **Choice.** `recipients: {leaveOut?: [addresses], others?: [addresses]}` on the quote transition for `send` and `request_reapproval` (400 with another action), on `POST /invoices/:id/issue`, on an EMAIL delivery of one invoice (400 "Recipients can be chosen when one invoice is emailed" for more) and on `POST /jobs/:id/follow-ups`. Refused (400): leaving out someone who is not a recipient, adding someone who already is (ignoring case), more than ten other addresses, an address that is not one, and leaving nobody. Without a choice nothing changes, including an offline quote or invoice send with nobody to email.
- **Pinned people and added addresses.** A quote send or first invoice email pins only the people left in (the reminder episode's original recipients); the queued email keeps `leaveOut` and `otherTo`. When it goes out it is sent to the pinned people (or, for an email without its own episode such as a re-sent invoice or a follow-up, the people worked out then without those left out) and then the added addresses, each once. Quote follow-ups and invoice reminders go only to the pinned people who received the original, never to added addresses. An email sent only to added addresses pins nobody: it is delivered, nobody is captured as accepted, and its reminders are cancelled as `ORIGINAL_RECIPIENTS_EMPTY`.
- **Recorded.** The send's activity entry carries `leftOut` and `added`; the client's Communication tab lists a quote or invoice email's pinned people, then its added addresses (a re-sent invoice, which has no episode, still reads "Not recorded"). The delivery review lists the added addresses as "Added for this email".
- **Follow-ups.** A follow-up nobody may receive (everyone turned follow-ups off, or no address) is still refused (409), whatever is added: the opt-out stands.
- **Web.** Mark as sent, Send for re-approval, Issue invoice, Email invoice and Send job follow-up open with a "To" box: the usual recipients ticked (name, address, client or contact), the client's other addresses unticked ("The client's work email"), and "Other addresses" (comma separated, checked as typed). Send stays disabled with the reason shown while the choice cannot be sent.
- **Tests.** `tests/integration/email-recipients.test.mjs` (options, isolation and permissions; a quote leaving out a contact and adding addresses with its episode, delivery, audit and history; refusals; an email to added addresses only; issue, re-send review and a batch refused; a follow-up), `apps/api/src/communications/recipient-choice.test.ts`, `apps/web/tests/email-recipients.test.cjs`.

## Not supported

A copy or recipient choice on batch delivery, statements, receipts and general client emails (the general email chooses among the client's own addresses).

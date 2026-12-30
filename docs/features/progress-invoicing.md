# Progress invoicing

A one-off job, or the quote it comes from, can be billed in installments (a deposit, progress payments and a final payment) instead of one invoice for the whole job. Each installment becomes a DRAFT progress invoice when staff create it. Nothing is issued, sent or paid automatically. The allocation rules below define how amounts are rounded and how tax and discount are split.

## Routes

All routes are under `/api/v1` and use cookie authentication. Field users get 403, and other companies' jobs give 404. Office users need the permissions in the table. Writes need a JSON body (`{}` for DELETE).

| Route                                                    | Permission                   | Effect                                                                                                                 |
| -------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /jobs/:id/payment-schedule`                         | jobs VIEW + Show pricing     | Returns the schedule view below. A job without a schedule returns `scheduled: false`.                                  |
| `PUT /jobs/:id/payment-schedule`                         | jobs EDIT + Show pricing     | Sets or changes the schedule. Audited as `job.payment_schedule_set` or `job.payment_schedule_updated`.                 |
| `DELETE /jobs/:id/payment-schedule`                      | jobs EDIT + Show pricing     | Removes a schedule none of whose installments has ever had an invoice. Audited as `job.payment_schedule_removed`.      |
| `POST /jobs/:id/payment-schedule/:installmentId/invoice` | invoices EDIT + Show pricing | Body `{dueAt?: ISO instant}`. Creates the installment's draft progress invoice. Audited as `job.installment_invoiced`. |

The `PUT` body is strict:

```ts
{ kind: 'PERCENT' | 'FIXED', installments: { id?: string, description: string /* 1..200, trimmed */, value: number /* positive integer */ }[] /* 2..20 */ }
```

- **PERCENT values** are basis points (2500 = 25%). Each is below 10000 and together they total exactly 10000.
- **FIXED values** are cents and together they total the job total. An invoiced installment counts at the amount it billed.
- The job total must be at least the number of installments, so each one gets at least one cent.

## The view

```ts
{
  jobId, scheduled, kind, jobTotalCents, invoicedCents, remainingCents, nextInstallmentId, problems: string[],
  progress: { paidCents, awaitingCents, draftCents, remainingCents },
  installments: {
    id, position, description, kind, value, plannedCents, last, fixed,
    state: 'NEXT' | 'UPCOMING' | 'DRAFT' | 'AWAITING_PAYMENT' | 'PAID' | 'CLOSED',
    invoice: { id, number, status, totalCents, paidCents, balanceCents, dueAt, issuedAt } | null,
  }[]
}
```

- **plannedCents:**
  - An invoiced installment shows what its active invoice bills.
  - An installment still to invoice shows its percentage of the current job total, rounded half up, or its fixed value.
  - `last` marks the last installment still to invoice. It takes the exact remainder: the job total minus the invoiced amounts minus the other planned amounts.
- **fixed:** the installment has, or had, an invoice.
- **state:** `CLOSED` means the invoice was written off as bad debt.
- **problems:** reports a job reduced below what is already billed, and remaining installments that no longer fit.
- The job detail (`GET /jobs/:id`) adds `paymentSchedule: {installments, remaining} | null`.

## Rules

1. **Eligible jobs.** Only one-off jobs can have a schedule. Recurring jobs return 409, since they bill per visit or per period. A job that already has an active whole-job invoice returns 409; void that invoice first. Saving a schedule needs the job to be ACTIVE.
2. **Order and locks.**
   - Installments are invoiced in position order. Creating a later installment while an earlier one has no active invoice returns 409.
   - An installment with an active invoice keeps its position, description, value and kind. The database also refuses changes to it (`JobInstallment_invoiced_check`).
   - An installment whose invoice was voided keeps its position, but its description and value can change.
   - Every other row is replaced by the `PUT`.
3. **Idempotent creation.** Creating an installment that already has an active invoice returns that invoice. Concurrent requests serialize on the job lock and produce one invoice. The charge's claim key is `installment:<id>`, and the active-claim unique index allows one live invoice per installment.
4. **Allocation.** The invoice for an installment with target total `T` bills its share of what the job has left to bill. "Left to bill" is the job's subtotal, discount, tax and total minus every active installment charge.
   - **Discount and tax:** `round_half_up(remaining × T / remainingTotal)` each, clamped to what remains.
   - **Subtotal:** `T + discount − tax`, so each invoice balances exactly.
   - **The last installment** bills exactly what is left, so the invoices add up to the job's subtotal, discount, tax and total.
   - **Room for later installments:** a non-final installment must leave at least one cent for each later one. Otherwise the request returns 409 asking to adjust the schedule.
5. **Lines.** The invoice copies the job's lines with their full totals. Each line also gets `dueCents`, the line's share of the invoice subtotal by cumulative rounding.
   - Shares add up to the subtotal exactly, follow each line's sign, and never exceed the line.
   - Shares of the same line on different invoices are each rounded on their own invoice, so they need not add up to the line total. The invoice totals always do.
6. **Invoice shape.**
   - `pricingMode: 'PROGRESS'`, `billingKey: installment:<id>`, title `"<job title> · <description> (i of n)"`, and the job's tax snapshot.
   - One `InvoiceJob` allocation and one `INSTALLMENT` charge, both equal to the invoice totals.
   - Amounts cannot be edited: `PATCH /invoices/:id` returns 409. To change a draft, void it, adjust the job or schedule, and create it again.
   - Deferred database checks enforce the shape (`Invoice_progress_*`, `InvoiceLineItem_due_*`).
7. **Void.** Voiding releases the charge and renames the billing key to `void:<id>`. The installment becomes invoiceable again. If it is the only installment left, it re-bills exactly what is left.
8. **Job edits.**
   - While installments remain to be invoiced, the job stays editable. The remaining installments absorb price changes, and the last one takes the remainder.
   - An edit that takes the job below what is already billed, or leaves less than one cent per remaining installment, returns 409.
   - Once every installment is invoiced, the job is locked like any invoiced one-off job.
9. **Other billing paths.** For a scheduled job:
   - the whole-job invoice (`POST /jobs/:id/invoice`) returns 409;
   - batch options leave the job out;
   - the client invoice chooser marks it unavailable;
   - invoicing-reminder previews report `ONE_OFF_SCHEDULED`;
   - converting it to a recurring job returns 409.
10. **Invoicing reminders.**
    - Closing a job that still has installments to invoice creates its ON_CLOSE reminder.
    - Manual job reminders are allowed while installments remain.
    - JOB reminders resolve when the final installment is invoiced, not before.
11. **Deposits.** Deposits recorded on the job's source quote apply automatically to the first installment invoice, up to its total. Any rest applies to the next installments (`applyQuoteDeposits`).

## What clients see

Staff invoice detail, the PDF and the client hub (and its staff preview) show progress invoices with:

- the columns **Item total** and **Due this invoice**;
- **Payment schedule**: each installment's position, description, percentage (or Fixed), status and total, with the current invoice marked.

Statuses in this summary are client-facing (`PAID`, `AWAITING_PAYMENT`, `UPCOMING`, `CLOSED`). A draft reads as Upcoming because the client has not been sent it.

## Quote payment schedules

A schedule can be set while quoting (SQL rules in migration 037), so it carries from quote to job to invoice. A quote's schedule is one of the terms the client accepts.

| Route                                 | Permission                 | Effect                                                                                                      |
| ------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /quotes/:id/payment-schedule`    | quotes VIEW + Show pricing | Returns the quote schedule view below.                                                                      |
| `PUT /quotes/:id/payment-schedule`    | quotes EDIT + Show pricing | Sets or replaces the schedule. Audited as `quote.payment_schedule_set` or `quote.payment_schedule_updated`. |
| `DELETE /quotes/:id/payment-schedule` | quotes EDIT + Show pricing | Body `{acknowledgeApprovalChange?}`. Removes the schedule. Audited as `quote.payment_schedule_removed`.     |

The `PUT` body is strict:

```ts
{ kind: 'PERCENT' | 'FIXED', installments: { description: string, value: number }[] /* 2..20 */, firstIsDeposit?: boolean, acknowledgeApprovalChange?: boolean }
```

The view:

```ts
{ scheduled, kind, firstIsDeposit, quoteTotalCents, problems: string[],
  installments: { position, description, kind, value, amountCents, deposit, last }[] }
```

1. **Validation and states.**
   - The schedule follows the job rules, measured against the quote's current total, which includes the client's optional-item choices.
   - Only DRAFT, CHANGES_REQUESTED and APPROVED quotes can change their schedule. A sent, converted or archived quote keeps it, and the database refuses changes too (`QuoteInstallment_locked_check`).
   - At commit, the database checks that a schedule has 2–20 installments numbered in order, of one kind, with percentages totalling 100% (`Quote_schedule_check`).
2. **Deposit.** With `firstIsDeposit`, the quote's required deposit becomes exactly the first installment, with the same kind and value. The database holds this at commit (`Quote_schedule_deposit_check`).
   - While the link stands, a quote edit that sends a different deposit returns 409. The web editor shows the deposit fields read-only with "The first installment of the payment schedule; change it there."
   - Removing the schedule keeps the deposit requirement as it was.
3. **Amounts.**
   - Percentages are rounded half up and fixed values are used as set. The last installment always shows, and later bills, the rest of the current total.
   - A staff edit that leaves any installment nothing to bill returns 409. So does a client choice in the client hub.
4. **Accepted terms.** The schedule and its deposit link are part of the accepted version's snapshot.
   - On an approved quote whose acceptance stands, saving a different schedule or removing it needs `acknowledgeApprovalChange`. It supersedes the acceptance (see [quote-versions.md](quote-versions.md)); the quote stays approved and can be sent for re-approval.
   - Saving an unchanged schedule keeps the approval.
   - The database also freezes the rows and `scheduleDeposit` while the acceptance stands.
5. **Conversion.** Creating the job copies the schedule to it, audited as `job.payment_schedule_set` with `fromQuoteId`. A fixed schedule's last installment is stored as the rest of the job total. From then on the job rules above apply, and the quote deposit pays the first installment invoice.
6. **Create similar** copies the schedule and its deposit link. Quote templates do not carry schedules.
7. **Client view.**
   - The client hub (`quoteSchedule`) and the quote PDF show each installment's description, percentage (or Fixed), amount and the required-deposit mark. The accepted-version PDF shows the accepted schedule.
   - A quote that hides its totals from the client hides the schedule too, since the amounts would reveal the total.

## Not supported

- **Editing invoice details.** The due date, title and notes of a draft progress invoice cannot be edited. They are set at creation.
- **Quote templates.** Templates do not carry a payment schedule.

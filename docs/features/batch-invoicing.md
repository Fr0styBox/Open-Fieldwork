# Batch invoicing (combined draft invoices)

Office staff can combine several jobs of one client into one or more draft invoices, either from a global chooser or from a client's profile.

All routes use `/api/v1` and cookie authentication. Field users get 403. Office users need to view invoices to read, and to edit invoices to preview or create ([permissions.md](permissions.md)). Creation produces DRAFT invoices only. It never issues invoices, sends customer messages, records payments or closes jobs.

## Routes and strict inputs

`GET /invoice-batches/options?clientId=&search=&dueOnly=true&limit=50&offset=0` returns `{items: JobOption[],total,limit,offset,hasMore,companyTimeZone}`. Limit 1..100, offset 0..1000000, search <=200. `dueOnly` defaults true. Eligible options are non-archived, unbilled one-off jobs or configured recurring jobs. `JobOption={id,number,title,status,clientId,clientName,propertyId,billingBasis,recurring,dueReminderCount}`. The source visits and reminders come from the job and [invoicing reminder](invoicing.md) routes.

`POST /invoice-batches/preview` accepts `BatchInput` below. `POST /invoice-batches` accepts the same fields plus required `previewToken` (64 lowercase hex) and `idempotencyKey` (8..150). No group selection is accepted at create: change selections and preview again.

```ts
type Ref = { id: string; version: number };
type Completion = { id: string; completeAnyway: boolean };
type Selection =
  | { jobId: string; kind: 'ONE_OFF'; reminders?: Ref[] }
  | { jobId: string; kind: 'PER_VISIT'; reminders?: Ref[]; visitIds?: string[]; completeVisits?: Completion[] }
  | { jobId: string; kind: 'FIXED_PERIOD'; periods: { periodStart: string; periodEnd: string; reminders?: Ref[] }[] };
type BatchInput = {
  selectionMode: 'DUE_REMINDERS' | 'EXPLICIT_JOBS' | 'CLIENT_JOBS';
  clientId?: string; // required for CLIENT_JOBS only
  selections: Selection[];
  dueAt?: string; // ISO instant, applied to every resulting draft
};
```

Each job occurs once. `DUE_REMINDERS` requires at least one selected OPEN, current-version reminder per job/period, due today or earlier in the current company time zone. All selected refs must match the source company/job and exact intended coverage. `EXPLICIT_JOBS` lets non-archived active or completed eligible work be selected even without a due reminder, consistent with manual job invoicing.

ONE_OFF bills whole-job coverage once. PER_VISIT defaults to completed unreserved visits covered by its refs, or all completed unreserved job visits when no refs exist. Explicit `visitIds` selects the exact list, including unfinished visits only when each has a matching `completeVisits` action. Completion IDs must be unique, included in explicit visitIds, and currently SCHEDULED/IN_PROGRESS. Canceled visits cannot be billed. `completeAnyway:true` is a separate explicit acknowledgment of missing required checklist answers; absence/false leaves preview ineligible when answers are missing. Preview never mutates completion. Fixed periods are half-open UTC intervals, positive and at most 366 elapsed days. Multiple non-overlapping fixed periods are separate full-price charge blocks; every reminder must exactly match its period. Attendance does not determine fixed price, and this selection does not complete unfinished visits.

Bounds: 25 unique jobs; 25 resulting charge blocks; 10 resulting invoices; 200 selected visits overall and 52 per job; 100 line items per invoice; 500 lines overall; 100 distinct reminder refs overall; 25 periods per job within the 25-charge bound. Monetary invoice totals and every component must fit 0..2,000,000,000 integer cents. Strict extra-field rejection applies recursively. Overflow is an explicit validation failure, never silent truncation or automatic extra grouping.

## Client-profile entry

`GET /invoice-batches/client-options?clientId=` (`clientId` is the only accepted query field) returns `{client:{id,name},items:ClientInvoiceJob[],truncated,today,companyTimeZone,limits:{jobs:25}}` for one company client, 404 otherwise. It reads at most 500 ACTIVE/COMPLETED candidate jobs (newest number first) and returns at most 100 classified rows; `truncated` reports either cut. Each row is `{id,number,title,status,propertyId,serviceAddress,billingBasis,recurring,totalCents,dueReminders:[{id,version,dueDate,coverage,periodStart,periodEnd}],lateVisitCount,completedUnbilledVisitCount,lastVisitAt,category,selection,unavailableReason}`. `totalCents` is the whole one-off job total and null for recurring work; no internal cost is exposed.

Categories:

- `REQUIRES_INVOICING`: at least one OPEN reminder is due today or earlier in company time (closed jobs included).
- `ACTION_REQUIRED`: the job is ACTIVE with no OPEN reminder of any date and no SCHEDULED/IN_PROGRESS visit ending after now. Late visits (unfinished, already ended) do not count as upcoming and are reported as `lateVisitCount`.
- `LATE_PAYMENT`: a one-off job billed by a payment schedule whose installment invoice is issued, unpaid and past its company-local due date. It keeps `ACTION_REQUIRED` or `REQUIRES_INVOICING` when it also qualifies, and adds `latePaymentInvoices` (the invoice numbers), `selection:null` and an `unavailableReason` naming the invoices. It is display only: installments are billed one at a time from the job's payment schedule, so a late installment is never combined or billed twice, and selecting it is refused like any unavailable row (`CLIENT_JOB_NOT_ELIGIBLE`). The chooser labels it "Late payment".

Other jobs are not listed.

`selection` is built by the server: ONE_OFF with all due reminder refs (none when action-required); PER_VISIT with all due refs, or none so all completed unbilled visits are billed; FIXED_PERIOD only from due PERIOD reminders, grouped by exact period. Rows stay listed with `selection:null` and a reason when they cannot be billed here: an already invoiced one-off that still has a due reminder, a one-off with visit-coverage reminders, a fixed-price job without due periods, recurring work without billing setup, or more than 100 due reminders/25 periods. Action-required per-visit jobs with no completed or late unbilled visit are hidden.

`selectionMode:'CLIENT_JOBS'` requires `clientId` (rejected in other modes) and reminder refs for every fixed period. Preview and create re-run the same classification for the selected jobs inside their transaction: a job of another client gives `CLIENT_MISMATCH`, a job no longer in either group (or unavailable) gives `CLIENT_JOB_NOT_ELIGIBLE`, and a kind or due-reminder set that differs from the current one gives `CLIENT_SELECTION_CHANGED`. Selected refs must be due. These are ineligible previews; at create they are a 409 and nothing is written. An unknown or foreign client is 404. Everything else (grouping by client and tax rate, source sums, limits, idempotency, visit completion, recipients) follows the shared rules below, so a client-profile review can still produce several drafts when tax rates differ.

## Preview response

```ts
type Totals = { subtotalCents: number; discountCents: number; taxCents: number; totalCents: number };
type Recipient = { name: string; email: string; source: 'PRIMARY' | 'CONTACT'; contactId?: string };
type Address = { name: string; address: string; city: string | null; postalCode: string | null };
type Charge = {
  key: string;
  jobId: string;
  jobNumber: number;
  propertyId: string | null;
  serviceAddress: Address | null;
  kind: 'WHOLE_JOB' | 'PER_VISIT' | 'FIXED_PERIOD';
  taxBps: number;
  periodStart: string | null;
  periodEnd: string | null;
  visitIds: string[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
};
type Line = {
  chargeKey: string;
  jobId: string;
  jobNumber: number;
  name: string;
  quantity: number;
  unitPriceCents: number;
  unitCostCents: number;
  taxable: boolean;
  totalCents: number;
  sourceVisitId: string | null;
  serviceDate: string | null;
};
type Visit = {
  id: string;
  jobId: string;
  startAt: string;
  endAt: string;
  status: string;
  reserved: boolean;
  selected: boolean;
  willComplete: boolean;
  checklist: {
    complete: boolean;
    checklists: {
      id: string;
      templateName: string;
      requiredCount: number;
      answeredRequiredCount: number;
      missingRequired: { fieldId: string; label: string }[];
    }[];
  } | null;
};
type Group = {
  groupId: string;
  client: { id: string; name: string };
  taxBps: number;
  sourceJobs: { id: string; number: number; propertyId: string | null; serviceAddress: Address | null }[];
  charges: Charge[];
  lineItems: Line[];
  totals: Totals;
  plannedRecipients: Recipient[];
  excludedRecipients: { recipient: Recipient; reason: 'NOT_AUTHORIZED_FOR_ALL_PROPERTIES' }[];
};
type Preview = {
  eligible: boolean;
  reasons: { code: string; message: string; jobId?: string; visitId?: string }[];
  previewToken: string | null;
  groups: Group[];
  visits: Visit[];
  reminderResolutions: { id: string; jobId: string; willResolve: boolean; reason: string | null }[];
  completionWarnings: { visitId: string; requiresOverride: boolean }[];
  limits: {
    jobs: 25;
    charges: 25;
    invoices: 10;
    visits: 200;
    visitsPerJob: 52;
    linesPerInvoice: 100;
    lines: 500;
    reminders: 100;
  };
};
```

`Group` and each `Charge` also carry `taxName` and `taxComponents` (see Money and recipients).

Unknown or foreign selected records fail with 400/404. Business eligibility problems produce an ineligible preview with reasons and no token; groups may contain valid partial preparation but cannot be created. The complete covered candidate visit set remains visible, including unselected, incomplete and reserved visits. A client of this API must read `eligible` and `reasons`, not infer eligibility from group totals. A changed selection, price, coverage visit state/reservation, checklist answers/attachment, recipient eligibility, client/property display data or source reminder version invalidates create. Create must re-preview after a 409.

`POST /invoice-batches` returns 201 `{batchId,createdAt,invoices:[{id,number,clientId,totalCents,sourceJobIds}],resolvedReminderIds,retainedReminderIds,completedVisitIds}`. An exact successful retry returns the exact original stored result even if invoices are later issued or paid; a key used for a different actor or input conflicts. `GET /invoice-batches/:id` returns that same result for the current company. There is no partial-success batch and no externally submitted companyId, amount or recipient fields.

## Money and recipients

Groups use client plus tax identity: the rate with its tax name and components, including distinct visit-tax snapshots. A charge carries its job's named tax when it has the job's rate, as single-job billing does; a visit-specific rate is unnamed. Jobs at the same rate with different named taxes, or one named and one custom, become separate invoices. The combined invoice stores `taxName` and `taxComponents`, so its PDF, client hub view and the taxation report show the named tax and its components. The combined-invoice case in `tests/integration/named-taxes.test.mjs` covers this.

Each source charge keeps its own line rounding, non-taxable-first discount allocation and rounded tax. Header totals sum the source results; discounts are not pooled and recalculated. Thus a taxable 10000 job discounted 5000 at 10% plus a nontaxable 10000 job totals 15500, not 16000. Per-visit source charges apply the job discount once per resulting tax-rate invoice; fixed periods each carry the full job price and discount. The invoice `pricingMode` is `SOURCE_SUM`, and amount editing is blocked. No cross-job cash-payment allocation is made.

Combined recipients are the primary client plus active billing contacts whose authorization covers EVERY included property; global contacts qualify. A property-less source requires global authorization. Identity authorization is resolved before email addresses are deduplicated. Preview lists otherwise valid billing identities excluded by this rule. Empty recipients do not prevent a draft or offline issuance. Issue snapshots, original delivery, payment receipts and follow-up eligibility use the same all-property rule. Reminders also follow the current reminder preferences and go only to recipients whose original email was accepted. The rule is there for privacy: a contact sees a combined invoice only if they are authorized for every property on it.

## Attribution and public projections

`InvoiceJob` stores one membership and monetary allocation per invoice and job. `InvoiceCharge` stores each charge block with its source basis and period. Lines and reserved visits link to their charge. A source snapshot holds the job number and property address as at creation. For an invoice whose original details were not recorded, `snapshotOrigin` is `LEGACY_UNKNOWN` and `serviceAddress` and `jobNumber` are null.

`GET /invoices` and `GET /invoices/:id` add `pricingMode:'DOCUMENT'|'SOURCE_SUM'`, `sourceJobs:[{jobId,jobNumber,propertyId,serviceAddress,snapshotOrigin,subtotalCents,discountCents,taxCents,totalCents,charges:[{id,kind,taxBps,periodStart,periodEnd,subtotalCents,discountCents,taxCents,totalCents}]}]`, and `capabilities:{canEditAmounts:boolean}`. The invoice's own `jobId` and `propertyId` are set for a single source job or property, otherwise null. Batch amounts cannot be edited, even for a single-job result. One-off drafts can be edited; `PATCH /invoices/:id` updates their membership and charge amounts in the same transaction. Standalone invoices have no job membership.

Job, billing and property invoice history includes each combined invoice once. Job revenue uses the job's allocation, never the entire combined invoice. All-time job labor, material and expense costs remain job-owned. Invoice aging, company revenue and collected totals remain document-level. Public portal invoices and the PDF model carry `sourceJobs` only for `SOURCE_SUM` invoices (an empty list otherwise). The PDF adds a "Services covered" section listing each source job, service address, fixed periods (end excluded) and per-source subtotal/discount/tax/total. Public portal and PDF expose only job number, service address, service dates/periods and customer-facing amounts; never internal job title, `unitCostCents`, actor, checklist override or staff-only metadata. Showing each source's amounts explains the summed tax rounding. A `LEGACY_UNKNOWN` snapshot is labeled as such or left out.

`GET /invoicing-reminders` rows and `GET /invoicing-reminders/:id` include `invoices:[{id,number,status,totalCents}]`, ordered by number. Every billing route (batch, `/jobs/:id/invoice`, `/jobs/:id/billing-invoices`) records an `InvoicingReminderInvoice` link for each invoice that billed covered work, including a partial draft that leaves the reminder OPEN, so a later final draft shows both. A VISIT reminder links only the invoice that reserved its visit; a resolved reminder's `invoiceId` is always one of its links.

Recipient scope is derived once per document: a `SOURCE_SUM` invoice uses the distinct properties of its source memberships, every other quote or invoice uses its own property. The same scope governs the issue-time episode snapshot, the original-send fallback, payment receipts and reminder delivery/eligibility. A single-property scope reproduces the per-property rule exactly. An empty scope is treated as "no property", never as unrestricted.

The `invoices` list on jobs (and `invoice`, the newest) names each invoice once, whether it bills the job alone or as part of a batch. Property detail `invoices` include combined invoices whose memberships cover that property. Job edit, one-off reminder creation, recurrence conversion and fixed-period reminder overlap checks all consult memberships and batch charges.

Every way of billing a job sees the others' claims: one-off duplicate checks, fixed-period overlap checks, billing-basis and job-edit locks and closing a job all count batch allocations. Serializable transactions and sorted job locks keep a batch and a single-job invoice from billing the same work at once. Completing visits in a batch uses the normal checklist validation, override and visit audits; it commits together with the invoice claims and reminder resolution, or all of it rolls back. A reminder for partly billed work stays open; reminders for an exactly billed visit or whole one-off job resolve, as in single-job invoicing.

## Database conservation guard

Migration 010 holds deferred constraint triggers on `Invoice`, `InvoiceJob`, `InvoiceCharge` and `InvoiceLineItem`. At COMMIT, a `SOURCE_SUM` invoice must have at least one allocation; allocations must sum exactly to the header; each allocation must equal its charges; every line must belong to a charge and each charge subtotal must equal its lines. Violations raise SQLSTATE 23514 naming `Invoice_source_totals_check`, `InvoiceJob_source_charges_check` or `InvoiceCharge_source_lines_check`. They do not apply to `DOCUMENT` invoices. Charge `kind` is `WHOLE_JOB`, `PER_VISIT`, `FIXED_PERIOD` or `LEGACY` (coverage unknown).

## Not supported

- Undoing a whole batch at once. Each resulting draft can be deleted or voided on its own, which releases the work it billed ([invoice-closure.md](invoice-closure.md)).
- Issuing or sending from the batch screen; use [invoice-delivery.md](invoice-delivery.md) for several invoices.
- Recording a payment for the batch; use [client-payments.md](client-payments.md) to split one payment across several invoices.

# Data model

The main records of Open Fieldwork and how they belong together. The full definition, 122 tables, is
[`schema.prisma`](../../packages/database/prisma/schema.prisma); rules for changing it are in [database](database.md).

To keep the diagrams readable, they leave out what is true everywhere:

- every business record has a `companyId` and belongs to the one company of the installation;
- amounts are whole cents in fields that end in `Cents`, and rates are basis points in fields that end in `Bps`;
- `createdAt` and `updatedAt` are in UTC.

## From client to job

```mermaid
erDiagram
  Client ||--o{ ClientContact : "has"
  Client ||--o{ Property : "is served at"
  LeadSource |o--o{ Client : "brought"
  Client ||--o{ ServiceRequest : "asks for work"
  ServiceRequest ||--o| RequestAssessment : "is assessed in"
  Client ||--o{ Quote : "receives"
  Property |o--o{ Quote : "is for"
  Quote ||--o{ QuoteLineItem : "lists"
  Quote ||--o{ QuoteVersion : "keeps when accepted"
  Quote ||--o{ QuoteInstallment : "may be paid in"
  Quote |o--o{ Job : "becomes"
  Client ||--o{ Job : "orders"
  Property |o--o{ Job : "is done at"
```

- A client is a _lead_ until the first approved quote or job makes it an active client
  ([client list and profile](../features/client-lifecycle.md)).
- `QuoteVersion` is a frozen copy of what the client accepted. Later changes to the quote do not touch it.

## Work on site

```mermaid
erDiagram
  Job ||--o{ JobLineItem : "charges for"
  Job ||--o{ Visit : "is done in"
  Visit ||--o{ VisitAssignment : "is assigned by"
  User ||--o{ VisitAssignment : "goes to"
  Crew ||--o{ CrewMember : "groups"
  User ||--o{ CrewMember : "is in"
  Visit |o--o{ TimeEntry : "took"
  Job |o--o{ Expense : "cost"
  User ||--o{ TimeEntry : "records"
  ChecklistTemplate ||--o{ ChecklistTemplateRevision : "changes in"
  ChecklistTemplateRevision ||--o{ ChecklistInstance : "is filled in as"
  Visit |o--o{ ChecklistInstance : "needs"
  ChecklistInstance ||--o{ ChecklistSubmission : "is saved as"
  Job |o--o{ Note : "has"
  Note |o--o{ Attachment : "holds"
```

- A visit has a start and end, or a day without a time, or no date yet ([scheduling](../features/visit-scheduling.md)).
- A checklist keeps the template revision it was started with, and every save is a new submission.

## Money

```mermaid
erDiagram
  Client ||--o{ Invoice : "owes"
  Job |o--o{ Invoice : "is billed by"
  Invoice ||--o{ InvoiceLineItem : "lists"
  Invoice ||--o{ InvoiceJob : "covers"
  Invoice ||--o{ InvoiceVisit : "covers"
  Invoice ||--o{ Payment : "is settled by"
  Client ||--o{ ClientPayment : "pays"
  ClientPayment |o--o{ Payment : "is split into"
  Payment ||--o{ PaymentRefund : "may be returned by"
  Quote |o--o{ Deposit : "asks for"
  Client ||--o{ Deposit : "leaves"
  Deposit ||--o{ DepositApplication : "is used in"
  Invoice ||--o{ DepositApplication : "is reduced by"
  OnlinePayment |o--o| Payment : "results in"
```

- `InvoiceJob` and `InvoiceVisit` record what an invoice charged for, so that no visit is billed twice.
- One payment by a client can settle several invoices: `ClientPayment` is what arrived, and each `Payment` is the part
  that went to one invoice.
- Triggers in the database check that an invoice's paid amount equals its payments, refunds and deposits.

## States

| Record  | States                                                                                 | Details                                     |
| ------- | -------------------------------------------------------------------------------------- | ------------------------------------------- |
| Request | `NEW`, `ASSESSMENT`, `ASSESSMENT_COMPLETED`, `CONVERTED`, `ARCHIVED`                   | [requests](../features/request-statuses.md) |
| Quote   | `DRAFT`, `AWAITING_RESPONSE`, `CHANGES_REQUESTED`, `APPROVED`, `CONVERTED`, `ARCHIVED` | [quotes](../features/quote-states.md)       |
| Job     | `ACTIVE`, `COMPLETED`, `ARCHIVED`                                                      | [jobs](../features/job-statuses.md)         |
| Visit   | `SCHEDULED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`                                   | [visits](../features/visit-scheduling.md)   |
| Invoice | `DRAFT`, `ISSUED`, `PARTIALLY_PAID`, `PAID`, `VOID`, `BAD_DEBT`                        | [invoices](../features/invoice-states.md)   |

What people see is often derived from the state and a date: a job is "late" or "upcoming", an invoice "past due".

## Behind the scenes

| Table                                                                      | Purpose                                                                                      |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `Company`                                                                  | The one company: name, branding, regional formats, document settings and the number counters |
| `User`, `Session`, `UserMfa`                                               | Team members with their role and permissions, sign-in sessions and two-step sign-in          |
| `PortalAccess`                                                             | A client's link to the client portal; only a hash of its token is stored                     |
| `AuditLog`                                                                 | Who changed what and when, written in the same transaction as the change                     |
| `OutboxEvent`                                                              | Email waiting to be sent, written in the same transaction as the change that causes it       |
| `TimeMutation`, `ExpenseMutation`, `ReminderMutation`, `InvoicingMutation` | Answers already given to requests with an idempotency key, so that a retry changes nothing   |
| `Attachment`, `ExpenseReceipt`, `ChecklistAsset`, `ItemImage`              | Files in the object storage: key, type, size and state                                       |

import { OpenAPIObject } from '@nestjs/swagger';
import { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
const str: SchemaObject = { type: 'string' },
  integer: SchemaObject = { type: 'integer' },
  bool: SchemaObject = { type: 'boolean' };
const timestamp: SchemaObject = { ...str, format: 'date-time' },
  date: SchemaObject = { ...str, format: 'date', description: 'Company business date, YYYY-MM-DD, 1900–2200' };
const nullable = (schema: SchemaObject): SchemaObject => ({ ...schema, nullable: true });
const array = (items: SchemaObject): SchemaObject => ({ type: 'array', items });
const object = (properties: Record<string, SchemaObject>, required = Object.keys(properties)): SchemaObject => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const version: SchemaObject = { ...integer, minimum: 1 },
  key: SchemaObject = { ...str, minLength: 8, maxLength: 150 };
const cents: SchemaObject = { ...integer, minimum: -100000000, maximum: 100000000, not: { enum: [0] } };
const person = object({ id: str, name: str, active: bool });
const code = object({ id: str, label: str, active: bool, version, createdAt: timestamp, updatedAt: timestamp });
const receipt = object({
  id: str,
  expenseId: str,
  fileName: str,
  contentType: { ...str, enum: ['image/png', 'image/jpeg', 'application/pdf'] },
  size: integer,
  status: { ...str, enum: ['PENDING', 'READY'] },
  createdAt: timestamp,
  completedAt: nullable(timestamp),
  deletedAt: nullable(timestamp),
});
const editable = {
  name: { ...str, minLength: 1, maxLength: 200 },
  description: { ...str, maxLength: 5000 },
  amountCents: cents,
  expenseDate: date,
  jobId: nullable(str),
  accountingCodeId: nullable(str),
  reimbursableToId: nullable(str),
};
const create = object({ ...editable, idempotencyKey: key }, ['name', 'amountCents', 'expenseDate', 'idempotencyKey']);
const snapshotFields = {
  id: str,
  version,
  name: nullable(str),
  description: str,
  amountCents: integer,
  expenseDate: date,
  incurredAt: timestamp,
  costBasis: { ...str, enum: ['AS_ENTERED', 'UNKNOWN'] },
  source: { ...str, enum: ['MANUAL', 'LEGACY', 'ADJUSTMENT'] },
  jobId: nullable(str),
  createdById: nullable(str),
  reimbursableToId: nullable(str),
  accountingCodeId: nullable(str),
  accountingCodeLabel: nullable(str),
  paidAt: nullable(timestamp),
  paidById: nullable(str),
  payrollBatchId: nullable(str),
  originalExpenseId: nullable(str),
  adjustmentReason: nullable(str),
  deletedAt: nullable(timestamp),
  deletedById: nullable(str),
  createdAt: timestamp,
  updatedAt: timestamp,
};
const expenseFields = {
  ...snapshotFields,
  createdBy: nullable(person),
  reimbursableTo: nullable(person),
  job: nullable(object({ id: str, number: integer, title: str, clientName: str })),
  reimbursementStatus: { ...str, enum: ['NOT_REQUIRED', 'PENDING', 'PAID'] },
  receiptCount: integer,
  permissions: object({ canEdit: bool, canDelete: bool, canAdjust: bool, canManageReceipts: bool }),
};
const expense = object(expenseFields),
  totals = object({
    count: integer,
    amountCents: integer,
    jobExpenseCents: integer,
    generalExpenseCents: integer,
    pendingReimbursementCents: integer,
    paidReimbursementCents: integer,
  });
const page = (item: SchemaObject) =>
  object({ items: array(item), total: integer, limit: integer, offset: integer, hasMore: bool });
const expensePage = object({ ...page(expense).properties, totals });
const removal = object({ version, reason: { ...str, minLength: 1, maxLength: 1000 } });
const batch = object({
  id: str,
  createdAt: timestamp,
  actor: object({ id: str, name: str }),
  throughDate: date,
  cutoffAt: timestamp,
  includeTime: bool,
  userIds: array(str),
  timeCostCents: integer,
  payableSeconds: integer,
  expenseCents: integer,
  idempotencyKey: key,
  timeEntries: array(
    object({
      id: str,
      userId: str,
      version,
      durationSeconds: integer,
      payable: bool,
      hourlyCostCents: integer,
      costCents: integer,
    }),
  ),
  expenses: array(object({ id: str, userId: str, version, amountCents: integer })),
});
const pagination = {
  limit: { ...integer, minimum: 1, maximum: 100, default: 50 },
  offset: { ...integer, minimum: 0, maximum: 1000000, default: 0 },
};
const filters = {
  q: { ...str, maxLength: 200 },
  from: date,
  to: date,
  createdById: str,
  reimbursableToId: str,
  jobId: str,
  accountingCodeId: str,
  status: { ...str, enum: ['NOT_REQUIRED', 'PENDING', 'PAID'] },
  scope: { ...str, enum: ['ALL', 'JOB', 'GENERAL'], default: 'ALL' },
  deleted: { ...str, enum: ['exclude', 'include', 'only'], default: 'exclude' },
  sort: { ...str, enum: ['DATE_DESC', 'DATE_ASC', 'AMOUNT_DESC', 'NAME_ASC'], default: 'DATE_DESC' },
  ...pagination,
};
type Contract = {
  input?: SchemaObject;
  output?: SchemaObject;
  query?: Record<string, SchemaObject>;
  requiredQuery?: string[];
  description: string;
  csv?: boolean;
};
export function addExpenseContracts(document: OpenAPIObject) {
  const contracts: Record<string, Contract> = {
    'get /expenses': {
      output: expensePage,
      query: filters,
      description:
        'Company-scoped paginated expenses; FIELD only own submissions with recipient self or none. Totals cover all matching nondeleted rows, independently of pagination. Supply both business-date bounds or neither; inclusive range maximum 366 days.',
    },
    'post /expenses': {
      input: {
        oneOf: [
          create,
          object(
            {
              jobId: str,
              description: { ...str, minLength: 1, maxLength: 500 },
              amountCents: cents,
              incurredAt: timestamp,
              idempotencyKey: key,
            },
            ['jobId', 'description', 'amountCents', 'incurredAt'],
          ),
        ],
      },
      output: expense,
      description:
        'Create signed expense with historical code label. Modern requests require retry key; legacy timestamp requests without a key are independent creates. A replay checks current access then returns the original response.',
    },
    'get /expenses/{id}': {
      output: object({ ...expenseFields, receipts: array(receipt), adjustments: array(expense) }),
      description:
        'Scoped detail including retained receipt history and visible adjustments. Current recipient privacy applies even to original submitters.',
    },
    'patch /expenses/{id}': {
      input: { ...object({ ...editable, version }, ['version']), minProperties: 2 },
      output: expense,
      description:
        'Versioned unpaid correction; omitted values preserved, explicit null clears links. Paid/deleted immutable. FIELD requires current assignment. Original incurredAt and historical code label survive unrelated edits.',
    },
    'delete /expenses/{id}': {
      input: removal,
      output: expense,
      description: 'Versioned audited soft deletion of unpaid expense only.',
    },
    'post /expenses/{id}/adjustments': {
      input: object({ ...editable, idempotencyKey: key, adjustmentReason: { ...str, minLength: 1, maxLength: 1000 } }, [
        'name',
        'amountCents',
        'expenseDate',
        'idempotencyKey',
        'adjustmentReason',
      ]),
      output: expense,
      description:
        'ADMIN paid-original correction. New signed record; job/code/reimbursement are explicit independent choices. No unpay or wage deduction.',
    },
    'get /expenses/{id}/history': {
      output: object({
        items: array(
          object(
            {
              id: str,
              action: str,
              createdAt: timestamp,
              actor: nullable(object({ id: str, name: str })),
              before: nullable(object(snapshotFields)),
              after: nullable(object(snapshotFields)),
              reason: nullable(str),
              receipt: object({ id: str, fileName: str, sha256: nullable(str) }),
            },
            ['id', 'action', 'createdAt', 'actor', 'before', 'after', 'reason'],
          ),
        ),
      }),
      description:
        "Authorization and history read at one repeatable snapshot. No wage, object key or URL; FIELD never sees another recipient's claim snapshot.",
    },
    'get /expense-options': {
      output: object({
        jobs: array(object({ id: str, number: integer, title: str, clientName: str, status: str })),
        jobsHasMore: bool,
        users: array(person),
        codes: array(code),
        canManageCodes: bool,
        canConfirmPayroll: bool,
      }),
      query: { q: { ...str, maxLength: 200 }, jobId: str },
      description:
        'Scoped active-job search, first50 plus optional selected historical job. Safe recipients include historical inactive employees; new assignments require active recipients.',
    },
    'get /expense-codes': {
      output: array(code),
      query: { includeInactive: { ...str, enum: ['true', 'false'] } },
      description: 'Company codes, active by default.',
    },
    'post /expense-codes': {
      input: object({ label: { ...str, minLength: 1, maxLength: 100 } }),
      output: code,
      description: 'ADMIN creates normalized case-insensitive unique code.',
    },
    'patch /expense-codes/{id}': {
      input: {
        ...object({ version, label: { ...str, minLength: 1, maxLength: 100 }, active: bool }, ['version']),
        minProperties: 2,
      },
      output: code,
      description: 'ADMIN versioned rename/archive/reactivation; expense label snapshots retained.',
    },
    'post /expenses/{id}/receipts': {
      input: object({
        version,
        fileName: { ...str, minLength: 1, maxLength: 200 },
        contentType: receipt.properties!.contentType as SchemaObject,
        size: { ...integer, minimum: 1, maximum: 20971520 },
      }),
      output: object({ id: str, uploadUrl: str, expiresInSeconds: integer, expenseVersion: version }),
      description:
        'Reserve private upload; max10 pending/ready, increments expense version. PUT exact bytes to returned URL then complete.',
    },
    'post /expense-receipts/{id}/complete': {
      input: object({}),
      output: object({ id: str, status: { ...str, enum: ['READY'] }, expenseVersion: version }),
      description:
        'Decode/validate bytes then seal separate immutable private object and hash. READY read-authorized retries are pure, including after payment/deletion; pending immutable records reject.',
    },
    'get /expense-receipts/{id}/download': {
      output: object({ url: str, expiresInSeconds: integer }),
      description: 'Current expense authorization; sealed exact bytes with attachment disposition, URL expires60s.',
    },
    'delete /expense-receipts/{id}': {
      input: removal,
      output: object({ id: str, deletedAt: timestamp, expenseVersion: version }),
      description:
        'Versioned receipt soft deletion on unpaid nondeleted expense; retained sealed bytes remain auditable.',
    },
    'get /expense-reports': {
      output: expensePage,
      query: filters,
      requiredQuery: ['from', 'to'],
      description:
        'Scoped report by inclusive business dates, maximum 366 days; full filtered totals and explicit pagination.',
    },
    'get /expense-reports/csv': {
      query: filters,
      requiredQuery: ['from', 'to'],
      csv: true,
      description:
        'All matching rows, ignores pagination, maximum 10000 then 409. Formula-escaped CSV with stable IDs; no email or external delivery.',
    },
    'get /payroll-batches': {
      output: page(batch),
      query: { userId: str, ...pagination },
      description:
        'ADMIN immutable payment-confirmation evidence, including exact selected versions and historical costs.',
    },
    'get /payroll-batches/{id}': {
      output: batch,
      description:
        'ADMIN company-scoped immutable batch, actor name snapshot. No funds transferred or calculated net wages.',
    },
    'post /timesheets/confirm-payroll': {
      input: object(
        {
          userIds: { ...array(str), minItems: 1, maxItems: 100, uniqueItems: true },
          throughDate: date,
          idempotencyKey: key,
          includeTime: { ...bool, default: true },
          expenses: {
            ...array(object({ id: str, version })),
            maxItems: 500,
            description:
              'Distinct explicit positive pending claims for selected recipients. Expense dates independent of hours cutoff.',
          },
        },
        ['userIds', 'throughDate', 'idempotencyKey'],
      ),
      output: object(
        {
          updatedCount: integer,
          throughDate: date,
          userIds: array(str),
          batchId: str,
          includeTime: bool,
          paidExpenseCount: integer,
          paidExpenseCents: integer,
          timeEntryIds: array(str),
          expenseIds: array(str),
          timeCostCents: integer,
          payableSeconds: integer,
          confirmedAt: timestamp,
        },
        ['updatedCount', 'throughDate', 'userIds'],
      ),
      description:
        'ADMIN atomic external-payment confirmation, approves included hours and pays only explicit versioned claims. includeTime:false never changes hours. Default true/empty expense selection keeps the retry fingerprints of older requests; historical replay returns its original result without fabricating a batch.',
    },
  };
  for (const [key, contract] of Object.entries(contracts)) {
    const [method, path] = key.split(' '),
      operation = document.paths[`/api/v1${path}`]?.[method as 'get' | 'post' | 'patch' | 'delete'];
    if (!operation) continue;
    operation.description = contract.description;
    operation.security = [{ cookie: [] }];
    if (contract.input)
      operation.requestBody = { required: true, content: { 'application/json': { schema: contract.input } } };
    if (contract.output)
      operation.responses[method === 'post' ? '201' : '200'] = {
        description: 'Success',
        content: { 'application/json': { schema: contract.output } },
      };
    if (contract.csv)
      operation.responses['200'] = { description: 'CSV attachment', content: { 'text/csv': { schema: str } } };
    if (contract.query)
      operation.parameters = [
        ...(operation.parameters ?? []).filter((item) => !('in' in item) || item.in !== 'query'),
        ...Object.entries(contract.query).map(([name, schema]) => ({
          name,
          in: 'query' as const,
          required: contract.requiredQuery?.includes(name) ?? false,
          schema,
        })),
      ];
    for (const [status, description] of Object.entries({
      400: 'Invalid data or unsupported receipt',
      401: 'Authentication required',
      403: 'Role or current assignment denied',
      404: 'Scoped record unavailable',
      409: 'Stale version, immutable record, retry conflict or report limit',
      503: 'Receipt worker or storage unavailable',
    }))
      operation.responses[status] = { description };
  }
  return document;
}

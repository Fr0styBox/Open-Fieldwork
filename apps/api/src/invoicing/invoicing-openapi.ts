import { OpenAPIObject } from '@nestjs/swagger';
import { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
const str: SchemaObject = { type: 'string' },
  bool: SchemaObject = { type: 'boolean' },
  int: SchemaObject = { type: 'integer' };
const date: SchemaObject = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', example: '2026-10-15' },
  instant: SchemaObject = { type: 'string', format: 'date-time' };
const obj = (properties: Record<string, SchemaObject>, required = Object.keys(properties)): SchemaObject => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const arr = (items: SchemaObject): SchemaObject => ({ type: 'array', items });
const nullable = (value: SchemaObject): SchemaObject => ({ ...value, nullable: true });
const version: SchemaObject = { ...int, minimum: 1 };
const ref = obj({ id: str, version });
const refs: SchemaObject = { ...arr(ref), maxItems: 366 };
const custom = obj(
  {
    unit: { ...str, enum: ['DAY', 'WEEK', 'MONTH', 'YEAR'] },
    interval: { ...int, minimum: 1, maximum: 365 },
    weekdays: { ...arr({ ...int, minimum: 0, maximum: 6 }), minItems: 1, maxItems: 7 },
    monthDays: {
      ...arr({
        oneOf: [
          { ...int, minimum: 1, maximum: 31 },
          { ...str, enum: ['LAST'] },
        ],
      }),
      minItems: 1,
      maxItems: 32,
    },
    ordinalWeekdays: {
      ...arr(obj({ ordinal: { ...int, minimum: 1, maximum: 4 }, weekday: { ...int, minimum: 0, maximum: 6 } })),
      minItems: 1,
      maxItems: 28,
    },
    months: { ...arr({ ...int, minimum: 1, maximum: 12 }), minItems: 1, maxItems: 12 },
  },
  ['unit', 'interval'],
);
const planInput = obj(
  {
    version: { ...int, minimum: 0 },
    mode: { ...str, enum: ['NONE', 'AFTER_VISIT', 'ON_CLOSE', 'MONTH_END', 'CUSTOM'] },
    startDate: date,
    endDate: date,
    custom,
    includePast: bool,
  },
  ['version', 'mode'],
);
const staff = obj({ id: str, name: str, active: bool, role: { ...str, enum: ['ADMIN', 'OFFICE', 'FIELD'] } });
const reminder = obj({
  id: str,
  version,
  jobId: str,
  jobNumber: int,
  jobTitle: str,
  client: obj({ id: str, name: str }),
  property: nullable(obj({ id: str, name: nullable(str), address: str })),
  planId: nullable(str),
  planVersion: nullable(int),
  source: { ...str, enum: ['MANUAL', 'AFTER_VISIT', 'LATE_VISIT', 'ON_CLOSE', 'CALENDAR'] },
  dueDate: date,
  dueClass: nullable({ ...str, enum: ['FUTURE', 'DUE', 'OVERDUE'] }),
  companyTimeZone: str,
  coverage: { ...str, enum: ['JOB', 'VISIT', 'PERIOD'] },
  visitId: nullable(str),
  coverageStartDate: nullable(date),
  coverageEndDate: nullable(date),
  coverageTimeZone: nullable(str),
  periodStart: nullable(instant),
  periodEnd: nullable(instant),
  note: nullable(str),
  assignee: nullable(staff),
  state: { ...str, enum: ['OPEN', 'INVOICED', 'DISMISSED', 'CANCELED'] },
  manuallyEdited: bool,
  invoiceId: nullable(str),
  invoices: arr(obj({ id: str, number: int, status: str, totalCents: int })),
  resolutionReason: nullable(str),
  resolvedAt: nullable(instant),
  createdAt: instant,
  updatedAt: instant,
  capabilities: obj({ canEdit: bool, canDismiss: bool, canInvoice: bool }),
  reasons: arr(str),
});
const plan = obj({
  jobId: str,
  version: int,
  origin: { ...str, enum: ['LEGACY', 'DEFAULT', 'EXPLICIT'] },
  mode: planInput.properties!.mode as SchemaObject,
  startDate: nullable(date),
  endDate: nullable(date),
  custom: nullable(custom),
  timeZone: str,
  billingBasis: { ...str, enum: ['MANUAL', 'PER_VISIT', 'FIXED_PERIOD'] },
  reminders: arr(reminder),
  capabilities: obj({ canEdit: bool }),
});
const settings = obj({
  version,
  defaultAssignee: nullable(staff),
  staff: arr(staff),
  capabilities: obj({ canEdit: bool }),
});
const previewInput = obj(
  {
    reminders: { ...refs, minItems: 1 },
    visitIds: { ...arr(str), minItems: 1, maxItems: 52 },
    periodStart: instant,
    periodEnd: instant,
  },
  ['reminders'],
);
const line: SchemaObject = obj({
  name: str,
  quantity: { type: 'number' },
  unitPriceCents: int,
  unitCostCents: int,
  taxable: bool,
  totalCents: int,
  position: int,
});
export function addInvoicingContracts(document: OpenAPIObject) {
  const routes: Record<string, { input?: SchemaObject; output: SchemaObject; description: string }> = {
    'get /invoicing-settings': {
      output: settings,
      description:
        'Office/Admin internal invoicing defaults; current active office assignee options. No customer delivery.',
    },
    'patch /invoicing-settings': {
      input: obj({ version, defaultAssigneeId: nullable(str) }),
      output: settings,
      description: 'ADMIN only; versioned default applies to newly created reminders, preserving existing assignments.',
    },
    'get /invoicing-options': {
      output: obj({
        jobs: arr(
          obj({
            id: str,
            number: int,
            title: str,
            status: str,
            clientId: str,
            clientName: str,
            recurring: bool,
            billingBasis: str,
          }),
        ),
        hasMore: bool,
      }),
      description: 'Company-scoped job search, maximum 50; optional exact jobId lookup.',
    },
    'get /jobs/{id}/invoicing-plan': {
      output: plan,
      description: 'Legacy absence is NONE/version0. Billing basis and reminder cadence are independent.',
    },
    'patch /jobs/{id}/invoicing-plan': {
      input: planInput,
      output: plan,
      description:
        'Versioned finite calendar/event plan. Preserve due, manually edited and resolved history; replace future unmodified calendar rows. Explicit includePast required for historical dates. Five calendar years/366 occurrences, each coverage window<=366 elapsed days.',
    },
    'post /jobs/{id}/invoicing-plan/preview': {
      input: planInput,
      output: obj({
        jobId: str,
        version: int,
        mode: str,
        timeZone: str,
        dates: arr(
          obj({
            dueDate: date,
            coverageStartDate: date,
            coverageEndDate: date,
            periodStart: instant,
            periodEnd: instant,
            past: bool,
          }),
        ),
        retainedReminderIds: arr(str),
        replacedReminderIds: arr(str),
        warnings: arr(str),
      }),
      description:
        'Pure preview shares exact persistence generator. Invalid month dates skip; LAST resolves actual month end. Stored financial UTC coverage never shifts with due date/company timezone edits.',
    },
    'get /invoicing-reminders': {
      output: obj({
        items: arr(reminder),
        total: int,
        limit: int,
        offset: int,
        hasMore: bool,
        totals: obj({ open: int, due: int, overdue: int, invoiced: int, dismissed: int, canceled: int }),
        companyTimeZone: str,
      }),
      description:
        'Paginated staff queue. Due class uses current company-local today; totals cover all matching rows through DB aggregates.',
    },
    'post /invoicing-reminders': {
      input: obj(
        {
          jobId: str,
          dueDate: date,
          coverage: { ...str, enum: ['JOB', 'VISIT', 'PERIOD'] },
          visitId: str,
          coverageStartDate: date,
          coverageEndDate: date,
          assigneeId: nullable(str),
          note: { ...str, maxLength: 2000 },
          idempotencyKey: { ...str, minLength: 8, maxLength: 150 },
        },
        ['jobId', 'dueDate', 'coverage', 'idempotencyKey'],
      ),
      output: reminder,
      description:
        'Explicit manual staff work. Coverage XOR validated; exact replay returns original response. No invoice, message or payment is created.',
    },
    'get /invoicing-reminders/{id}': {
      output: reminder,
      description: 'Company-owned internal reminder, current staff capabilities and original financial coverage.',
    },
    'patch /invoicing-reminders/{id}': {
      input: obj({ version, dueDate: date, assigneeId: nullable(str), note: nullable({ ...str, maxLength: 2000 }) }, [
        'version',
      ]),
      output: reminder,
      description:
        'OPEN only; optimistic correction. Due date does not change immutable service coverage; explicit edit survives plan regeneration.',
    },
    'post /invoicing-reminders/{id}/dismiss': {
      input: obj({ version, reason: { ...str, minLength: 1, maxLength: 1000 } }),
      output: reminder,
      description: 'Audited no-invoice dismissal. Never marks work invoiced or deletes history.',
    },
    'get /invoicing-reminders/{id}/history': {
      output: obj({
        items: arr(
          obj({
            id: str,
            action: str,
            createdAt: instant,
            actor: nullable(obj({ id: str, name: str })),
            before: { nullable: true },
            after: { nullable: true },
            reason: nullable(str),
          }),
        ),
      }),
      description: 'Retained actor/time/before-after history, company-scoped.',
    },
    'post /invoicing-reminders/preview-invoice': {
      input: previewInput,
      output: obj({
        jobId: str,
        kind: { ...str, enum: ['ONE_OFF', 'RECURRING'] },
        eligible: bool,
        reasons: arr(str),
        createRequest: nullable(obj({ path: str, body: { type: 'object', additionalProperties: true } })),
        totals: nullable(obj({ subtotalCents: int, discountCents: int, taxBps: int, taxCents: int, totalCents: int })),
        lineItems: arr(line),
        visits: arr(obj({ id: str, startAt: instant, status: str, reserved: bool })),
        resolutions: arr(obj({ id: str, willResolve: bool, reason: nullable(str) })),
        previewToken: nullable(str),
      }),
      description:
        'Read-only same-job draft preparation. Returns complete covered candidate visit set, including incomplete/reserved visits. Fixed price accepts exactly one reminder/window. Partial per-visit invoices retain unresolved reminders. Token detects pricing/selection/version changes.',
    },
  };
  for (const [key, value] of Object.entries(routes)) {
    const [method, path] = key.split(' ');
    const operation = document.paths[`/api/v1${path}`]?.[method as 'get' | 'post' | 'patch'];
    if (!operation) continue;
    operation.description = value.description;
    operation.security = [{ cookie: [] }];
    if (value.input)
      operation.requestBody = { required: true, content: { 'application/json': { schema: value.input } } };
    operation.responses[method === 'post' ? '201' : '200'] = {
      description: 'Success',
      content: { 'application/json': { schema: value.output } },
    };
    for (const [status, description] of Object.entries({
      400: 'Invalid dates/coverage/rule',
      401: 'Authentication required',
      403: 'Office/Admin permission required',
      404: 'Company-scoped record not found',
      409: 'Stale version/preview, overlap, already claimed work or replay conflict',
    }))
      operation.responses[status] = { description };
  }
  const queue = document.paths['/api/v1/invoicing-reminders']?.get;
  if (queue)
    queue.parameters = Object.entries({
      jobId: str,
      clientId: str,
      assigneeId: str,
      search: str,
      state: reminder.properties!.state as SchemaObject,
      due: { ...str, enum: ['FUTURE', 'DUE', 'OVERDUE', 'READY'] },
      from: date,
      to: date,
      limit: { ...int, minimum: 1, maximum: 100, default: 50 },
      offset: { ...int, minimum: 0, maximum: 1000000, default: 0 },
    }).map(([name, schema]) => ({ name, in: 'query', required: false, schema }));
  const options = document.paths['/api/v1/invoicing-options']?.get;
  if (options)
    options.parameters = ['search', 'jobId'].map((name) => ({ name, in: 'query', required: false, schema: str }));
  const one = document.paths['/api/v1/jobs/{id}/invoice']?.post;
  if (one)
    one.requestBody = {
      required: false,
      content: {
        'application/json': {
          schema: obj(
            {
              dueAt: instant,
              reminders: refs,
              previewToken: { ...str, minLength: 64, maxLength: 64 },
              idempotencyKey: { ...str, minLength: 8, maxLength: 150 },
            },
            [],
          ),
        },
      },
    };
  const cycle = document.paths['/api/v1/jobs/{id}/billing-invoices']?.post;
  if (cycle?.requestBody && !('$ref' in cycle.requestBody)) {
    const schema = cycle.requestBody.content['application/json']?.schema;
    if (schema && !('$ref' in schema))
      schema.properties = {
        ...schema.properties,
        reminders: refs,
        previewToken: { ...str, minLength: 64, maxLength: 64 },
      };
  }
  return document;
}

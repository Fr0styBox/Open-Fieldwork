import { OpenAPIObject } from '@nestjs/swagger';
import { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
const str: SchemaObject = { type: 'string' };
const date: SchemaObject = { type: 'string', format: 'date-time' };
const nullableId: SchemaObject = { ...str, nullable: true };
const version: SchemaObject = { type: 'integer', minimum: 1 };
const key: SchemaObject = { type: 'string', minLength: 8, maxLength: 150 };
const object = (properties: Record<string, SchemaObject>, required: string[] = []): SchemaObject => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const activity = {
  userId: str,
  categoryId: str,
  jobId: nullableId,
  visitId: nullableId,
  assessmentId: nullableId,
  note: { type: 'string', maxLength: 5000 } as SchemaObject,
};
// A browser location sent with the person's own timer start, switch or stop.
const location = object(
  {
    latitude: { type: 'number', minimum: -90, maximum: 90 },
    longitude: { type: 'number', minimum: -180, maximum: 180 },
    accuracyMeters: { type: 'number', exclusiveMinimum: true, minimum: 0, maximum: 100000 },
    capturedAt: date,
  },
  ['latitude', 'longitude', 'accuracyMeters', 'capturedAt'],
);
const waypoint = object({
  kind: { type: 'string', enum: ['START', 'STOP'] },
  latitude: { type: 'number' },
  longitude: { type: 'number' },
  accuracyMeters: { type: 'number' },
  capturedAt: date,
});
const totals = object({
  totalSeconds: { type: 'number' },
  payableSeconds: { type: 'number' },
  unpaidSeconds: { type: 'number' },
  runningSeconds: { type: 'number' },
});
const entry: SchemaObject = {
  type: 'object',
  description:
    'Wage and cost fields are omitted for FIELD. categoryName/payable/hourlyCostCents are historical snapshots. Running entries retain zero stored duration; elapsedSeconds is derived from serverNow.',
  properties: {
    id: str,
    userId: str,
    jobId: nullableId,
    visitId: nullableId,
    assessmentId: nullableId,
    categoryId: str,
    categoryCode: str,
    categoryName: str,
    payable: { type: 'boolean' },
    startedAt: date,
    endedAt: { ...date, nullable: true },
    durationSeconds: { type: 'number', minimum: 0 },
    durationMinutes: { type: 'number', minimum: 0 },
    elapsedSeconds: { type: 'number', minimum: 0 },
    note: { ...str, nullable: true },
    source: { type: 'string', enum: ['MANUAL', 'TIMER'] },
    status: { type: 'string', enum: ['UNAPPROVED', 'APPROVED', 'PAID'] },
    version,
    deletedAt: { ...date, nullable: true },
    approvedAt: { ...date, nullable: true },
    paidAt: { ...date, nullable: true },
    isRunning: { type: 'boolean' },
    canEdit: { type: 'boolean' },
    canDelete: { type: 'boolean' },
    canStop: { type: 'boolean' },
    hourlyCostCents: { type: 'integer' },
    costCents: { type: 'integer' },
    user: object({ id: str, name: str }),
    job: { ...object({ id: str, number: { type: 'integer' }, title: str }), nullable: true },
    assessment: { ...object({ id: str, request: object({ id: str, title: str }) }), nullable: true },
    breakMinutes: { type: 'integer', minimum: 1, maximum: 240, nullable: true },
    waypoints: {
      type: 'array',
      maxItems: 2,
      items: waypoint,
      description: 'Where the timer started and stopped, when recorded',
    },
  },
};
const category = object({
  id: str,
  code: str,
  name: str,
  payable: { type: 'boolean' },
  builtIn: { type: 'boolean' },
  active: { type: 'boolean' },
  description: { type: 'string', nullable: true },
  icon: { type: 'string', nullable: true },
  version,
});
const settings = object({
  version: { type: 'integer', minimum: 0 },
  weekStartsOn: { type: 'integer', minimum: 0, maximum: 6 },
  displayFormat: { type: 'string', enum: ['HOURS_MINUTES', 'DECIMAL'] },
  recordTimerLocation: { type: 'boolean' },
  timeZone: str,
});
const snapshot = object({ serverNow: date, entry: { ...entry, nullable: true } });
// Payroll confirmation also takes includeTime and the exact expense claims (id and version) being paid.
const payrollReview = (): SchemaObject => ({
  ...review,
  properties: {
    ...(review.properties ?? {}),
    includeTime: { type: 'boolean', default: true },
    expenses: {
      type: 'array',
      maxItems: 500,
      default: [],
      items: object({ id: str, version: { type: 'integer', minimum: 1 } }, ['id', 'version']),
    },
  },
});
const review = object(
  {
    userIds: { type: 'array', items: str, minItems: 1, maxItems: 100, uniqueItems: true },
    throughDate: { type: 'string', format: 'date' },
    idempotencyKey: key,
  },
  ['userIds', 'throughDate', 'idempotencyKey'],
);
type Contract = { input?: SchemaObject; output?: SchemaObject; description: string };
export function addTimeContracts(document: OpenAPIObject) {
  const contracts: Record<string, Contract> = {
    'get /time-categories': {
      output: { type: 'array', items: category },
      description:
        'All enabled and disabled categories, including historical labels. Built-ins are initialized idempotently.',
    },
    'post /time-categories': {
      input: object(
        {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          description: { type: 'string', maxLength: 200, nullable: true },
          icon: {
            type: 'string',
            enum: [
              'briefcase',
              'wrench',
              'truck',
              'package',
              'phone',
              'clipboard',
              'leaf',
              'hammer',
              'coffee',
              'users',
              'droplets',
              'sprout',
            ],
            nullable: true,
          },
        },
        ['name'],
      ),
      output: category,
      description:
        "Office users with everyone's timesheets and administrators; maximum six custom labels, including disabled ones. Custom activities are payable.",
    },
    'patch /time-categories/{id}': {
      input: object(
        {
          version,
          name: { type: 'string', minLength: 1, maxLength: 80 },
          active: { type: 'boolean' },
          description: { type: 'string', maxLength: 200, nullable: true },
          icon: {
            type: 'string',
            enum: [
              'briefcase',
              'wrench',
              'truck',
              'package',
              'phone',
              'clipboard',
              'leaf',
              'hammer',
              'coffee',
              'users',
              'droplets',
              'sprout',
            ],
            nullable: true,
          },
        },
        ['version'],
      ),
      output: category,
      description:
        "Office users with everyone's timesheets and administrators. Only Office/Supplies/custom labels rename; only custom labels have a description (blank or null clears it) and an icon. Existing entry snapshots are preserved.",
    },
    'get /time-settings': {
      output: settings,
      description: 'Company timezone, totals format, and week start. Initial settings version may be zero.',
    },
    'patch /time-settings': {
      input: object(
        {
          version: { type: 'integer', minimum: 0 },
          weekStartsOn: { type: 'integer', minimum: 0, maximum: 6 },
          displayFormat: { type: 'string', enum: ['HOURS_MINUTES', 'DECIMAL'] },
          recordTimerLocation: { type: 'boolean' },
        },
        ['version'],
      ),
      output: settings,
      description:
        "Office users with everyone's timesheets and administrators; changes grouping/display without changing recorded timestamps. Only administrators change recordTimerLocation.",
    },
    'get /timers/active': {
      output: snapshot,
      description: 'Persistent running timer for self or an OFFICE/ADMIN-selected employee.',
    },
    'post /timers/start': {
      input: object(
        {
          ...activity,
          idempotencyKey: key,
          expectedActiveId: nullableId,
          clientAt: date,
          breakMinutes: { type: 'integer', minimum: 1, maximum: 240, nullable: true },
          location,
        },
        ['idempotencyKey', 'expectedActiveId'],
      ),
      output: object({ serverNow: date, entry, stoppedEntry: { ...entry, nullable: true } }),
      description:
        "Atomically stop the expected current activity and start this one at one server timestamp. Key replay returns current state of the original entry, never restarts it. A location is accepted only when the company records them and only for the caller's own timer; on a switch it is also the stop of the previous activity.",
    },
    'post /timers/{id}/stop': {
      input: object({ idempotencyKey: key, clientAt: date, location }, ['idempotencyKey']),
      output: snapshot,
      description:
        'Stop this exact entry, including long-running or zero-second timers. Retrying a stopped ID never stops a newer timer. A location follows the same rules as a start.',
    },
    'get /time-entries': {
      output: { type: 'array', items: entry },
      description:
        'Paginated array with X-Total-Count, X-Result-Limit, X-Result-Offset. FIELD own entries only; includeDeleted requires OFFICE/ADMIN.',
    },
    'post /time-entries': {
      input: object({ ...activity, startedAt: date, endedAt: date, idempotencyKey: key }, ['startedAt', 'endedAt']),
      output: entry,
      description:
        'Manual entry, one second through 24 hours. Existing job/visit payloads remain supported. Direct manual Break creation is unavailable; use timer then edit.',
    },
    'patch /time-entries/{id}': {
      input: object({ ...activity, version, startedAt: date, endedAt: date }, ['version']),
      output: entry,
      description:
        'Optimistic version required. Running entries only start/notes. FIELD cannot edit approved entries; paid entries are immutable. Ordinary edits retain wage/category snapshots.',
    },
    'post /time-entries/{id}/delete': {
      input: object({ version, idempotencyKey: key }, ['version', 'idempotencyKey']),
      output: entry,
      description:
        'Audited soft deletion; running entries cannot be deleted. Paid corrections require ADMIN delete plus explicit replacement.',
    },
    'get /time-entries/{id}/history': {
      output: object({
        items: {
          type: 'array',
          items: object({
            id: str,
            action: str,
            createdAt: date,
            actor: { ...object({ id: str, name: str }), nullable: true },
            before: { ...entry, nullable: true },
            after: { ...entry, nullable: true },
          }),
        },
      }),
      description: 'Persistent before/after history. FIELD wage and cost redaction also applies inside snapshots.',
    },
    'get /timesheets': {
      output: object({
        serverNow: date,
        timeZone: str,
        from: date,
        to: date,
        days: { type: 'array', items: str },
        entries: { type: 'array', items: entry },
        settings,
        totals,
        users: {
          type: 'array',
          items: object({
            id: str,
            name: str,
            ...(totals.properties as Record<string, SchemaObject>),
            days: {
              type: 'array',
              items: object({ date: str, ...(totals.properties as Record<string, SchemaObject>) }),
            },
          }),
        },
      }),
      description:
        'Complete day/week data, never truncated. UTC intervals clip at company-local midnight, with actual DST duration and cumulative whole-second allocation. Running totals remain separate.',
    },
    'post /timesheets/approve': {
      input: review,
      output: object({ updatedCount: { type: 'integer' }, throughDate: str, userIds: { type: 'array', items: str } }),
      description:
        'OFFICE/ADMIN; stopped nondeleted entries ending at or before the next local midnight. Increments versions; later authorized edits preserve approval.',
    },
    'post /timesheets/confirm-payroll': {
      input: payrollReview(),
      output: object({ updatedCount: { type: 'integer' }, throughDate: str, userIds: { type: 'array', items: str } }),
      description:
        'ADMIN only: records a payment made outside Open Fieldwork for hours through the cutoff (unless includeTime is false) and for the selected expense claims at their exact versions, in one immutable payroll batch; also approves unapproved entries. Expense reimbursement records are included. No money is transferred and there is no overtime, net-pay calculation or reversal.',
    },
  };
  for (const [key, contract] of Object.entries(contracts)) {
    const [method, path] = key.split(' ');
    const operation = document.paths[`/api/v1${path}`]?.[method as 'get' | 'post' | 'patch'];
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
    for (const [code, description] of Object.entries({
      '400': 'Invalid input',
      '401': 'Authentication required',
      '403': 'Permission denied',
      '404': 'Not found',
      '409': 'Stale version, overlap, or retry conflict',
    }))
      operation.responses[code] = { description };
  }
  const query = (path: string, fields: Record<string, SchemaObject>, required: string[] = []) => {
    const operation = document.paths[`/api/v1${path}`]?.get;
    if (operation)
      operation.parameters = Object.entries(fields).map(([name, schema]) => ({
        name,
        in: 'query',
        required: required.includes(name),
        schema,
      }));
  };
  query('/timers/active', { userId: str });
  query('/time-entries', {
    userId: str,
    jobId: str,
    from: date,
    to: date,
    includeDeleted: { type: 'boolean' },
    limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
    offset: { type: 'integer', minimum: 0, default: 0 },
  });
  query(
    '/timesheets',
    {
      date: { type: 'string', format: 'date' },
      view: { type: 'string', enum: ['day', 'week'], default: 'week' },
      userId: str,
    },
    ['date'],
  );
  return document;
}

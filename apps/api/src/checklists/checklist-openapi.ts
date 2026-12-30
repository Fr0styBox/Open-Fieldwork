import { OpenAPIObject } from '@nestjs/swagger';
import { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { fieldTypes } from './checklist-policy';
const string: SchemaObject = { type: 'string' },
  boolean: SchemaObject = { type: 'boolean' },
  version: SchemaObject = { type: 'integer', minimum: 1 };
const date: SchemaObject = { type: 'string', format: 'date-time' };
const object = (properties: Record<string, SchemaObject>, required: string[] = []): SchemaObject => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const array = (items: SchemaObject): SchemaObject => ({ type: 'array', items });
const key: SchemaObject = { type: 'string', minLength: 8, maxLength: 150 };
const field = object(
  {
    id: {
      type: 'string',
      pattern: '^[A-Za-z0-9_-]{1,100}$',
      description: 'Stable ID; reserved prototype identifiers rejected',
    },
    type: { type: 'string', enum: [...fieldTypes] },
    label: { type: 'string', minLength: 1, maxLength: 200 },
    description: { type: 'string', maxLength: 5000 },
    required: boolean,
    options: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 200 },
      minItems: 1,
      maxItems: 100,
      uniqueItems: true,
    },
  },
  ['id', 'type', 'label', 'required'],
);
const sections: SchemaObject = {
  type: 'array',
  minItems: 1,
  maxItems: 20,
  items: object(
    {
      id: string,
      title: { type: 'string', minLength: 1, maxLength: 200 },
      fields: { type: 'array', minItems: 1, maxItems: 100, items: field },
    },
    ['id', 'title', 'fields'],
  ),
};
const definition = object({ sections }, ['sections']);
const templateInput = object(
  {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    description: { type: 'string', maxLength: 5000 },
    active: { ...boolean, default: true },
    autoAttachJobs: boolean,
    autoAttachAssessments: boolean,
    sections,
  },
  ['name', 'autoAttachJobs', 'autoAttachAssessments', 'sections'],
);
const template = object({
  id: string,
  companyId: string,
  name: string,
  description: { ...string, nullable: true },
  active: boolean,
  autoAttachJobs: boolean,
  autoAttachAssessments: boolean,
  version,
  currentRevisionId: string,
  definition,
  createdAt: date,
  updatedAt: date,
});
const answer: SchemaObject = {
  nullable: true,
  anyOf: [
    string,
    { type: 'number', minimum: -1e9, maximum: 1e9 },
    boolean,
    object({ assetIds: { type: 'array', maxItems: 10, uniqueItems: true, items: string } }, ['assetIds']),
    object({ assetId: string, signerName: { type: 'string', minLength: 1, maxLength: 200 } }, [
      'assetId',
      'signerName',
    ]),
  ],
};
const answers: SchemaObject = {
  type: 'object',
  additionalProperties: answer,
  description:
    'Full replacement map keyed by snapshot field IDs. Null clears an answer; exact type determined by field.',
};
const progress = object({
  requiredCount: { type: 'integer' },
  answeredRequiredCount: { type: 'integer' },
  missingRequired: array(object({ fieldId: string, label: string })),
});
const person = object({ id: string, name: string });
const report = object({
  template: object({ id: string, name: string }),
  from: date,
  to: date,
  columns: array(
    object({
      fieldId: string,
      label: string,
      type: { type: 'string', enum: [...fieldTypes] },
      revisionVersion: version,
      removed: {
        ...boolean,
        description: 'The question is not in the current template; label from the newest revision that had it',
      },
    }),
  ),
  rows: array(
    object({
      instanceId: string,
      submissionId: string,
      templateRevisionId: string,
      revisionVersion: version,
      targetType: { type: 'string', enum: ['VISIT', 'ASSESSMENT'] },
      visitId: { ...string, nullable: true },
      assessmentId: { ...string, nullable: true },
      jobId: { ...string, nullable: true },
      scheduledAt: date,
      clientName: string,
      clientEmail: { ...string, nullable: true },
      clientPhone: { ...string, nullable: true },
      serviceAddress: { ...string, nullable: true },
      lastEmail: {
        ...object({ at: date, local: { ...boolean, description: 'Captured by the local test mailbox, not sent' } }),
        nullable: true,
        description:
          'Latest email of this form the relay accepted or Mailpit captured; queued or failed ones are not counted',
      },
      sourceTitle: string,
      savedAt: date,
      savedBy: person,
      progress,
      answers,
    }),
  ),
});
const instance = object({
  id: string,
  version,
  templateId: string,
  templateRevisionId: string,
  templateName: string,
  targetType: { type: 'string', enum: ['VISIT', 'ASSESSMENT'] },
  jobId: { ...string, nullable: true },
  visitId: { ...string, nullable: true },
  assessmentId: { ...string, nullable: true },
  definition,
  answers,
  savedAt: { ...date, nullable: true },
  savedBy: { ...person, nullable: true },
  progress,
  canEdit: boolean,
});
const jobForms = object({
  bindings: array(
    object({
      id: string,
      companyId: string,
      jobId: string,
      templateId: string,
      templateRevisionId: string,
      templateName: string,
      createdAt: date,
    }),
  ),
  instances: array(instance),
});
type Contract = { input?: SchemaObject; output?: SchemaObject; description: string };
export function addChecklistContracts(document: OpenAPIObject) {
  const contracts: Record<string, Contract> = {
    'get /checklist-templates': {
      output: array(template),
      description:
        'OFFICE/ADMIN. Active templates by default; definitions returned by detail endpoint. Maximum100 including inactive.',
    },
    'post /checklist-templates': {
      input: templateInput,
      output: template,
      description: 'ADMIN creates immutable first revision. At most 100 total fields across sections.',
    },
    'get /checklist-templates/{id}': { output: template, description: 'OFFICE/ADMIN current definition and metadata.' },
    'patch /checklist-templates/{id}': {
      input: object({ ...(templateInput.properties as Record<string, SchemaObject>), version }, [
        ...templateInput.required!,
        'version',
      ]),
      output: template,
      description:
        "ADMIN full replacement with optimistic version. Existing instances remain pinned; changing an existing ID's type is rejected.",
    },
    'get /jobs/{id}/checklists': {
      output: jobForms,
      description: 'Job bindings and per-visit instances. FIELD sees only exact assigned visits.',
    },
    'post /jobs/{id}/checklists': {
      input: object({ templateId: string }, ['templateId']),
      output: jobForms,
      description:
        'OFFICE/ADMIN idempotent job binding; attach to incomplete visits including overdue visits and future visits. Completed/cancelled visits retain history. Existing bindings can be retried after completion or template retirement.',
    },
    'get /checklist-instances/{id}': {
      output: instance,
      description: 'Company-scoped instance; FIELD requires assignment to its exact visit/assessment.',
    },
    'post /checklist-instances/{id}/save': {
      input: object({ version, idempotencyKey: key, answers, clientAt: date }, [
        'version',
        'idempotencyKey',
        'answers',
      ]),
      output: instance,
      description:
        "Save full typed answer replacement, including partial responses, as immutable submission. Replay returns original saved response without creating new history. Answers saved offline send clientAt (when they were saved on the device; audited as recorded offline); a version changed meanwhile is 409 'Checklist changed; refresh before saving'.",
    },
    'get /checklist-instances/{id}/history': {
      output: object({
        items: array(object({ id: string, version, savedAt: date, savedBy: person, answers, progress })),
      }),
      description: 'Saved immutable submissions, newest first.',
    },
    'post /checklist-instances/{id}/assets': {
      input: object(
        {
          fieldId: string,
          fileName: { type: 'string', maxLength: 200 },
          contentType: { type: 'string', enum: ['image/png', 'image/jpeg'] },
          size: { type: 'integer', minimum: 1, maximum: 49999999 },
          idempotencyKey: key,
        },
        ['fieldId', 'fileName', 'contentType', 'size'],
      ),
      output: object({
        id: string,
        status: { type: 'string', enum: ['PENDING', 'READY'] },
        uploadUrl: { type: 'string', nullable: true },
        expiresInSeconds: { type: 'integer' },
      }),
      description:
        'Scoped pending upload. Signature images <=1MiB; PNG/JPEG image files <50MB. Complete/seal before saving answers. With an idempotencyKey a retry returns the same asset (a fresh uploadUrl while PENDING, none once READY); the same key with other details is 409.',
    },
    'post /checklist-assets/{id}/complete': {
      output: object({ id: string, status: { type: 'string', enum: ['READY'] } }),
      description:
        'Verify decoded bytes/type/size, seal immutable private media, audit hash. A pending upload URL cannot overwrite sealed evidence.',
    },
    'get /checklist-assets/{id}/download': {
      output: object({ url: string, expiresInSeconds: { type: 'integer' } }),
      description: 'Authorized private download link expires in 60 seconds.',
    },
    'get /checklist-instances/{id}/pdf': {
      description:
        'Actual PDF of latest saved submission, saved media/signature and current company/client/property/schedule details. Never exports unsaved input;409 if never saved.',
    },
    'post /checklist-instances/{id}/email': {
      input: object(
        {
          recipient: { type: 'string', format: 'email', maxLength: 254 },
          emailSubject: { type: 'string', minLength: 1, maxLength: 200 },
          message: { type: 'string', maxLength: 5000 },
          idempotencyKey: key,
        },
        ['recipient', 'idempotencyKey'],
      ),
      output: object({
        id: string,
        outboxId: string,
        submissionId: string,
        delivery: { type: 'string', enum: ['QUEUED'] },
      }),
      description:
        'OFFICE/ADMIN queues latest saved PDF with server-pinned company/client/property/schedule metadata by email. 10 MiB rendered attachment limit.',
    },
    'get /checklist-reports': {
      output: report,
      description:
        'OFFICE/ADMIN saved-instance rows by scheduled target time [from,to), maximum 366 days. One column per stable field ID under its current label (answers saved under earlier labels included); removed questions follow, marked removed.',
    },
    'get /checklist-reports/csv': {
      description:
        'OFFICE/ADMIN direct CSV download of the same scoped report: current-label headers (removed ones marked, a repeated label adds its field ID), the chosen questions or all of them, media counts and formula escaping. An unknown question returns 400.',
    },
    'post /checklist-reports/email': {
      input: object(
        {
          templateId: string,
          from: date,
          to: date,
          columns: {
            ...string,
            maxLength: 8000,
            description: 'Field IDs of the questions to include, comma-separated; omitted means every question',
          },
        },
        ['templateId', 'from', 'to'],
      ),
      output: object({ to: { ...string, format: 'email' }, rows: { type: 'integer', minimum: 0 }, outboxId: string }),
      description:
        "OFFICE/ADMIN with the reports switch: the same report as CSV, emailed to the signed-in user's own address through the outbox (202). Over 10 MB returns 400; download the CSV instead.",
    },
  };
  for (const target of ['visits', 'assessments']) {
    contracts[`get /${target}/{id}/checklists`] = {
      output: array(instance),
      description: 'Exact target checklist instances with current saved answers/progress.',
    };
    contracts[`post /${target}/{id}/checklists`] = {
      input: object({ templateId: string }, ['templateId']),
      output: instance,
      description: 'OFFICE/ADMIN idempotent attachment to an incomplete target.',
    };
    contracts[`get /${target}/{id}/checklist-status`] = {
      output: object({
        complete: boolean,
        checklists: array(
          object({ id: string, templateName: string, ...(progress.properties as Record<string, SchemaObject>) }),
        ),
      }),
      description:
        'Required-answer preflight. Completion remains allowed after explicit completeAnyway:true acknowledgement.',
    };
  }
  for (const [key, contract] of Object.entries(contracts)) {
    const [method, path] = key.split(' '),
      operation = document.paths[`/api/v1${path}`]?.[method as 'get' | 'post' | 'patch'];
    if (!operation) continue;
    operation.description = contract.description;
    operation.security = [{ cookie: [] }];
    if (contract.input)
      operation.requestBody = { required: true, content: { 'application/json': { schema: contract.input } } };
    if (contract.output)
      operation.responses[path === '/checklist-reports/email' ? '202' : method === 'post' ? '201' : '200'] = {
        description: 'Success',
        content: { 'application/json': { schema: contract.output } },
      };
    for (const [code, description] of Object.entries({
      '400': 'Invalid form/schema/media',
      '401': 'Authentication required',
      '403': 'Permission denied',
      '404': 'Not found in accessible company scope',
      '409': 'Stale version, idempotency conflict or incomplete required answers',
      '422': 'Saved form exceeds supported PDF font or rendering limits',
    }))
      operation.responses[code] = { description };
  }
  const query = (path: string, fields: Record<string, SchemaObject>, required: string[] = []) => {
    const operation = document.paths[`/api/v1${path}`]?.get;
    if (operation)
      operation.parameters = Object.entries(fields).map(([name, schema]) => ({
        name,
        in: 'query',
        schema,
        required: required.includes(name),
      }));
  };
  query('/checklist-templates', { includeInactive: boolean });
  query('/checklist-reports', { templateId: string, from: date, to: date }, ['templateId', 'from', 'to']);
  query(
    '/checklist-reports/csv',
    {
      templateId: string,
      from: date,
      to: date,
      columns: {
        ...string,
        maxLength: 8000,
        description: 'Field IDs of the questions to include, comma-separated; omitted means every question',
      },
    },
    ['templateId', 'from', 'to'],
  );
  const patch = document.components?.schemas?.VisitPatch;
  if (patch && 'properties' in patch) patch.properties = { ...patch.properties, completeAnyway: boolean };
  for (const target of ['visits', 'assessments']) {
    const operation = document.paths[`/api/v1/${target}/{id}`]?.patch;
    if (operation)
      operation.description = `${operation.description ?? ''} Completing with missing required checklist answers returns409 CHECKLIST_INCOMPLETE; explicit completeAnyway:true records an override.`;
    if (target === 'assessments' && operation?.requestBody && 'content' in operation.requestBody) {
      const schema = operation.requestBody.content['application/json']?.schema;
      if (schema && 'properties' in schema) schema.properties = { ...schema.properties, completeAnyway: boolean };
    }
  }
  for (const [path, type] of [
    ['/checklist-instances/{id}/pdf', 'application/pdf'],
    ['/checklist-reports/csv', 'text/csv'],
  ]) {
    const operation = document.paths[`/api/v1${path}`]?.get;
    if (operation)
      operation.responses['200'] = {
        description: 'Saved export',
        content: { [type!]: { schema: { type: 'string', format: 'binary' } } },
      };
  }
  return document;
}

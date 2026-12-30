const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../lib/invoicing-presentation.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const context = { exports: {}, Error, Set, Object };
vm.runInNewContext(compiled, context);
const {
  invoicingRefs,
  invoicingCreatePath,
  invoicingCoverage,
  invoicingEditPayload,
  invoicingHistoryValue,
  reminderInvoiceLinks,
} = context.exports;

test('reminder requests preserve reviewed versions and ignore selection ordering without mutating history', () => {
  const records = Object.freeze([Object.freeze({ id: 'b', version: 8 }), Object.freeze({ id: 'a', version: 2 })]);
  assert.equal(JSON.stringify(invoicingRefs(records)), '[{"id":"a","version":2},{"id":"b","version":8}]');
  assert.equal(records[0].id, 'b');
  assert.throws(
    () =>
      invoicingRefs([
        { id: 'same', version: 1 },
        { id: 'same', version: 2 },
      ]),
    /only be selected once/,
  );
});

test('server-directed draft creation stays on the reviewed job and permitted invoice endpoints', () => {
  assert.equal(invoicingCreatePath('/jobs/job-1/invoice', 'job-1'), 'jobs/job-1/invoice');
  assert.equal(invoicingCreatePath('/api/v1/jobs/job-1/billing-invoices', 'job-1'), 'jobs/job-1/billing-invoices');
  for (const bad of [
    '/jobs/another/invoice',
    '/jobs/job-1/complete',
    'https://example.com/jobs/job-1/invoice',
    '//example.com/invoice',
    '/jobs/job-1/invoice?override=1',
  ])
    assert.throws(() => invoicingCreatePath(bad, 'job-1'), /unexpected creation path/);
});

test('rescheduling a reminder never changes its displayed financial coverage dates', () => {
  const reminder = {
    dueDate: '2026-10-31',
    coverage: 'PERIOD',
    coverageStartDate: '2026-10-01',
    coverageEndDate: '2026-11-01',
  };
  assert.equal(invoicingCoverage(reminder), '2026-10-01 to 2026-11-01 (end excluded)');
  assert.equal(invoicingCoverage({ ...reminder, dueDate: '2026-12-15' }), invoicingCoverage(reminder));
});

test('notes-only corrections retain a historical inactive assignee without trying to reassign them', () => {
  const reminder = {
    version: 5,
    dueDate: '2026-10-31',
    note: null,
    assignee: { id: 'historical-office', active: false },
  };
  const noteEdit = invoicingEditPayload(reminder, {
    dueDate: reminder.dueDate,
    assigneeId: reminder.assignee.id,
    note: ' Add context ',
  });
  assert.equal(JSON.stringify(noteEdit), '{"version":5,"note":"Add context"}');
  assert.equal(
    JSON.stringify(invoicingEditPayload(reminder, { dueDate: '2026-11-01', assigneeId: null, note: null })),
    '{"version":5,"dueDate":"2026-11-01","assigneeId":null}',
  );
  assert.throws(
    () => invoicingEditPayload(reminder, { dueDate: reminder.dueDate, assigneeId: reminder.assignee.id, note: '' }),
    /Change the date/,
  );
});

test('history presents identity links and known names without exposing raw database IDs', () => {
  const invoice = invoicingHistoryValue('invoiceId', 'invoice-private-id', 'INVOICED');
  assert.equal(invoice.text, 'View invoice');
  assert.equal(invoice.href, '/invoices/invoice-private-id');
  assert.equal(invoicingHistoryValue('assigneeId', 'former-user', 'OPEN').text, 'Assigned staff member');
  assert.equal(
    invoicingHistoryValue('assigneeId', 'known-user', 'OPEN', [{ id: 'known-user', name: 'Mira' }]).text,
    'Mira',
  );
  assert.equal(invoicingHistoryValue('assigneeId', null, 'OPEN').text, 'Unassigned');
});

test('history labels system outcomes while preserving dismissal reasons exactly, including code-like text', () => {
  assert.equal(invoicingHistoryValue('state', 'INVOICED').text, 'Invoice created');
  assert.equal(invoicingHistoryValue('resolutionReason', 'DRAFT_CREATED', 'INVOICED').text, 'Draft invoice created');
  assert.equal(
    invoicingHistoryValue('resolutionReason', 'PLAN_REPLACED', 'CANCELED').text,
    'Replaced by an updated invoicing plan',
  );
  for (const reason of ['DRAFT_CREATED', 'PLAN_REPLACED', 'CLIENT_REQUEST\nKeep this exact wording.'])
    assert.equal(invoicingHistoryValue('resolutionReason', reason, 'DISMISSED').text, reason);
});

test('reminder coverage shows every authoritative invoice and never substitutes its compatibility lead', () => {
  const invoices = Object.freeze([
    Object.freeze({ id: 'earlier-partial', number: 8 }),
    Object.freeze({ id: 'new-tax-group', number: 11 }),
  ]);
  const links = reminderInvoiceLinks({ invoiceId: 'arbitrary-lead', invoices });
  assert.equal(JSON.stringify(links), JSON.stringify(invoices));
  assert.equal(reminderInvoiceLinks({ invoiceId: 'old', invoices: [] }).length, 0);
  assert.equal(reminderInvoiceLinks({ invoiceId: 'legacy' })[0].id, 'legacy');
});

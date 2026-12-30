const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
function load(name, dependencies = {}) {
  const source = fs.readFileSync(path.join(__dirname, `../lib/${name}.ts`), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = {
    exports: {},
    Error,
    Set,
    Object,
    require: (id) => {
      if (!dependencies[id]) throw new Error(`Unexpected dependency ${id}`);
      return dependencies[id];
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const {
  dueBatchSelections,
  resetBatchAcknowledgments,
  invoiceAmountsEditable,
  clientInvoiceSelections,
  clientInvoiceLabels,
  clientInvoiceWork,
} = load('batch-invoicing-presentation', { './invoicing-presentation': load('invoicing-presentation') });
const reminder = (extra = {}) => ({
  id: 'reminder',
  version: 7,
  jobId: 'job',
  state: 'OPEN',
  dueClass: 'DUE',
  coverage: 'JOB',
  ...extra,
});
const job = (extra = {}) => ({ id: 'job', number: 12, recurring: false, billingBasis: null, ...extra });

test('due batch mapping preserves reviewed versions and never enrolls future or resolved reminders', () => {
  assert.equal(
    JSON.stringify(dueBatchSelections([reminder()], [job()])),
    '[{"jobId":"job","kind":"ONE_OFF","reminders":[{"id":"reminder","version":7}]}]',
  );
  for (const extra of [{ dueClass: 'FUTURE' }, { state: 'INVOICED', dueClass: null }])
    assert.throws(() => dueBatchSelections([reminder(extra)], [job()]), /due today or earlier/);
});

test('fixed-period selections retain exact stored instants and distinct charge periods', () => {
  const first = reminder({
    coverage: 'PERIOD',
    periodStart: '2026-10-01T04:00:00.000Z',
    periodEnd: '2026-11-01T04:00:00.000Z',
  });
  const second = reminder({
    id: 'second',
    version: 4,
    coverage: 'PERIOD',
    periodStart: first.periodEnd,
    periodEnd: '2026-12-01T05:00:00.000Z',
  });
  const selected = dueBatchSelections([second, first], [job({ recurring: true, billingBasis: 'FIXED_PERIOD' })]);
  assert.equal(selected[0].periods.length, 2);
  assert.equal(selected[0].periods[0].periodStart, first.periodStart);
  assert.equal(selected[0].periods[1].periodEnd, second.periodEnd);
  assert.equal(selected[0].periods[1].reminders[0].version, 4);
  assert.throws(
    () => dueBatchSelections([reminder()], [job({ recurring: true, billingBasis: 'FIXED_PERIOD' })]),
    /explicit fixed-period coverage/,
  );
});

test('scope changes clear omission acknowledgments without losing selected completion actions or mutating prior review', () => {
  const input = [
    { jobId: 'job', kind: 'PER_VISIT', visitIds: ['visit'], completeVisits: [{ id: 'visit', completeAnyway: true }] },
  ];
  const next = resetBatchAcknowledgments(input);
  assert.equal(next[0].completeVisits[0].completeAnyway, false);
  assert.equal(next[0].completeVisits[0].id, 'visit');
  assert.equal(next[0].visitIds[0], 'visit');
  assert.equal(input[0].completeVisits[0].completeAnyway, true);
});

test('source-sum and server-locked drafts cannot enter the generic document amount editor', () => {
  assert.equal(
    invoiceAmountsEditable({ status: 'DRAFT', pricingMode: 'SOURCE_SUM', capabilities: { canEditAmounts: true } }),
    false,
  );
  assert.equal(invoiceAmountsEditable({ status: 'DRAFT', capabilities: { canEditAmounts: false } }), false);
  assert.equal(invoiceAmountsEditable({ status: 'DRAFT', billingBasis: 'PER_VISIT' }), false);
  assert.equal(
    invoiceAmountsEditable({ status: 'DRAFT', pricingMode: 'DOCUMENT', capabilities: { canEditAmounts: true } }),
    true,
  );
  assert.equal(invoiceAmountsEditable({ status: 'ISSUED', capabilities: { canEditAmounts: true } }), false);
});

test('batch counts use singular wording for exactly one item', () => {
  const { countLabel } = load('batch-invoicing-presentation', {
    './invoicing-presentation': { invoicingRefs: () => [] },
  });
  assert.equal(countLabel(1, 'visit'), '1 visit');
  assert.equal(countLabel(0, 'visit'), '0 visits');
  assert.equal(countLabel(2, 'draft invoice'), '2 draft invoices');
  assert.equal(countLabel(1, 'reminder remains', 'reminders remain'), '1 reminder remains');
});

const clientJob = (extra = {}) => ({
  id: 'job',
  number: 41,
  recurring: false,
  billingBasis: 'MANUAL',
  completedUnbilledVisitCount: 0,
  lateVisitCount: 0,
  category: 'ACTION_REQUIRED',
  selection: { jobId: 'job', kind: 'ONE_OFF' },
  unavailableReason: null,
  ...extra,
});

test('client-profile selections submit only server-built selections within the review limit', () => {
  assert.equal(JSON.stringify(clientInvoiceSelections([clientJob()], ['job'])), '[{"jobId":"job","kind":"ONE_OFF"}]');
  assert.throws(() => clientInvoiceSelections([clientJob()], []), /at least one job/);
  assert.throws(
    () => clientInvoiceSelections([clientJob({ selection: null, unavailableReason: 'Choose periods first' })], ['job']),
    /#41 cannot be invoiced here: Choose periods first/,
  );
  assert.throws(() => clientInvoiceSelections([clientJob()], ['gone']), /no longer listed/);
  const many = Array.from({ length: 26 }, (_, index) =>
    clientJob({ id: `job-${index}`, selection: { jobId: `job-${index}`, kind: 'ONE_OFF' } }),
  );
  assert.throws(
    () =>
      clientInvoiceSelections(
        many,
        many.map((job) => job.id),
      ),
    /up to 25 jobs/,
  );
  assert.equal(
    clientInvoiceSelections(
      many,
      many.slice(0, 25).map((job) => job.id),
    ).length,
    25,
  );
});

test('client-profile labels and work descriptions state facts without estimating money', () => {
  assert.deepEqual(
    [...clientInvoiceLabels({ category: 'REQUIRES_INVOICING', lateVisitCount: 0 })],
    ['Requires invoicing'],
  );
  assert.deepEqual(
    [...clientInvoiceLabels({ category: 'ACTION_REQUIRED', lateVisitCount: 2 })],
    ['Action required', 'Late'],
  );
  // A job whose installment invoice is past due (display only).
  assert.deepEqual(
    [...clientInvoiceLabels({ category: 'LATE_PAYMENT', lateVisitCount: 0, latePaymentInvoices: [12] })],
    ['Late payment'],
  );
  assert.deepEqual(
    [...clientInvoiceLabels({ category: 'ACTION_REQUIRED', lateVisitCount: 0, latePaymentInvoices: [12] })],
    ['Action required', 'Late payment'],
  );
  assert.equal(clientInvoiceWork(clientJob()), 'Whole job');
  assert.equal(
    clientInvoiceWork(
      clientJob({ recurring: true, billingBasis: 'PER_VISIT', completedUnbilledVisitCount: 1, lateVisitCount: 2 }),
    ),
    '1 completed visit · 2 late visits not completed',
  );
  assert.equal(
    clientInvoiceWork(
      clientJob({
        recurring: true,
        billingBasis: 'FIXED_PERIOD',
        selection: { jobId: 'job', kind: 'FIXED_PERIOD', periods: [{}, {}] },
      }),
    ),
    '2 due billing periods',
  );
  assert.equal(
    clientInvoiceWork(clientJob({ recurring: true, billingBasis: 'FIXED_PERIOD', selection: null })),
    'Fixed-price billing',
  );
});

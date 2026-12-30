const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
function load(name) {
  const source = fs.readFileSync(path.join(__dirname, `../lib/${name}.ts`), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = {
    exports: {},
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const { allocationPlan, initialSelection, selectAll, toCents } = load('client-payments');
const invoices = [
  { id: 'a', number: 1, balanceCents: 10000 },
  { id: 'b', number: 2, balanceCents: 5000 },
];

test('amounts default to each balance and the total follows the selection', () => {
  const selection = initialSelection(invoices);
  assert.deepEqual({ ...selection.a }, { selected: false, amount: '100.00' });
  assert.equal(allocationPlan(invoices, selection).problem, 'Select at least one invoice.');
  const all = selectAll(selection, true);
  const plan = allocationPlan(invoices, all);
  assert.equal(plan.totalCents, 15000);
  assert.equal(plan.problem, null);
  assert.deepEqual(
    plan.allocations.map((row) => [row.invoiceId, row.amountCents]),
    [
      ['a', 10000],
      ['b', 5000],
    ],
  );
  const partial = allocationPlan(invoices, { ...all, b: { selected: true, amount: '20.5' } });
  assert.equal(partial.totalCents, 12050);
});

test('amounts must be positive, two decimals at most, and within the balance', () => {
  assert.equal(toCents('12.34'), 1234);
  assert.equal(toCents(' 7 '), 700);
  for (const bad of ['0', '0.00', '-1', '1.234', 'abc', '']) assert.equal(toCents(bad), null, bad);
  const all = selectAll(initialSelection(invoices), true);
  assert.equal(
    allocationPlan(invoices, { ...all, a: { selected: true, amount: '0' } }).problem,
    'Enter a positive amount for invoice #1.',
  );
  assert.equal(
    allocationPlan(invoices, { ...all, b: { selected: true, amount: '50.01' } }).problem,
    'Invoice #2 has a smaller balance.',
  );
});

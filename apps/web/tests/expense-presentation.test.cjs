const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../lib/expense-presentation.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const context = { exports: {}, Math, String, Number, BigInt, Error };
vm.runInNewContext(compiled, context);
const { expenseAmountCents, expenseAmountInput, payrollSelection } = context.exports;

test('expense entry preserves positive costs and negative credits without floating-point rounding', () => {
  assert.equal(expenseAmountCents('1.01'), 101);
  assert.equal(expenseAmountCents('-10.05'), -1005);
  assert.equal(expenseAmountCents(' +0003.5 '), 350);
  assert.equal(expenseAmountCents('-0.01'), -1);
  for (const value of [101, -1005, 1, -1, 100000000001])
    assert.equal(expenseAmountCents(expenseAmountInput(value)), value);
});

test('expense entry rejects ambiguous precision, zero and unsafe numeric values', () => {
  for (const value of [
    '0',
    '-0.00',
    '1.005',
    '1e3',
    '1,000.00',
    'NaN',
    'Infinity',
    '90071992547409.92',
    '-90071992547409.92',
  ])
    assert.throws(() => expenseAmountCents(value), Error, value);
  assert.equal(expenseAmountCents('90071992547409.91'), Number.MAX_SAFE_INTEGER);
});

test('expense-only payroll explicitly excludes time and retains reviewed versions', () => {
  const selected = [
    { id: 'second', version: 4, userId: 'b' },
    { id: 'first', version: 2, userId: 'a' },
  ];
  const result = payrollSelection(['b', 'a', 'a'], selected, false, '2026-10-15');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    userIds: ['a', 'b'],
    throughDate: '2026-10-15',
    includeTime: false,
    expenses: [
      { id: 'first', version: 2 },
      { id: 'second', version: 4 },
    ],
  });
  assert.equal(selected[0].version, 4);
  assert.equal(selected[0].id, 'second');
});

test('payroll rejects hidden recipients, duplicate claims and an empty expense-only confirmation', () => {
  const claim = { id: 'claim', version: 7, userId: 'employee' };
  assert.throws(() => payrollSelection([], [], true, '2026-10-15'), /Select at least one/);
  assert.throws(() => payrollSelection(['other'], [claim], false, '2026-10-15'), /selected reimbursement recipient/);
  assert.throws(() => payrollSelection(['employee'], [claim, claim], true, '2026-10-15'), /selected once/);
  assert.throws(() => payrollSelection(['employee'], [], false, '2026-10-15'), /Select an expense/);
  assert.equal(payrollSelection(['employee'], [], true, '2026-10-15').includeTime, true);
});

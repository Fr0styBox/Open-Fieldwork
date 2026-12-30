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
const requests = load('request-status');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('An open assessment without a date reads as Unscheduled', () => {
  assert.equal(requests.assessmentBadge({ status: 'SCHEDULED', startAt: null }), 'UNSCHEDULED');
  assert.equal(requests.assessmentBadge({ status: 'SCHEDULED', startAt: '2026-10-20T04:30:00Z' }), 'SCHEDULED');
  assert.equal(requests.assessmentBadge({ status: 'CANCELLED', startAt: null }), 'CANCELLED');
});

test('requests show the derived status when the API sends one', () => {
  assert.equal(requests.requestBadge({ status: 'ASSESSMENT', displayStatus: 'OVERDUE' }), 'OVERDUE');
  assert.equal(requests.requestBadge({ status: 'NEW' }), 'NEW');
});

test('the requests summary counts what needs attention', () => {
  const list = [
    { status: 'ASSESSMENT', displayStatus: 'NEEDS_APPROVAL' },
    { status: 'ASSESSMENT', displayStatus: 'OVERDUE' },
    { status: 'ASSESSMENT', displayStatus: 'OVERDUE' },
    { status: 'ASSESSMENT', displayStatus: 'UNSCHEDULED' },
    { status: 'ASSESSMENT_COMPLETED', displayStatus: 'ASSESSMENT_COMPLETED' },
    { status: 'ASSESSMENT', displayStatus: 'TODAY' },
    { status: 'NEW', displayStatus: 'NEW' },
    { status: 'CONVERTED', displayStatus: 'CONVERTED' },
  ];
  // Bookings awaiting approval are counted first.
  assert.deepEqual(plain(requests.requestAttention(list)), {
    approval: 1,
    overdue: 2,
    unscheduled: 1,
    assessed: 1,
    today: 1,
  });
});

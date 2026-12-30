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
    Date,
    Set,
    require: (id) => {
      throw new Error(`Unexpected dependency ${id}`);
    },
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const { visitChange, canNotifyReschedule, rescheduleNotice } = load('visit-edit');
const visit = {
  startAt: '2026-10-20T04:30:00.000Z',
  endAt: '2026-10-20T05:30:00.000Z',
  assignments: [{ userId: 'b' }, { userId: 'a' }],
};

test('an edit is compared by instant and by the set of assignees', () => {
  assert.deepEqual(
    { ...visitChange(visit, '2026-10-20T04:30:00Z', '2026-10-20T05:30:00Z', ['a', 'b']) },
    { rescheduled: false, reassigned: false, changed: false },
  );
  assert.deepEqual(
    { ...visitChange(visit, '2026-10-21T04:30:00.000Z', '2026-10-21T05:30:00.000Z', ['a', 'b', 'a']) },
    { rescheduled: true, reassigned: false, changed: true },
  );
  assert.deepEqual(
    { ...visitChange(visit, visit.startAt, visit.endAt, ['a']) },
    { rescheduled: false, reassigned: true, changed: true },
  );
  assert.equal(
    visitChange({ startAt: visit.startAt, endAt: visit.endAt }, visit.startAt, visit.endAt, []).changed,
    false,
    'an unassigned visit stays unassigned',
  );
});

test('a reschedule notice is offered only for a new time that is still ahead', () => {
  const now = Date.parse('2026-10-16T00:00:00.000Z');
  assert.equal(canNotifyReschedule({ rescheduled: true }, '2026-10-21T04:30:00.000Z', now), true);
  assert.equal(canNotifyReschedule({ rescheduled: false }, '2026-10-21T04:30:00.000Z', now), false);
  assert.equal(canNotifyReschedule({ rescheduled: true }, '2026-10-15T04:30:00.000Z', now), false);
});

test('the notice uses documented reminder variables only', () => {
  const allowed = [
    'company_name',
    'client_name',
    'appointment_type',
    'appointment_date',
    'appointment_time',
    'end_time',
    'property_address',
    'job_title',
  ];
  const used = [...`${rescheduleNotice.subject} ${rescheduleNotice.body}`.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map(
    (match) => match[1],
  );
  assert.ok(used.length > 0);
  assert.deepEqual(
    used.filter((token) => !allowed.includes(token)),
    [],
  );
  assert.doesNotMatch(rescheduleNotice.subject, /[\r\n]/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoicingReminder } from '@prisma/client';
import { reminderResolutions } from './invoicing-billing';
const row = (coverage: string, extra: Partial<InvoicingReminder> = {}) =>
  ({
    id: 'reminder',
    coverage,
    visitId: null,
    periodStart: new Date('2026-10-01T00:00Z'),
    periodEnd: new Date('2026-11-01T00:00Z'),
    ...extra,
  }) as InvoicingReminder;
const visit = (id: string, status = 'COMPLETED', reserved = false) => ({
  id,
  status,
  startAt: new Date('2026-10-15T10:00Z'),
  invoiceVisit: reserved ? { invoiceId: 'prior' } : null,
});
test('per-visit period remains open until every noncancelled covered visit is completed and claimed', () => {
  const reminder = row('PERIOD');
  assert.deepEqual(
    reminderResolutions([reminder], 'PER_VISIT', true, [visit('a'), visit('b', 'SCHEDULED')], ['a'], null, null),
    [{ id: 'reminder', willResolve: false, reason: 'INCOMPLETE_COVERED_VISITS' }],
  );
  assert.equal(
    reminderResolutions([reminder], 'PER_VISIT', true, [visit('a'), visit('b')], ['a'], null, null)[0].reason,
    'PARTIAL_COVERAGE',
  );
  assert.equal(
    reminderResolutions(
      [reminder],
      'PER_VISIT',
      true,
      [visit('a', 'COMPLETED', true), visit('b')],
      ['b'],
      null,
      null,
    )[0].willResolve,
    true,
  );
  assert.equal(
    reminderResolutions([reminder], 'PER_VISIT', true, [visit('a'), visit('b', 'CANCELLED')], ['a'], null, null)[0]
      .willResolve,
    true,
  );
});
test('unrelated visit invoices and empty periods cannot silently clear internal work', () => {
  assert.equal(
    reminderResolutions(
      [row('VISIT', { visitId: 'b' })],
      'PER_VISIT',
      true,
      [visit('a'), visit('b')],
      ['a'],
      null,
      null,
    )[0].willResolve,
    false,
  );
  assert.equal(
    reminderResolutions([row('PERIOD')], 'PER_VISIT', true, [], [], null, null)[0].reason,
    'NO_COVERED_WORK',
  );
  assert.equal(
    reminderResolutions([row('PERIOD')], 'PER_VISIT', true, [visit('a', 'COMPLETED', true)], [], null, null)[0].reason,
    'NO_NEW_COVERED_WORK',
  );
});
test('fixed-period resolution depends on full service coverage rather than attendance', () => {
  const reminder = row('PERIOD');
  assert.equal(
    reminderResolutions([reminder], 'FIXED_PERIOD', true, [], [], reminder.periodStart, reminder.periodEnd)[0]
      .willResolve,
    true,
  );
  assert.equal(
    reminderResolutions(
      [reminder],
      'FIXED_PERIOD',
      true,
      [visit('incomplete', 'SCHEDULED')],
      [],
      reminder.periodStart,
      new Date('2026-10-20T00:00Z'),
    )[0].reason,
    'PERIOD_NOT_FULLY_COVERED',
  );
});

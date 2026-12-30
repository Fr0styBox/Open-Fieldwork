import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  averageDays,
  dateRange,
  monthFrom,
  paymentDays,
  periodRange,
  revenueBuckets,
  trendBps,
  yearEarlier,
} from './insights';

test('Periods are company-local and include today; custom dates are both or neither', () => {
  assert.deepEqual(periodRange('MONTH_TO_DATE', '2026-10-18'), { from: '2026-10-01', to: '2026-10-18' });
  assert.deepEqual(periodRange('LAST_MONTH', '2026-03-31'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(periodRange('LAST_MONTH', '2026-01-15'), { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(periodRange('YEAR_TO_DATE', '2026-10-18'), { from: '2026-01-01', to: '2026-10-18' });
  assert.deepEqual(periodRange('LAST_30_DAYS', '2026-10-18'), { from: '2026-09-19', to: '2026-10-18' });
  assert.deepEqual(dateRange({}, '2026-10-18', 'LAST_30_DAYS'), {
    period: 'LAST_30_DAYS',
    from: '2026-09-19',
    to: '2026-10-18',
  });
  assert.deepEqual(dateRange({ from: '2026-01-01', to: '2026-01-31' }, '2026-10-18', 'MONTH_TO_DATE'), {
    period: 'CUSTOM',
    from: '2026-01-01',
    to: '2026-01-31',
  });
  for (const input of [
    { from: '2026-01-01' },
    { period: 'LAST_MONTH' as const, from: '2026-01-01', to: '2026-01-02' },
    { from: '2026-02-01', to: '2026-01-01' },
    { from: '2010-01-01', to: '2026-01-01' },
  ])
    assert.throws(() => dateRange(input, '2026-10-18', 'MONTH_TO_DATE'), BadRequestException);
});

test('Trends compare with the same dates a year earlier', () => {
  assert.equal(yearEarlier('2026-10-18'), '2025-10-18');
  assert.equal(yearEarlier('2028-02-29'), '2027-02-28');
  assert.equal(trendBps(15, 10), 5000);
  assert.equal(trendBps(5, 10), -5000);
  assert.equal(trendBps(3, 0), null);
  assert.equal(trendBps(0, 0), null);
});

test('Revenue ranges are weeks from the first weekday or calendar months ending with this one', () => {
  // 2026-10-18 is a Sunday: a Monday week starts on the 12th, a Sunday week on the 18th.
  const mondays = revenueBuckets('LAST_12_WEEKS', '2026-10-18', 1);
  assert.equal(mondays.length, 12);
  assert.deepEqual(mondays[11], { start: '2026-10-12', end: '2026-10-19', label: '2026-10-12' });
  assert.equal(mondays[0].start, '2026-07-27');
  assert.equal(revenueBuckets('LAST_12_WEEKS', '2026-10-18', 0)[11].start, '2026-10-18');
  const year = revenueBuckets('THIS_YEAR', '2026-10-18', 1);
  assert.deepEqual(
    [year.length, year[0].start, year[11].start, year[11].end, year[0].label],
    [12, '2026-01-01', '2026-12-01', '2027-01-01', 'Jan 2026'],
  );
  const twelve = revenueBuckets('LAST_12_MONTHS', '2026-10-18', 1);
  assert.deepEqual([twelve[0].start, twelve[11].start], ['2025-11-01', '2026-10-01']);
  const lastYear = revenueBuckets('LAST_YEAR_TO_DATE', '2026-10-18', 1);
  assert.deepEqual([lastYear.length, lastYear[0].start, lastYear.at(-1)!.start], [22, '2025-01-01', '2026-10-01']);
  assert.deepEqual(
    [
      revenueBuckets('LAST_3_YEARS_TO_DATE', '2026-01-05', 1).length,
      revenueBuckets('LAST_3_YEARS_TO_DATE', '2026-01-05', 1)[0].start,
    ],
    [37, '2023-01-01'],
  );
  assert.equal(monthFrom('2026-01-31', -1), '2025-12-01');
});

test('Conversion and approval times average to whole days; payment time counts paid-in-full days', () => {
  const day = 86_400_000;
  assert.equal(averageDays([]), null);
  assert.equal(averageDays([day, 2 * day]), 2); // 1.5 rounds up
  assert.equal(averageDays([day * 0.4]), 0);
  const issuedAt = new Date('2026-10-01T23:30:00Z'); // 2 October in Kolkata
  const paid = {
    status: 'PAID',
    issuedAt,
    payments: [{ createdAt: new Date('2026-10-05T10:00:00Z') }],
    depositApplications: [{ appliedAt: new Date('2026-10-03T10:00:00Z') }],
  };
  const window = [Date.parse('2026-10-01T00:00:00Z'), Date.parse('2026-10-10T00:00:00Z')] as const;
  assert.deepEqual(paymentDays([paid], ...window, 'Asia/Kolkata'), [3]);
  assert.deepEqual(paymentDays([paid], ...window, 'UTC'), [4]);
  // Not paid in full, or paid outside the window, does not count.
  assert.deepEqual(paymentDays([{ ...paid, status: 'PARTIALLY_PAID' }], ...window, 'UTC'), []);
  assert.deepEqual(
    paymentDays([paid], Date.parse('2026-10-06T00:00:00Z'), Date.parse('2026-10-10T00:00:00Z'), 'UTC'),
    [],
  );
});

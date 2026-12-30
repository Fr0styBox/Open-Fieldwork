import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agedBucket,
  agedQuery,
  bucketLabels,
  projectedBucket,
  projectedQuery,
  receivablesCsvQuery,
  receivableColumns,
} from './receivables-report';

test('Projected Income Report: categories by days until due, late first', () => {
  assert.deepEqual([null, -1, -400, 0, 6, 7, 30, 31, 60, 61, 365].map(projectedBucket), [
    'NO_DUE_DATE',
    'LATE',
    'LATE',
    'WITHIN_7_DAYS',
    'WITHIN_7_DAYS',
    'IN_7_TO_30_DAYS',
    'IN_7_TO_30_DAYS',
    'IN_31_TO_60_DAYS',
    'IN_31_TO_60_DAYS',
    'LATER',
    'LATER',
  ]);
  assert.equal(bucketLabels.IN_7_TO_30_DAYS, 'Due in 7 to 30 days');
});

test('Aged Receivables: late invoices by how late they are', () => {
  assert.deepEqual([1, 30, 31, 60, 61, 90, 91, 500].map(agedBucket), [
    'OVERDUE_1_TO_30',
    'OVERDUE_1_TO_30',
    'OVERDUE_31_TO_60',
    'OVERDUE_31_TO_60',
    'OVERDUE_61_TO_90',
    'OVERDUE_61_TO_90',
    'OVERDUE_OVER_90',
    'OVERDUE_OVER_90',
  ]);
  assert.equal(
    projectedQuery.safeParse({ bucket: 'OVERDUE_1_TO_30' }).success,
    false,
    'each view has its own categories',
  );
  assert.equal(agedQuery.safeParse({ bucket: 'LATE' }).success, false);
  assert.equal(receivablesCsvQuery.parse({}).view, 'PROJECTED');
});

test("The columns after Invoice #, and the CSV's column choice", () => {
  assert.deepEqual(
    receivableColumns('PROJECTED').map((column) => column.key),
    [
      'client',
      'clientEmail',
      'clientPhone',
      'subject',
      'issuedDate',
      'dueDate',
      'days',
      'category',
      'total',
      'balance',
    ],
  );
  assert.deepEqual(
    [
      receivableColumns('PROJECTED').find((column) => column.key === 'days')!.label,
      receivableColumns('AGED').find((column) => column.key === 'days')!.label,
    ],
    ['Days until due', 'Days late'],
  );
  assert.equal(receivablesCsvQuery.parse({ view: 'AGED', columns: 'client,balance' }).columns, 'client,balance');
});

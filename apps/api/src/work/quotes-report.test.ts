import assert from 'node:assert/strict';
import test from 'node:test';
import {
  conversionRate,
  earliest,
  MAX_CHART_MONTHS,
  monthlyConversion,
  quoteCell,
  quotesCsvQuery,
  quotesReportQuery,
  quoteStatusLabels,
} from './quotes-report';

test('Quotes Report: statuses, first moments and the conversion rate', () => {
  assert.deepEqual(Object.values(quoteStatusLabels), [
    'Draft',
    'Awaiting response',
    'Changes requested',
    'Approved',
    'Converted',
    'Archived',
  ]);
  const day = (n: number) => new Date(Date.UTC(2026, 9, n));
  assert.equal(earliest([null, day(9), undefined, day(3), day(12)])?.toISOString(), day(3).toISOString());
  assert.equal(earliest([null, undefined]), null);
  assert.deepEqual(
    [conversionRate(4, 1), conversionRate(3, 2), conversionRate(2, 3), conversionRate(0, 2)],
    [25, 66.7, 150, null],
    'over 100% when quotes converted without being sent',
  );
});

test('Cells and filters', () => {
  const row = {
    statusLabel: 'Approved',
    subtotalCents: 24500,
    totalCents: 28910,
    discountCents: 1000,
    requiredDepositCents: 5000,
    collectedDepositCents: 2500,
    jobNumbers: [31],
    sentTo: ['a@example.invalid', 'b@example.invalid'],
    salesperson: 'Ana',
    custom: { f1: 'PO-9' },
  };
  const cell = (key: string) => quoteCell(row as never, key);
  assert.deepEqual(
    [
      'status',
      'subtotal',
      'total',
      'discount',
      'requiredDeposit',
      'collectedDeposit',
      'jobNumbers',
      'sentTo',
      'salesperson',
      'custom:f1',
      'custom:none',
    ].map(cell),
    [
      'Approved',
      '245.00',
      '289.10',
      '10.00',
      '50.00',
      '25.00',
      '#31',
      'a@example.invalid; b@example.invalid',
      'Ana',
      'PO-9',
      null,
    ],
  );
  assert.equal(quotesReportQuery.parse({}).dateField, 'DRAFTED');
  for (const query of [{ dateField: 'SENT' }, { status: 'LOST' }, { extra: 1 }])
    assert.equal(quotesReportQuery.safeParse(query).success, false, JSON.stringify(query));
  assert.equal(quotesCsvQuery.safeParse({ status: 'CONVERTED', columns: 'clientName,total' }).success, true);
});

// A monthly conversion rate and the monthly sent and converted values.
test('Monthly sent and converted quotes, with empty months filled and a rate per month', () => {
  const sent = [
    { day: '2026-08-03', cents: 10000 },
    { day: '2026-08-20', cents: 5000 },
    { day: '2026-10-01', cents: 2000 },
  ];
  const converted = [
    { day: '2026-08-25', cents: 10000 },
    { day: '2026-09-02', cents: 4000 },
  ];
  assert.deepEqual(monthlyConversion(sent, converted), {
    omittedMonths: 0,
    months: [
      { month: '2026-08', sentCount: 2, sentCents: 15000, convertedCount: 1, convertedCents: 10000, ratePercent: 50 },
      { month: '2026-09', sentCount: 0, sentCents: 0, convertedCount: 1, convertedCents: 4000, ratePercent: null },
      { month: '2026-10', sentCount: 1, sentCents: 2000, convertedCount: 0, convertedCents: 0, ratePercent: 0 },
    ],
  });
  // A date range sets the months, across a year end.
  assert.deepEqual(
    monthlyConversion([], [], { from: '2026-11-15', to: '2027-02-01' }).months.map((row) => row.month),
    ['2026-11', '2026-12', '2027-01', '2027-02'],
  );
  assert.deepEqual(monthlyConversion([], []), { months: [], omittedMonths: 0 });
});

test('A long range charts only the latest months', () => {
  const chart = monthlyConversion([{ day: '2026-10-05', cents: 100 }], [], { from: '2023-01-01', to: '2026-10-31' });
  assert.equal(chart.months.length, MAX_CHART_MONTHS);
  assert.equal(chart.omittedMonths, 46 - MAX_CHART_MONTHS);
  assert.equal(chart.months.at(-1)?.month, '2026-10');
});

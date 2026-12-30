import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_DAY_POINTS } from '../time/timesheet-chart';
import { transactionChart } from './transaction-chart';

test('Paid or deposited, refunded and invoiced by day, with running totals over every day of the range', () => {
  const rows = [
    { date: '2026-10-02', kind: 'PAYMENT', cents: 5000 },
    { date: '2026-10-02', kind: 'DEPOSIT', cents: 1500 },
    { date: '2026-10-03', kind: 'REFUND', cents: 700 },
    { date: '2026-10-01', kind: 'INVOICE', cents: 12000 },
    { date: '2026-09-30', kind: 'PAYMENT', cents: 999 },
  ];
  const chart = transactionChart(rows, { from: '2026-10-01', to: '2026-10-04' }, 'day', 1);
  assert.deepEqual([chart.groupBy, chart.regrouped, chart.omitted], ['day', false, 0]);
  assert.deepEqual(
    chart.points.map((point) => [point.start, point.paidCents, point.refundedCents, point.invoicedCents]),
    [
      ['2026-10-01', 0, 0, 12000],
      ['2026-10-02', 6500, 0, 0],
      ['2026-10-03', 0, 700, 0],
      ['2026-10-04', 0, 0, 0],
    ],
    'a row outside the range is not counted; empty days stay as zero points',
  );
  assert.deepEqual(chart.points.at(-1), {
    start: '2026-10-04',
    paidCents: 0,
    refundedCents: 0,
    invoicedCents: 0,
    cumulativePaidCents: 6500,
    cumulativeRefundedCents: 700,
    cumulativeInvoicedCents: 12000,
  });
});

test("Weeks start on the company's week start and are labelled by their first day", () => {
  const rows = [
    { date: '2026-10-04', kind: 'PAYMENT', cents: 100 },
    { date: '2026-10-05', kind: 'PAYMENT', cents: 200 },
    { date: '2026-10-11', kind: 'INVOICE', cents: 300 },
  ];
  const monday = transactionChart(rows, { from: '2026-10-01', to: '2026-10-12' }, 'week', 1);
  assert.deepEqual(
    monday.points.map((point) => [point.start, point.paidCents, point.invoicedCents]),
    [
      ['2026-09-28', 100, 0],
      ['2026-10-05', 200, 300],
      ['2026-10-12', 0, 0],
    ],
  );
  const sunday = transactionChart(rows, { from: '2026-10-01', to: '2026-10-12' }, 'week', 0);
  assert.deepEqual(
    sunday.points.map((point) => [point.start, point.paidCents, point.invoicedCents]),
    [
      ['2026-09-27', 0, 0],
      ['2026-10-04', 300, 0],
      ['2026-10-11', 0, 300],
    ],
  );
});

test('All time spans the first to the last entry; nothing gives no points; a long range by day becomes weeks', () => {
  assert.deepEqual(transactionChart([], { from: null, to: null }, 'day', 1), {
    groupBy: 'day',
    regrouped: false,
    omitted: 0,
    points: [],
  });
  const allTime = transactionChart(
    [
      { date: '2026-10-03', kind: 'PAYMENT', cents: 1 },
      { date: '2026-10-01', kind: 'REFUND', cents: 2 },
    ],
    { from: null, to: null },
    'day',
    1,
  );
  assert.deepEqual(
    allTime.points.map((point) => point.start),
    ['2026-10-01', '2026-10-02', '2026-10-03'],
  );
  const long = transactionChart(
    [{ date: '2025-01-01', kind: 'PAYMENT', cents: 10 }],
    { from: '2025-01-01', to: '2026-12-31' },
    'day',
    1,
  );
  assert.equal(long.groupBy, 'week');
  assert.equal(long.regrouped, true);
  assert.ok(long.points.length < MAX_DAY_POINTS);
  assert.equal(long.points.at(-1)!.cumulativePaidCents, 10);
});

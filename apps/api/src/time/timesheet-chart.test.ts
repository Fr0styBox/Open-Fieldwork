import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_DAY_POINTS, timesheetChart, weekStart } from './timesheet-chart';

// Created and Approved hours by day or week, and running totals.
const rows = [
  { date: '2026-10-05', seconds: 3600, approved: true },
  { date: '2026-10-05', seconds: 1800, approved: false },
  { date: '2026-10-07', seconds: 7200, approved: false },
  { date: '2026-10-12', seconds: 5400, approved: true },
];

test("by day: every day of the range, with the day's hours and the running totals", () => {
  const chart = timesheetChart(rows, { from: '2026-10-05', to: '2026-10-08' }, 'day', 1);
  assert.deepEqual([chart.groupBy, chart.regrouped, chart.omitted], ['day', false, 0]);
  assert.deepEqual(
    chart.points.map((point) => [
      point.start,
      point.createdHours,
      point.approvedHours,
      point.cumulativeCreatedHours,
      point.cumulativeApprovedHours,
    ]),
    [
      ['2026-10-05', 1.5, 1, 1.5, 1],
      ['2026-10-06', 0, 0, 1.5, 1],
      ['2026-10-07', 2, 0, 3.5, 1],
      ['2026-10-08', 0, 0, 3.5, 1],
    ],
    'days without time are zero; the 12th is outside the range',
  );
});

test("by week: weeks start on the company's week start and are labelled by their first day", () => {
  assert.equal(weekStart('2026-10-07', 1), '2026-10-05', 'Monday start');
  assert.equal(weekStart('2026-10-07', 0), '2026-10-04', 'Sunday start');
  assert.equal(weekStart('2026-10-04', 0), '2026-10-04');
  const monday = timesheetChart(rows, { from: '2026-10-01', to: '2026-10-14' }, 'week', 1);
  assert.deepEqual(
    monday.points.map((point) => [point.start, point.createdHours, point.approvedHours, point.cumulativeCreatedHours]),
    [
      ['2026-09-28', 0, 0, 0],
      ['2026-10-05', 3.5, 1, 3.5],
      ['2026-10-12', 1.5, 1.5, 5],
    ],
  );
  const sunday = timesheetChart(rows, { from: '2026-10-01', to: '2026-10-14' }, 'week', 0);
  assert.deepEqual(
    sunday.points.map((point) => point.start),
    ['2026-09-27', '2026-10-04', '2026-10-11'],
  );
});

test('all time follows the entries; nothing gives no points; a long range by day becomes weeks', () => {
  const all = timesheetChart(rows, { from: null, to: null }, 'day', 1);
  assert.deepEqual([all.points[0].start, all.points.at(-1)!.start, all.points.length], ['2026-10-05', '2026-10-12', 8]);
  assert.deepEqual(timesheetChart([], { from: null, to: null }, 'day', 1).points, []);
  assert.equal(
    timesheetChart([], { from: '2026-10-01', to: '2026-10-03' }, 'day', 1).points.length,
    3,
    'an empty range still has its days',
  );
  const long = timesheetChart(rows, { from: '2025-01-01', to: '2026-10-20' }, 'day', 1);
  assert.deepEqual([long.groupBy, long.regrouped], ['week', true]);
  assert.ok(long.points.length < MAX_DAY_POINTS);
  assert.equal(long.points.at(-1)!.cumulativeCreatedHours, 5);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { durationHours, hoursMinutes, oneOffShare, visitCell, visitsReportQuery } from './visits-report';

test("Visits Report: durations, tracked time and a one-off job's share per visit", () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 2, h, m));
  assert.deepEqual(
    [
      durationHours({ startAt: at(4, 30), endAt: at(5), anytime: false }),
      durationHours({ startAt: at(4), endAt: at(6, 20), anytime: false }),
      durationHours({ startAt: at(0), endAt: at(23), anytime: true }),
      durationHours({ startAt: null, endAt: null, anytime: false }),
    ],
    [0.5, 2.33, null, null],
  );
  assert.deepEqual(
    [hoursMinutes(0), hoursMinutes(1800), hoursMinutes(3900), hoursMinutes(36000 + 59)],
    ['0:00', '0:30', '1:05', '10:01'],
  );
  assert.deepEqual(
    [0, 1, 2].map((position) => oneOffShare(10000, 3, position)),
    [3334, 3333, 3333],
    "shares add up to the job's value",
  );
  assert.equal(
    [0, 1, 2].reduce((sum, position) => sum + oneOffShare(-1000, 3, position), 0),
    -1000,
  );
  assert.equal(oneOffShare(5000, 0, 0), 5000);
});

test('Visit cells and filters', () => {
  const row = {
    date: '2026-11-02',
    anytime: false,
    completed: true,
    assignedTo: ['Ana', 'Ben'],
    oneOffCents: 3334,
    visitBasedCents: null,
    scheduledHours: 1.5,
    trackedSeconds: 3900,
    jobType: 'One-off',
    custom: { f1: 'Gate 4' },
    title: 'Hedges',
  };
  const cell = (key: string, extra = {}) => visitCell({ ...row, ...extra } as never, key);
  assert.deepEqual(
    [
      'date',
      'completed',
      'assignedTo',
      'oneOffValue',
      'visitBasedValue',
      'scheduledDuration',
      'timeTracked',
      'jobType',
      'custom:f1',
      'title',
    ].map((key) => cell(key)),
    ['2026-11-02', 'Yes', 'Ana, Ben', '33.34', null, 1.5, '1:05', 'One-off', 'Gate 4', 'Hedges'],
  );
  assert.deepEqual(
    [cell('date', { date: null }), cell('date', { anytime: true })],
    ['Unscheduled', '2026-11-02 (anytime)'],
  );
  assert.deepEqual(visitsReportQuery.parse({}), { dateMode: 'START', completed: 'ALL' });
  for (const query of [{ dateMode: 'LATER' }, { completed: 'MAYBE' }, { status: 'x' }])
    assert.equal(visitsReportQuery.safeParse(query).success, false, JSON.stringify(query));
});

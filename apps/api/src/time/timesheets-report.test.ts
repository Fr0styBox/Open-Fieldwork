import assert from 'node:assert/strict';
import test from 'node:test';
import { hoursOf, localClock, timesheetsQuery, workingOn } from './timesheets-report';

test('Timesheets Report: local clock times, hours, what the time was for, filters', () => {
  assert.deepEqual(
    [
      localClock(new Date('2026-10-17T01:35:00.000Z'), 'Asia/Kolkata'),
      localClock(new Date('2026-10-17T18:30:00.000Z'), 'Asia/Kolkata'),
      localClock(new Date('2026-10-17T12:00:00.000Z'), 'UTC'),
    ],
    ['07:05', '00:00', '12:00'],
  );
  assert.deepEqual([hoursOf(5400), hoursOf(3900), hoursOf(0), hoursOf(59)], [1.5, 1.08, 0, 0.02]);
  assert.deepEqual(
    [
      workingOn({ categoryName: 'Visit', job: { number: 12, title: 'Hedges' }, requestTitle: null }),
      workingOn({ categoryName: 'Assessment', job: null, requestTitle: 'Roof check' }),
      workingOn({ categoryName: 'Driving', job: null, requestTitle: null }),
    ],
    ['Visit: Job #12 — Hedges', 'Assessment: Roof check', 'Driving'],
  );
  assert.deepEqual(timesheetsQuery.parse({}), {});
  for (const query of [{ userId: 'x' }, { from: '2026-02-30' }])
    assert.equal(timesheetsQuery.safeParse(query).success, false, JSON.stringify(query));
});

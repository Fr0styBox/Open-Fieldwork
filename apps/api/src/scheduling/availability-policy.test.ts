import assert from 'node:assert/strict';
import test from 'node:test';
import { driveTotal, findSlots, fitFor, startTimes, workingHours, type MemberDay } from './availability-policy';

const tz = 'Asia/Dubai';
const at = (clock: string, date = '2046-03-05') => Date.parse(`${date}T${clock}:00+04:00`);
const hours = {
  mon: { open: '08:00', close: '17:00' },
  tue: { open: '08:00', close: '17:00' },
  wed: null,
  thu: { open: '08:00', close: '17:00' },
  fri: null,
  sat: null,
  sun: null,
};

test("Working hours are the member's own, or the business hours", () => {
  // 5 March 2046 is a Monday.
  assert.deepEqual(workingHours('2046-03-05', tz, null, hours), { start: at('08:00'), end: at('17:00') });
  assert.deepEqual(workingHours('2046-03-05', tz, { ...hours, mon: { open: '10:00', close: '14:00' } }, hours), {
    start: at('10:00'),
    end: at('14:00'),
  });
  assert.equal(workingHours('2046-03-07', tz, null, hours), null, 'closed on Wednesday');
  assert.equal(workingHours('2046-03-05', tz, null, null), null, 'no hours at all');
  assert.equal(workingHours('2046-03-05', tz, { ...hours, mon: null }, hours), null, 'their own day off wins');
});

const asha: MemberDay = {
  id: 'u1',
  name: 'Asha',
  hours: { start: at('08:00'), end: at('17:00') },
  booked: [
    { id: 'v1', kind: 'VISIT', title: 'Hedges', start: at('09:00'), end: at('10:00'), place: 'p1' },
    { id: 't1', kind: 'TASK', title: 'Pick up stock', start: at('12:00'), end: at('12:30'), place: null },
    { id: 'v2', kind: 'VISIT', title: 'Lawn', start: at('14:00'), end: at('15:00'), place: 'p2' },
  ],
};
const drives = {
  from: (place: string) => (({ p1: 1200, p2: 600 }) as Record<string, number>)[place] ?? null,
  to: (place: string) => (({ p1: 1300, p2: 2400 }) as Record<string, number>)[place] ?? null,
};

test('Unavailable outside hours or over other work; unfeasible when the drive does not fit', () => {
  assert.deepEqual(fitFor(asha, at('07:00'), at('08:00')), { status: 'UNAVAILABLE', reason: 'OUTSIDE_HOURS' });
  assert.deepEqual(fitFor({ ...asha, hours: null }, at('10:00'), at('11:00')), {
    status: 'UNAVAILABLE',
    reason: 'NO_HOURS',
  });
  assert.deepEqual(fitFor(asha, at('09:30'), at('10:30')), {
    status: 'UNAVAILABLE',
    reason: 'CONFLICT',
    conflict: { id: 'v1', title: 'Hedges' },
  });
  // 10:30-11:30: 30 minutes after Hedges, a 20-minute drive from it; then Pick up stock (no pin), so the next leg is unknown.
  assert.deepEqual(fitFor(asha, at('10:30'), at('11:30'), drives), {
    status: 'AVAILABLE',
    previous: { id: 'v1', title: 'Hedges', seconds: 1200, gapSeconds: 1800 },
    next: { id: 't1', title: 'Pick up stock', seconds: null, gapSeconds: 1800 },
  });
  // 10:10: only 10 minutes after Hedges.
  const tight = fitFor(asha, at('10:10'), at('11:10'), drives);
  assert.deepEqual([tight.status, tight.status === 'UNFEASIBLE' && tight.reason], ['UNFEASIBLE', 'DRIVE_FROM']);
  // 13:00-13:30: the drive to Lawn takes 40 minutes and there are 30.
  const late = fitFor(asha, at('13:00'), at('13:30'), drives);
  assert.deepEqual([late.status, late.status === 'UNFEASIBLE' && late.reason], ['UNFEASIBLE', 'DRIVE_TO']);
  // The task before has no pin, so its leg is unknown and does not refuse the time; the hour to Lawn fits its 40 minutes.
  assert.deepEqual(fitFor(asha, at('12:30'), at('13:00'), drives), {
    status: 'AVAILABLE',
    previous: { id: 't1', title: 'Pick up stock', seconds: null, gapSeconds: 0 },
    next: { id: 'v2', title: 'Lawn', seconds: 2400, gapSeconds: 3600 },
  });
  assert.equal(
    fitFor(asha, at('12:30'), at('13:30'), drives).status,
    'UNFEASIBLE',
    '30 minutes is too short for the 40-minute drive',
  );
  assert.equal(
    fitFor(asha, at('12:30'), at('13:30'), null).status,
    'AVAILABLE',
    'without drive times only the clock counts',
  );
  // Back to back is allowed when the drive is unknown or zero.
  assert.equal(fitFor(asha, at('10:00'), at('11:00'), { from: () => 0, to: () => null }).status, 'AVAILABLE');
  assert.equal(driveTotal(fitFor(asha, at('10:30'), at('11:30'), drives)), 1200);
  assert.equal(driveTotal(fitFor(asha, at('16:00'), at('17:00'), drives)), 600, 'only the leg from Lawn');
  assert.equal(driveTotal({ status: 'UNAVAILABLE', reason: 'CONFLICT' }), null);
});

test('Start times follow the step from the earliest working hour, and slots need the chosen people', () => {
  const omar: MemberDay = { id: 'u2', name: 'Omar', hours: { start: at('10:00'), end: at('18:00') }, booked: [] };
  const times = startTimes('2046-03-05', tz, [asha, omar], 60, 30, at('00:00'));
  assert.equal(times[0], at('08:00'));
  assert.equal(times[times.length - 1], at('17:00'));
  assert.equal(times.length, 19);
  assert.deepEqual(
    startTimes('2046-03-05', tz, [asha, omar], 60, 30, at('16:10')),
    [at('16:30'), at('17:00')],
    'not in the past',
  );
  assert.deepEqual(startTimes('2046-03-05', tz, [{ ...asha, hours: null }], 60, 30, 0), []);
  const any = findSlots([asha, omar], times, 60, drives, []);
  // 08:00 is free on the clock for Asha, but the drive to Hedges at nine does not fit; Omar starts at ten.
  assert.ok(!any.some((slot) => slot.start === at('08:00')));
  assert.equal(any.length, 15, "Omar's times from ten to five");
  assert.deepEqual(
    any.filter((slot) => slot.members.some((row) => row.id === 'u1')).map((slot) => slot.start),
    [at('10:30'), at('11:00'), at('15:30'), at('16:00')],
    'Asha: after the drive from Hedges, before the stock pick-up, and after the drive from Lawn',
  );
  const both = findSlots([asha, omar], times, 60, drives, ['u1', 'u2']);
  assert.ok(both.every((slot) => slot.members.length === 2));
  assert.deepEqual(
    both.map((slot) => slot.start),
    [at('10:30'), at('11:00'), at('15:30'), at('16:00')],
    'times both are free',
  );
  assert.deepEqual(
    findSlots([asha, omar], times, 60, null, ['u1']).map((slot) => slot.start),
    [
      at('08:00'),
      at('10:00'),
      at('10:30'),
      at('11:00'),
      at('12:30'),
      at('13:00'),
      at('15:00'),
      at('15:30'),
      at('16:00'),
    ],
    'without drive times only the clock counts',
  );
  const ten30 = both.find((slot) => slot.start === at('10:30'))!;
  assert.deepEqual(
    ten30.members.map((row) => [row.id, row.driveSeconds]),
    [
      ['u1', 1200],
      ['u2', null],
    ],
  );
});

test('Daylight saving leaves out the skipped hour', () => {
  // New York springs forward at 02:00 on 11 March 2046.
  const ny = 'America/New_York',
    date = '2046-03-11';
  const day: MemberDay = {
    id: 'u',
    name: 'Night',
    hours: { start: Date.parse('2046-03-11T05:00:00Z'), end: Date.parse('2046-03-11T12:00:00Z') },
    booked: [],
  };
  const times = startTimes(date, ny, [day], 30, 30, 0).map((value) =>
    new Date(value).toLocaleTimeString('en-GB', { timeZone: ny, hour: '2-digit', minute: '2-digit' }),
  );
  assert.ok(!times.includes('02:00') && !times.includes('02:30'));
  assert.ok(times.includes('01:30') && times.includes('03:00'));
});

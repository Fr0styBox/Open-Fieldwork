import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException } from '@nestjs/common';
import {
  dated,
  editedVisitTimes,
  hasDate,
  localInstant,
  movedTimes,
  resolveVisitTimes,
  sameTimes,
  scheduleSnapshot,
  touchesSchedule,
  upcoming,
  visitSchedule,
} from './visit-schedule';
import { localDate } from '../time/time-policy';
import { appointmentValues, reminderDueAt } from '../reminders/appointment-policy';

const kolkata = 'Asia/Kolkata',
  newYork = 'America/New_York';

test('timed, anytime and unscheduled visits resolve to stored times', () => {
  assert.deepEqual(resolveVisitTimes({ startAt: '2026-10-20T04:30:00Z', endAt: '2026-10-20T05:30:00Z' }, kolkata), {
    startAt: new Date('2026-10-20T04:30:00Z'),
    endAt: new Date('2026-10-20T05:30:00Z'),
    anytime: false,
  });
  // An anytime visit is its local day: Kolkata midnight is 18:30 UTC the evening before.
  assert.deepEqual(resolveVisitTimes({ schedule: 'ANYTIME', date: '2026-10-20' }, kolkata), {
    startAt: new Date('2026-10-19T18:30:00Z'),
    endAt: new Date('2026-10-20T18:30:00Z'),
    anytime: true,
  });
  assert.deepEqual(resolveVisitTimes({ date: '2026-10-20' }, kolkata).anytime, true, 'a date alone means anytime');
  // Across the New York daylight-saving change the local day lasts 25 hours.
  const fallBack = resolveVisitTimes({ date: '2026-11-01' }, newYork);
  assert.equal(fallBack.endAt!.getTime() - fallBack.startAt!.getTime(), 25 * 3600000);
  assert.deepEqual(resolveVisitTimes({ schedule: 'UNSCHEDULED' }, kolkata), {
    startAt: null,
    endAt: null,
    anytime: false,
  });
});

test('mixed or missing schedule fields are refused', () => {
  for (const input of [
    { startAt: '2026-10-20T04:30:00Z' },
    { schedule: 'TIMED' as const, date: '2026-10-20', startAt: '2026-10-20T04:30:00Z', endAt: '2026-10-20T05:30:00Z' },
    { schedule: 'ANYTIME' as const },
    { schedule: 'ANYTIME' as const, date: '2026-10-20', startAt: '2026-10-20T04:30:00Z' },
    { schedule: 'UNSCHEDULED' as const, date: '2026-10-20' },
    { schedule: 'UNSCHEDULED' as const, endAt: '2026-10-20T05:30:00Z' },
  ])
    assert.throws(() => resolveVisitTimes(input, kolkata), BadRequestException, JSON.stringify(input));
});

test('edits keep the current schedule unless they name a new one; a timed visit can move only its start', () => {
  const timed = { startAt: new Date('2026-10-20T04:30:00Z'), endAt: new Date('2026-10-20T05:30:00Z'), anytime: false };
  assert.equal(editedVisitTimes(timed, {}, kolkata), timed);
  assert.equal(touchesSchedule({}), false);
  assert.deepEqual(editedVisitTimes(timed, { endAt: '2026-10-20T06:00:00Z' }, kolkata), {
    ...timed,
    endAt: new Date('2026-10-20T06:00:00Z'),
  });
  const anytime = editedVisitTimes(timed, { date: '2026-10-22' }, kolkata);
  assert.deepEqual([anytime.anytime, anytime.startAt!.toISOString()], [true, '2026-10-21T18:30:00.000Z']);
  assert.throws(
    () => editedVisitTimes(anytime, { startAt: '2026-10-22T04:30:00Z' }, kolkata),
    BadRequestException,
    'an anytime visit needs both times to become timed',
  );
  assert.deepEqual(
    editedVisitTimes(anytime, { startAt: '2026-10-22T04:30:00Z', endAt: '2026-10-22T05:00:00Z' }, kolkata).anytime,
    false,
  );
  assert.deepEqual(editedVisitTimes(timed, { schedule: 'UNSCHEDULED' }, kolkata), {
    startAt: null,
    endAt: null,
    anytime: false,
  });
  assert.equal(sameTimes(timed, { ...timed }), true);
  assert.equal(sameTimes(timed, anytime), false);
});

test('kinds, upcoming checks and audit snapshots', () => {
  const now = new Date('2026-10-20T10:00:00Z');
  const anytimeToday = resolveVisitTimes({ date: '2026-10-20' }, kolkata);
  const unscheduled = { startAt: null, endAt: null, anytime: false };
  assert.deepEqual(
    [visitSchedule(anytimeToday), visitSchedule(unscheduled), visitSchedule({ startAt: now, anytime: false })],
    ['ANYTIME', 'UNSCHEDULED', 'TIMED'],
  );
  assert.equal(upcoming(anytimeToday, now), true, 'an anytime visit stays upcoming until its day ends');
  assert.equal(
    upcoming(
      { startAt: new Date('2026-10-20T09:00:00Z'), endAt: new Date('2026-10-20T11:00:00Z'), anytime: false },
      now,
    ),
    false,
  );
  assert.equal(upcoming(unscheduled, now), false);
  assert.equal(dated(unscheduled), false);
  assert.equal(hasDate({ startAt: now }), true);
  assert.deepEqual(scheduleSnapshot(anytimeToday, kolkata), { anytime: '2026-10-20' });
  assert.equal(scheduleSnapshot(unscheduled, kolkata), null);
});

test('anytime reminders use 08:00 for the appointment time and may send until the day ends', () => {
  const day = resolveVisitTimes({ date: '2026-10-20' }, kolkata);
  const before = reminderDueAt(day.startAt!, { daysBefore: 1, at: 'APPOINTMENT_TIME' }, kolkata, day.endAt!);
  assert.equal(before!.toISOString(), '2026-10-19T02:30:00.000Z', '08:00 IST the day before');
  const sameDay = reminderDueAt(day.startAt!, { daysBefore: 0, at: '08:00' }, kolkata, day.endAt!);
  assert.equal(sameDay!.toISOString(), '2026-10-20T02:30:00.000Z');
  assert.equal(
    reminderDueAt(day.startAt!, { daysBefore: 0, at: '08:00' }, kolkata),
    null,
    'without the day end a same-day reminder would be after the start',
  );
  const values = appointmentValues({
    companyName: 'Greenway',
    clientName: 'Rowan',
    kind: 'VISIT',
    startAt: day.startAt!,
    endAt: day.endAt!,
    anytime: true,
    timeZone: kolkata,
    address: null,
    jobTitle: null,
  });
  assert.deepEqual(
    [values.appointment_date, values.appointment_time, values.end_time],
    ['Tuesday, October 20, 2026', 'any time', 'the end of the day'],
  );
});

test('A moved visit keeps its local start time and length; an anytime visit stays the whole day', () => {
  const visit = { startAt: new Date('2026-10-20T04:30:00Z'), endAt: new Date('2026-10-20T06:00:00Z'), anytime: false };
  // 10:00–11:30 in Kolkata, three days later.
  assert.deepEqual(movedTimes(visit, '2026-10-23', kolkata), {
    startAt: new Date('2026-10-23T04:30:00Z'),
    endAt: new Date('2026-10-23T06:00:00Z'),
    anytime: false,
  });
  assert.deepEqual(
    movedTimes(visit, '2026-10-12', kolkata).startAt,
    new Date('2026-10-12T04:30:00Z'),
    'earlier dates work the same way',
  );
  const anytime = resolveVisitTimes({ date: '2026-10-20' }, kolkata);
  assert.deepEqual(movedTimes(anytime, '2026-10-22', kolkata), resolveVisitTimes({ date: '2026-10-22' }, kolkata));
  assert.throws(
    () => movedTimes({ startAt: null, endAt: null, anytime: false }, '2026-10-22', kolkata),
    BadRequestException,
  );
});

test('Across a daylight-saving change the local time is kept, not the UTC time', () => {
  // 09:00–10:00 New York on Saturday 7 March 2026 (EST, UTC−5); clocks go forward on Sunday 8 March.
  const before = { startAt: new Date('2026-03-07T14:00:00Z'), endAt: new Date('2026-03-07T15:00:00Z'), anytime: false };
  assert.deepEqual(movedTimes(before, '2026-03-09', newYork), {
    startAt: new Date('2026-03-09T13:00:00Z'),
    endAt: new Date('2026-03-09T14:00:00Z'),
    anytime: false,
  });
  // 02:30 does not exist on 8 March; the visit lands just after the change, at 03:30 EDT.
  const early = { startAt: new Date('2026-03-07T07:30:00Z'), endAt: new Date('2026-03-07T08:30:00Z'), anytime: false };
  assert.equal(movedTimes(early, '2026-03-08', newYork).startAt.toISOString(), '2026-03-08T07:30:00.000Z');
  // A late-evening visit stays on its new local date.
  const late = { startAt: new Date('2026-03-08T03:30:00Z'), endAt: new Date('2026-03-08T04:30:00Z'), anytime: false };
  assert.equal(localDate(movedTimes(late, '2026-03-10', newYork).startAt!, newYork), '2026-03-10');
  assert.equal(
    localInstant('2026-11-01', 90 * 60000, newYork).toISOString(),
    '2026-11-01T05:30:00.000Z',
    '01:30 on the fall-back day is its first occurrence',
  );
});

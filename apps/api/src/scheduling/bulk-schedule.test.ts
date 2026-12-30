import assert from 'node:assert/strict';
import test from 'node:test';
import { bulkScheduleInput, bulkTimes } from './bulk-schedule';

const zone = 'Asia/Kolkata';
const at = (value: string) => new Date(value);

test("Reschedule & reassign: a new day keeps each appointment's local time and length", () => {
  // 10:00–11:30 IST on 20 Oct to 2 Nov: same clock time, same 90 minutes.
  assert.deepEqual(
    bulkTimes(
      { startAt: at('2026-10-20T04:30:00Z'), endAt: at('2026-10-20T06:00:00Z'), anytime: false },
      { date: '2026-11-02' },
      zone,
    ),
    { startAt: at('2026-11-02T04:30:00Z'), endAt: at('2026-11-02T06:00:00Z'), anytime: false },
  );
  // An anytime appointment stays the whole of its new day; an unscheduled one becomes anytime that day.
  const day = { startAt: at('2026-11-01T18:30:00Z'), endAt: at('2026-11-02T18:30:00Z'), anytime: true };
  assert.deepEqual(
    bulkTimes(
      { startAt: at('2026-10-19T18:30:00Z'), endAt: at('2026-10-20T18:30:00Z'), anytime: true },
      { date: '2026-11-02' },
      zone,
    ),
    day,
  );
  assert.deepEqual(bulkTimes({ startAt: null, endAt: null, anytime: false }, { date: '2026-11-02' }, zone), day);
  // To the unscheduled list, or nowhere (a team change alone).
  const current = { startAt: at('2026-10-20T04:30:00Z'), endAt: at('2026-10-20T06:00:00Z'), anytime: false };
  assert.deepEqual(bulkTimes(current, { unschedule: true }, zone), { startAt: null, endAt: null, anytime: false });
  assert.equal(bulkTimes(current, {}, zone), current);
  // Across a daylight-saving change the clock time is kept (New York, 31 Oct → 2 Nov 2026).
  assert.deepEqual(
    bulkTimes(
      { startAt: at('2026-10-30T13:00:00Z'), endAt: at('2026-10-30T14:00:00Z'), anytime: false },
      { date: '2026-11-02' },
      'America/New_York',
    ),
    { startAt: at('2026-11-02T14:00:00Z'), endAt: at('2026-11-02T15:00:00Z'), anytime: false },
  );
});

test('A request names some appointments and a new day, the unscheduled list or a team', () => {
  const ok = (body: unknown) => bulkScheduleInput.safeParse(body).success;
  assert.deepEqual(
    [
      ok({ visitIds: ['v1'], date: '2026-11-02' }),
      ok({ assessmentIds: ['a1'], unschedule: true }),
      ok({ visitIds: ['v1'], assignedUserIds: ['u1'] }),
      ok({ visitIds: ['v1'], crewIds: ['c1'], date: '2026-11-02' }),
    ],
    [true, true, true, true],
  );
  assert.deepEqual(
    [
      ok({ date: '2026-11-02' }),
      ok({ visitIds: ['v1'] }),
      ok({ visitIds: ['v1'], date: '2026-11-02', unschedule: true }),
      ok({ visitIds: ['v1'], date: '2026-02-30' }),
      ok({
        visitIds: Array.from({ length: 60 }, (_, index) => `v${index}`),
        assessmentIds: Array.from({ length: 41 }, (_, index) => `a${index}`),
        date: '2026-11-02',
      }),
      ok({ visitIds: ['v1'], unschedule: false }),
      ok({ visitIds: ['v1'], date: '2026-11-02', notify: true }),
    ],
    [false, false, false, false, false, false, false],
  );
});

import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { requestDisplayStatus, requestDisplayStatuses, requestDisplayWhere } from './request-status';
import { resolveVisitTimes } from '../scheduling/visit-schedule';

const kolkata = 'Asia/Kolkata',
  newYork = 'America/New_York';
// 2026-10-20 10:00 in Kolkata (04:30 UTC).
const now = new Date('2026-10-20T04:30:00Z');
const assessment = (input: Parameters<typeof resolveVisitTimes>[0], status = 'SCHEDULED', timeZone = kolkata) => ({
  status,
  ...resolveVisitTimes(input, timeZone),
});
const shown = (status: string, value: ReturnType<typeof assessment> | null = null, timeZone = kolkata) =>
  requestDisplayStatus({ status, assessment: value }, now, timeZone);

test('Stored and final statuses show as they are', () => {
  assert.equal(shown('NEW'), 'NEW');
  assert.equal(shown('ASSESSMENT_COMPLETED', assessment({ date: '2026-10-01' }, 'COMPLETED')), 'ASSESSMENT_COMPLETED');
  // Converted and archived are final even with an open assessment left on the schedule.
  assert.equal(shown('CONVERTED', assessment({ date: '2026-10-01' })), 'CONVERTED');
  assert.equal(shown('ARCHIVED', assessment({ schedule: 'UNSCHEDULED' }, 'CANCELLED')), 'ARCHIVED');
  assert.equal(
    shown('NEW', assessment({ date: '2026-10-25' }, 'CANCELLED')),
    'NEW',
    'a cancelled assessment leaves the request new',
  );
});

test('an assessment without a date is unscheduled; dated ones are today, upcoming or overdue', () => {
  assert.equal(shown('ASSESSMENT', assessment({ schedule: 'UNSCHEDULED' })), 'UNSCHEDULED');
  assert.equal(
    shown('ASSESSMENT', assessment({ startAt: '2026-10-21T04:30:00Z', endAt: '2026-10-21T05:30:00Z' })),
    'UPCOMING',
  );
  assert.equal(shown('ASSESSMENT', assessment({ date: '2026-10-21' })), 'UPCOMING');
  assert.equal(shown('ASSESSMENT', assessment({ date: '2026-10-20' })), 'TODAY');
  // A timed assessment that ended earlier today is still today: Overdue starts once its date has passed.
  assert.equal(
    shown('ASSESSMENT', assessment({ startAt: '2026-10-20T02:30:00Z', endAt: '2026-10-20T03:30:00Z' })),
    'TODAY',
  );
  assert.equal(
    shown('ASSESSMENT', assessment({ startAt: '2026-10-20T02:30:00Z', endAt: '2026-10-20T03:30:00Z' }, 'IN_PROGRESS')),
    'TODAY',
  );
  assert.equal(shown('ASSESSMENT', assessment({ date: '2026-10-19' })), 'OVERDUE');
  assert.equal(
    shown('ASSESSMENT', assessment({ startAt: '2026-10-19T04:30:00Z', endAt: '2026-10-19T05:30:00Z' }, 'IN_PROGRESS')),
    'OVERDUE',
  );
  // Ending exactly at local midnight belongs to the day before.
  assert.equal(
    shown('ASSESSMENT', assessment({ startAt: '2026-10-19T16:30:00Z', endAt: '2026-10-19T18:30:00Z' })),
    'OVERDUE',
  );
  // A multi-day assessment is today until its last day has passed.
  assert.equal(
    shown('ASSESSMENT', assessment({ startAt: '2026-10-19T04:30:00Z', endAt: '2026-10-21T05:30:00Z' })),
    'TODAY',
  );
});

test('the day boundary follows the company time zone', () => {
  // 02:00 UTC on 20 October is 22:00 on 19 October in New York and 07:30 on 20 October in Kolkata.
  const late = new Date('2026-10-20T02:00:00Z');
  const on19 = (timeZone: string) =>
    requestDisplayStatus(
      { status: 'ASSESSMENT', assessment: assessment({ date: '2026-10-19' }, 'SCHEDULED', timeZone) },
      late,
      timeZone,
    );
  assert.equal(on19(newYork), 'TODAY');
  assert.equal(on19(kolkata), 'OVERDUE');
});

test('database filters use the same boundaries as the displayed status', () => {
  assert.deepEqual(requestDisplayWhere('NEW', now, kolkata), { status: 'NEW' });
  assert.deepEqual(requestDisplayWhere('ARCHIVED', now, kolkata), { status: 'ARCHIVED' });
  // A booking awaiting approval shows Needs approval whatever its date, and only that filter finds it.
  assert.deepEqual(requestDisplayWhere('NEEDS_APPROVAL', now, kolkata), {
    status: 'ASSESSMENT',
    approvalPending: true,
  });
  assert.equal(
    requestDisplayStatus(
      {
        status: 'ASSESSMENT',
        approvalPending: true,
        assessment: {
          status: 'SCHEDULED',
          startAt: new Date('2026-10-01T04:30:00Z'),
          endAt: new Date('2026-10-01T05:30:00Z'),
          anytime: false,
        },
      },
      now,
      kolkata,
    ),
    'NEEDS_APPROVAL',
  );
  assert.equal(
    requestDisplayStatus({ status: 'ARCHIVED', approvalPending: false, assessment: null }, now, kolkata),
    'ARCHIVED',
    'a declined booking is archived',
  );
  const todayStart = new Date('2026-10-19T18:30:00Z'),
    tomorrowStart = new Date('2026-10-20T18:30:00Z');
  const open = { status: { in: ['SCHEDULED', 'IN_PROGRESS'] } };
  assert.deepEqual(requestDisplayWhere('UNSCHEDULED', now, kolkata), {
    status: 'ASSESSMENT',
    approvalPending: false,
    assessment: { ...open, startAt: null },
  });
  assert.deepEqual(requestDisplayWhere('UPCOMING', now, kolkata), {
    status: 'ASSESSMENT',
    approvalPending: false,
    assessment: { ...open, startAt: { gte: tomorrowStart } },
  });
  assert.deepEqual(requestDisplayWhere('TODAY', now, kolkata), {
    status: 'ASSESSMENT',
    approvalPending: false,
    assessment: { ...open, startAt: { lt: tomorrowStart }, endAt: { gt: todayStart } },
  });
  assert.deepEqual(requestDisplayWhere('OVERDUE', now, kolkata), {
    status: 'ASSESSMENT',
    approvalPending: false,
    assessment: { ...open, endAt: { lte: todayStart } },
  });
  // Every displayed status has a filter, and dated samples match exactly one dated filter.
  for (const status of requestDisplayStatuses) assert.ok(requestDisplayWhere(status, now, kolkata));
  const matches = (when: { startAt: Date; endAt: Date }) =>
    (['TODAY', 'UPCOMING', 'OVERDUE'] as const).filter((status) => {
      const filter = requestDisplayWhere(status, now, kolkata).assessment as {
        startAt?: { lt?: Date; gte?: Date };
        endAt?: { gt?: Date; lte?: Date };
      };
      return (
        (!filter.startAt?.lt || when.startAt < filter.startAt.lt) &&
        (!filter.startAt?.gte || when.startAt >= filter.startAt.gte) &&
        (!filter.endAt?.gt || when.endAt > filter.endAt.gt) &&
        (!filter.endAt?.lte || when.endAt <= filter.endAt.lte)
      );
    });
  for (const input of [
    { date: '2026-10-19' },
    { date: '2026-10-20' },
    { date: '2026-10-21' },
    { startAt: '2026-10-19T16:30:00Z', endAt: '2026-10-19T18:30:00Z' },
    { startAt: '2026-10-19T04:30:00Z', endAt: '2026-10-21T05:30:00Z' },
  ]) {
    const value = assessment(input);
    assert.deepEqual(
      matches(value as { startAt: Date; endAt: Date }),
      [shown('ASSESSMENT', value)],
      JSON.stringify(input),
    );
  }
});

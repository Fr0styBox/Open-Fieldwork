import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { jobAverages, scheduledBuckets, visitValue, type Work } from './insights-jobs';

const lines = (...cents: number[]) => cents.map((totalCents) => ({ totalCents }));

test('A visit is worth its one-off share, its own price on a per-visit job, else nothing', () => {
  const oneOff = {
    id: 'v2',
    lineItems: lines(999),
    job: {
      id: 'j1',
      recurringRule: null,
      billingBasis: 'MANUAL' as const,
      lineItems: lines(6000, 1001),
      visits: [{ id: 'v1' }, { id: 'v2' }, { id: 'v3' }],
    },
  };
  // 7001 over three visits: 2334 for the first, 2334 and 2333 (the remainder goes to the first visits).
  assert.deepEqual(
    ['v1', 'v2', 'v3'].map((id) => visitValue({ ...oneOff, id })),
    [2334, 2334, 2333],
  );
  assert.equal(visitValue({ ...oneOff, id: 'unscheduled' }), 0);
  const recurring = (billingBasis: 'PER_VISIT' | 'FIXED_PERIOD' | 'MANUAL') => ({
    id: 'v1',
    lineItems: lines(4500, 500),
    job: { id: 'j2', recurringRule: 'FREQ=WEEKLY', billingBasis, lineItems: lines(20000), visits: [{ id: 'v1' }] },
  });
  assert.deepEqual(
    [visitValue(recurring('PER_VISIT')), visitValue(recurring('FIXED_PERIOD')), visitValue(recurring('MANUAL'))],
    [5000, 0, 0],
    'fixed-price work is valued on reminder dates instead',
  );
});

test('Scheduled job value runs daily or weekly from this week, or monthly from this month', () => {
  // 2026-10-18 is a Sunday; with Monday weeks this week began on the 12th.
  const days = scheduledBuckets('NEXT_14_DAYS', '2026-10-18', 1);
  assert.deepEqual(
    [days.length, days[0], days[13].start],
    [14, { start: '2026-10-12', end: '2026-10-13' }, '2026-10-25'],
  );
  const weeks = scheduledBuckets('NEXT_4_WEEKS', '2026-10-18', 0);
  assert.deepEqual([weeks[0], weeks[3].start], [{ start: '2026-10-18', end: '2026-10-25' }, '2026-11-08']);
  assert.deepEqual(
    scheduledBuckets('NEXT_4_MONTHS', '2026-11-30', 1).map((bucket) => bucket.start),
    ['2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01'],
  );
});

test('Average job value counts single-visit one-off jobs and recurring jobs once each', () => {
  const work = (values: Partial<Work>): Work => ({
    day: '2026-10-10',
    cents: 0,
    recurring: false,
    jobId: 'j',
    visit: true,
    completed: false,
    singleVisit: true,
    jobCents: 0,
    ...values,
  });
  const averages = jobAverages([
    work({ jobId: 'a', jobCents: 10000 }),
    work({ jobId: 'b', jobCents: 5001 }),
    work({ jobId: 'c', jobCents: 90000, singleVisit: false }),
    work({ jobId: 'r', recurring: true, jobCents: 3000 }),
    work({ jobId: 'r', recurring: true, jobCents: 3000 }),
    work({ jobId: 'f', recurring: true, visit: false, jobCents: 9000 }),
  ]);
  assert.deepEqual(averages, { oneOff: { averageCents: 7501, jobs: 2 }, recurring: { averageCents: 6000, jobs: 2 } });
  assert.deepEqual(jobAverages([]), {
    oneOff: { averageCents: null, jobs: 0 },
    recurring: { averageCents: null, jobs: 0 },
  });
});

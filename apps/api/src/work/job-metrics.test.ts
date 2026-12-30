import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { endingSoon, jobFilterWhere, jobFilters } from './job-status';
import { visitMetrics, visitValues } from './job-metrics';

const zone = 'Asia/Kolkata';
const now = new Date('2026-10-17T06:00:00Z'); // 11:30 on Oct 17 in Kolkata
const at = (day: string, clock = '10:00') => new Date(`${day}T${clock}:00+05:30`);
const visit = (day: string | null, status = 'SCHEDULED', anytime = false) => ({
  status,
  anytime,
  startAt: day ? at(day) : null,
  endAt: day ? at(day, '11:00') : null,
});

test('Ending within 30 days means all open work is dated and ends between today and 30 days out', () => {
  assert.ok(jobFilters.includes('ENDING_SOON'));
  assert.equal(
    endingSoon({ status: 'ACTIVE', visits: [visit('2026-10-20'), visit('2026-11-16')] }, now, zone),
    true,
    'last visit on day 30',
  );
  assert.equal(
    endingSoon({ status: 'ACTIVE', visits: [visit('2026-10-20'), visit('2026-11-17')] }, now, zone),
    false,
    'a visit on day 31 keeps it going',
  );
  assert.equal(endingSoon({ status: 'ACTIVE', visits: [visit('2026-10-17')] }, now, zone), true, 'ending today');
  assert.equal(
    endingSoon({ status: 'ACTIVE', visits: [visit('2026-10-15')] }, now, zone),
    false,
    'only late work is Late, not ending',
  );
  assert.equal(
    endingSoon({ status: 'ACTIVE', visits: [visit('2026-10-20'), visit(null)] }, now, zone),
    false,
    'a placeholder is undated work',
  );
  assert.equal(
    endingSoon({ status: 'ACTIVE', visits: [visit('2026-10-20'), visit('2026-12-20', 'COMPLETED')] }, now, zone),
    true,
    'completed visits do not extend it',
  );
  assert.equal(endingSoon({ status: 'ACTIVE', visits: [] }, now, zone), false, 'nothing scheduled is Action required');
  assert.equal(endingSoon({ status: 'COMPLETED', visits: [visit('2026-10-20')] }, now, zone), false);
  const where = jobFilterWhere('ENDING_SOON', now, zone) as {
    status: string;
    visits: { some: { endAt: { gt: Date; lte: Date } }; none: { OR: unknown[] } };
  };
  assert.equal(where.status, 'ACTIVE');
  assert.equal(where.visits.some.endAt.gt.toISOString(), '2026-10-16T18:30:00.000Z', "from today's start");
  assert.equal(where.visits.some.endAt.lte.toISOString(), '2026-11-16T18:30:00.000Z', 'to the end of day 30');
  assert.equal(where.visits.none.OR.length, 2);
});

test('Visit values and the last and next 30 days', () => {
  const visits = [
    { id: 'a1', jobId: 'a', status: 'COMPLETED', startAt: at('2026-10-10'), lineCents: 999 },
    { id: 'a2', jobId: 'a', status: 'SCHEDULED', startAt: at('2026-10-20'), lineCents: 999 },
    { id: 'a3', jobId: 'a', status: 'SCHEDULED', startAt: at('2026-12-01'), lineCents: 999 },
    { id: 'a4', jobId: 'a', status: 'CANCELLED', startAt: at('2026-10-21'), lineCents: 999 },
    { id: 'p1', jobId: 'p', status: 'COMPLETED', startAt: at('2026-10-16'), lineCents: 4000 },
    { id: 'p2', jobId: 'p', status: 'SCHEDULED', startAt: at('2026-10-17'), lineCents: 4500 },
    { id: 'p3', jobId: 'p', status: 'SCHEDULED', startAt: at('2026-11-16'), lineCents: 4500 },
    { id: 'u1', jobId: 'u', status: 'SCHEDULED', startAt: null, lineCents: 1000 },
  ];
  const jobs = [
    { id: 'a', billingBasis: 'MANUAL', subtotalCents: 10000 },
    { id: 'p', billingBasis: 'PER_VISIT', subtotalCents: 4500 },
    { id: 'u', billingBasis: null, subtotalCents: 1000 },
  ];
  const values = visitValues(visits, jobs);
  assert.deepEqual(
    [values.get('a1'), values.get('a2'), values.get('a3'), values.get('a4')],
    [3334, 3333, 3333, undefined],
    "an even split over visits that are not cancelled, adding up to the job's lines",
  );
  assert.deepEqual(
    [values.get('p1'), values.get('p2'), values.get('p3')],
    [4000, 4500, 4500],
    "per-visit billing uses each visit's own lines",
  );
  assert.equal(values.get('u1'), 1000, 'a placeholder takes its share');
  const metrics = visitMetrics(visits, jobs, now, zone);
  assert.deepEqual(
    metrics.recentVisits,
    { count: 2, valueCents: 3334 + 4000 },
    'Oct 10 and Oct 16 (before today), not the cancelled visit',
  );
  assert.deepEqual(
    metrics.scheduledVisits,
    { count: 2, valueCents: 3333 + 4500 },
    'today and Oct 20; Nov 16 is day 30 and Dec 1 is later',
  );
});

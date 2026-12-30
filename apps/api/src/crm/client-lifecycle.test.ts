import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { clientStatuses, clientStatusWhere, isLead, leadWhere, metricWindows } from './client-lifecycle';

test('A client is a lead until a job, a sent invoice or an approved quote', () => {
  assert.equal(isLead({ jobs: 0, invoices: 0, quotes: 0 }), true);
  assert.equal(isLead({ jobs: 1, invoices: 0, quotes: 0 }), false);
  assert.equal(isLead({ jobs: 0, invoices: 1, quotes: 0 }), false);
  assert.equal(isLead({ jobs: 0, invoices: 0, quotes: 1 }), false);
  assert.deepEqual(leadWhere, {
    jobs: { none: {} },
    invoices: { none: { issuedAt: { not: null } } },
    quotes: { none: { approvedAt: { not: null } } },
  });
});

test('list statuses: active includes leads; lead and client split it; archived and all as named', () => {
  assert.deepEqual(clientStatusWhere('active'), { archived: false });
  assert.deepEqual(clientStatusWhere('lead'), { archived: false, ...leadWhere });
  assert.deepEqual(clientStatusWhere('client'), {
    archived: false,
    OR: [
      { jobs: { some: {} } },
      { invoices: { some: { issuedAt: { not: null } } } },
      { quotes: { some: { approvedAt: { not: null } } } },
    ],
  });
  assert.deepEqual(clientStatusWhere('archived'), { archived: true });
  assert.deepEqual(clientStatusWhere('all'), {});
  assert.deepEqual([...clientStatuses], ['active', 'lead', 'client', 'archived', 'all']);
});

test('metrics cover the last 30 local days including today, the 30 before, and the calendar year', () => {
  // 2026-10-20 10:00 in Kolkata.
  const windows = metricWindows(new Date('2026-10-20T04:30:00Z'), 'Asia/Kolkata');
  assert.deepEqual(windows, {
    recentStart: new Date('2026-09-20T18:30:00Z'),
    previousStart: new Date('2026-08-21T18:30:00Z'),
    yearStart: new Date('2025-12-31T18:30:00Z'),
  });
  // Just after local midnight on 1 January the year starts that day.
  assert.deepEqual(
    metricWindows(new Date('2026-12-31T18:45:00Z'), 'Asia/Kolkata').yearStart,
    new Date('2026-12-31T18:30:00Z'),
  );
});

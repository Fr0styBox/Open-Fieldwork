import assert from 'node:assert/strict';
import test from 'node:test';
import { allocate, customLines, perHour, productivityCell, teamProductivityQuery } from './team-productivity-report';

test('Team Productivity Report: revenue split by tracked time, equally without it, in whole cents', () => {
  const split = (cents: number, assignees: string[], tracked: [string, number][] = []) =>
    Object.fromEntries(allocate(cents, assignees, new Map(tracked)));
  assert.deepEqual(
    split(
      30000,
      ['a', 'b'],
      [
        ['a', 7200],
        ['b', 3600],
      ],
    ),
    { a: 20000, b: 10000 },
    '2 hours and 1 hour of a $300 job',
  );
  assert.deepEqual(split(60000, ['a', 'b', 'c']), { a: 20000, b: 20000, c: 20000 }, 'nobody tracked: equal shares');
  assert.deepEqual(split(10000, ['a', 'b'], [['a', 600]]), { a: 10000, b: 0 }, 'only one tracked: all of it');
  assert.deepEqual(split(100, ['a', 'b', 'c']), { a: 34, b: 33, c: 33 }, 'shares add up');
  assert.deepEqual(split(-100, ['a', 'b', 'c']), { a: -34, b: -33, c: -33 });
  assert.deepEqual(
    split(1000, ['a', 'b'], [['c', 3600]]),
    { a: 500, b: 500 },
    'time from someone not assigned does not count',
  );
  assert.deepEqual(split(500, []), {});
});

test('Custom visit lines, revenue per hour, cells and filters', () => {
  const line = (name: string, quantity: number, unitPriceCents: number) => ({
    name,
    quantity,
    unitPriceCents,
    totalCents: quantity * unitPriceCents,
  });
  const job = [line('Mowing', 3, 1000), line('Edging', 1, 500)];
  assert.deepEqual(
    [
      customLines([], job),
      customLines([line(' edging ', 1, 500), line('MOWING', 3, 1000)], job),
      customLines([line('Mowing', 2, 1000), line('Edging', 1, 500)], job),
      customLines([line('Mowing', 3, 1000)], job),
    ],
    [false, false, true, true],
  );
  assert.deepEqual([perHour(20000, 7200), perHour(10000, 5400), perHour(500, 0)], [10000, 6667, null]);
  const row = {
    userId: 'u',
    name: 'Ana',
    active: true,
    visits: 4,
    jobRevenueCents: 20000,
    jobSeconds: 7200,
    generalSeconds: 1800,
    totalSeconds: 9000,
    jobProductivityCents: 10000,
    overallProductivityCents: 8000,
  };
  assert.deepEqual(
    ['visits', 'jobRevenue', 'jobTime', 'generalTime', 'totalTime', 'jobProductivity', 'overallProductivity'].map(
      (key) => productivityCell(row, key),
    ),
    [4, '200.00', '2:00', '0:30', '2:30', '100.00', '80.00'],
  );
  assert.equal(productivityCell({ ...row, jobProductivityCents: null }, 'jobProductivity'), null);
  assert.deepEqual(teamProductivityQuery.parse({}), {});
  for (const query of [{ from: '2026-13-01' }, { userId: 'x' }])
    assert.equal(teamProductivityQuery.safeParse(query).success, false, JSON.stringify(query));
});

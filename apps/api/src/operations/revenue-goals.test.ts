import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { goalProgressBps, goalTargets, goalYears, monthlyRevenue } from './revenue-goals';

test("Goals are for the company's current and next calendar year", () => {
  // 18:45 UTC on 31 December is already 1 January in Kolkata.
  assert.deepEqual(goalYears(new Date('2026-12-31T18:45:00Z'), 'Asia/Kolkata'), { current: 2027, next: 2028 });
  assert.deepEqual(goalYears(new Date('2026-12-31T18:45:00Z'), 'UTC'), { current: 2026, next: 2027 });
});

test('Monthly and weekly targets are the goal over 12 and 52; progress can pass 100%', () => {
  assert.deepEqual(goalTargets(1_200_000), { monthlyTargetCents: 100_000, weeklyTargetCents: 23_077 });
  assert.equal(goalProgressBps(250_000, 1_000_000), 2500);
  assert.equal(goalProgressBps(1_333, 1_000_000), 13);
  assert.equal(goalProgressBps(1_500_000, 1_000_000), 15000);
});

test('Revenue is subtotal minus discount, by local issue month, with a running total', () => {
  const months = monthlyRevenue(
    [
      { issuedAt: new Date('2026-01-31T19:00:00Z'), subtotalCents: 10_000, discountCents: 1_000 }, // 1 Feb in Kolkata
      { issuedAt: new Date('2026-02-10T05:00:00Z'), subtotalCents: 5_000, discountCents: 0 },
      { issuedAt: new Date('2026-12-01T05:00:00Z'), subtotalCents: 2_000, discountCents: 500 },
    ],
    'Asia/Kolkata',
  );
  assert.deepEqual(
    months.slice(0, 3).map((month) => [month.month, month.revenueCents, month.cumulativeCents]),
    [
      [1, 0, 0],
      [2, 14_000, 14_000],
      [3, 0, 14_000],
    ],
  );
  assert.deepEqual([months[11].revenueCents, months[11].cumulativeCents], [1_500, 15_500]);
});

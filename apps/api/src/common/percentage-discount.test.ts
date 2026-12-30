import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateMoney, percentOfCents } from './money';
import { documentSchema } from './validation';
import { priceVisitCycle } from '../finance/billing-pricing';
import { planQuoteSelection } from '../work/quote-options';
import { termsChanged, type QuoteSnapshot } from '../work/quote-versions';

const line = (unitPriceCents: number, extra: Record<string, unknown> = {}) => ({
  name: 'Service',
  quantity: 1,
  unitPriceCents,
  ...extra,
});

test('example: $300 subtotal, 15% discount and 5% tax total $267.75', () => {
  const totals = calculateMoney([line(30000)], 500, 0, 1500);
  assert.deepEqual(
    [totals.subtotalCents, totals.discountCents, totals.taxCents, totals.totalCents],
    [30000, 4500, 1275, 26775],
  );
});

test('a percentage is that share of the subtotal, rounded half up to a cent', () => {
  assert.equal(percentOfCents(1000, 3333), 333);
  assert.equal(percentOfCents(1005, 5000), 503, '502.5 rounds up');
  assert.equal(percentOfCents(999, 1), 0, '0.0999 rounds down');
  assert.equal(percentOfCents(5000, 1), 1, '0.5 rounds up');
  assert.equal(percentOfCents(12345, 10000), 12345, '100% is the whole subtotal');
  for (const bps of [0, 10001, 1.5]) assert.throws(() => percentOfCents(1000, bps), /Invalid discount percentage/);
});

test('a percentage discount still consumes non-taxable value first and ignores the fixed amount', () => {
  // 10000 taxable + 5000 exempt; 40% = 6000 discount: 5000 exempt first, then 1000 off the taxable base.
  const totals = calculateMoney([line(10000), line(5000, { taxable: false })], 1000, 999999, 4000);
  assert.deepEqual(
    [totals.subtotalCents, totals.discountCents, totals.taxCents, totals.totalCents],
    [15000, 6000, 900, 9900],
  );
  const fixed = calculateMoney([line(10000)], 0, 2500);
  assert.equal(fixed.discountCents, 2500, 'without a percentage the fixed amount applies');
});

test('document input accepts a percentage between 0.01% and 100% or none', () => {
  const base = { clientId: 'c', title: 'T', lineItems: [line(1000)] };
  assert.equal(documentSchema.parse({ ...base, discountBps: 1500 }).discountBps, 1500);
  assert.equal(documentSchema.parse({ ...base, discountBps: null }).discountBps, null);
  for (const discountBps of [0, 10001, 12.5, '15'])
    assert.equal(documentSchema.safeParse({ ...base, discountBps }).success, false, String(discountBps));
});

test("each recurring cycle takes the job's percentage of its own subtotal", () => {
  const visit = (id: string, cents: number) => ({
    id,
    startAt: new Date('2026-10-20T04:30:00Z'),
    taxBps: 0,
    lineItems: [line(cents)],
  });
  assert.equal(priceVisitCycle([visit('a', 10000)], 0, 1000).discountCents, 1000);
  assert.equal(priceVisitCycle([visit('a', 10000), visit('b', 5000)], 0, 1000).discountCents, 1500);
  assert.equal(priceVisitCycle([visit('a', 10000)], 2500).discountCents, 2500, 'a fixed amount stays fixed per cycle');
});

test('an optional item choice moves a percentage discount but not a fixed one', () => {
  const stored = (id: string, cents: number, optional = false, selected = true) => ({
    id,
    name: id,
    quantity: 1,
    unitPriceCents: cents,
    unitCostCents: 0,
    taxable: true,
    optional,
    selected,
    position: id === 'base' ? 0 : 1,
  });
  const quote = {
    taxBps: 0,
    discountCents: 1000,
    discountBps: 1000,
    depositKind: 'NONE',
    depositValue: 0,
    lineItems: [stored('base', 10000), stored('extra', 5000, true, false)],
  };
  const plan = planQuoteSelection(quote, ['extra']);
  assert.deepEqual([plan.subtotalCents, plan.discountCents, plan.totalCents], [15000, 1500, 13500]);
  const fixedPlan = planQuoteSelection({ ...quote, discountBps: null }, ['extra']);
  assert.deepEqual([fixedPlan.discountCents, fixedPlan.totalCents], [1000, 14000]);
});

test('the percentage is part of the accepted terms', () => {
  const snapshot = {
    number: 1,
    title: 'T',
    description: null,
    propertyId: null,
    subtotalCents: 10000,
    discountCents: 1000,
    discountBps: 1000,
    taxBps: 0,
    taxCents: 0,
    totalCents: 9000,
    depositKind: 'NONE',
    depositValue: 0,
    depositCents: 0,
    lineItems: [
      {
        name: 'Service',
        quantity: '1',
        unitPriceCents: 10000,
        unitCostCents: 0,
        taxable: true,
        optional: false,
        selected: true,
        totalCents: 10000,
        position: 0,
      },
    ],
  } as unknown as QuoteSnapshot;
  const terms = {
    description: null,
    discountCents: 1000,
    taxBps: 0,
    depositKind: 'NONE',
    depositValue: 0,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000, unitCostCents: 0, taxable: true }],
  };
  assert.equal(termsChanged(snapshot, { ...terms, discountBps: 1000 }), false);
  assert.equal(
    termsChanged(snapshot, { ...terms, discountBps: null }),
    true,
    'the same cents as a fixed amount is a different term',
  );
  const older = { ...snapshot, discountBps: undefined, discountCents: 1000 } as unknown as QuoteSnapshot;
  assert.equal(
    termsChanged(older, { ...terms, discountBps: null }),
    false,
    'snapshots from before migration 024 read as fixed amounts',
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { priceVisitCycle, periodsOverlap } from './billing-pricing';
import { roundedLineCents } from '../common/money';
test('per-visit invoices preserve individual rounding, exempt items and one global discount', () => {
  const visits = ['one', 'two'].map((id) => ({
    id,
    startAt: new Date('2026-10-01T04:00:00Z'),
    taxBps: 1000,
    lineItems: [
      {
        name: 'Taxable',
        quantity: 1.005,
        unitPriceCents: 100,
        unitCostCents: 50,
        taxable: true,
      },
      { name: 'Exempt', quantity: 1, unitPriceCents: 50, taxable: false },
    ],
  }));
  const result = priceVisitCycle(visits, 60);
  assert.equal(result.subtotalCents, 302);
  assert.equal(result.taxCents, 20);
  assert.equal(result.totalCents, 262);
  assert.equal(result.discountCents, 60);
  assert.equal(result.lineItems[0].totalCents, 101);
  assert.equal(result.lineItems[2].sourceVisitId, 'two');
  assert.equal(result.lineItems[0].unitCostCents, 50);
  assert.equal(roundedLineCents(1.005, 100), 101);
});
test('empty or incompatible visit billing is explicit', () => {
  assert.throws(() => priceVisitCycle([], 0));
  assert.throws(() => priceVisitCycle([{ id: 'a', startAt: new Date(), taxBps: 0, lineItems: [] }], 0));
  const line = { name: 'Work', quantity: 1, unitPriceCents: 100 };
  assert.throws(
    () =>
      priceVisitCycle(
        [
          { id: 'a', startAt: new Date(), taxBps: 0, lineItems: [line] },
          { id: 'b', startAt: new Date(), taxBps: 1800, lineItems: [line] },
        ],
        0,
      ),
    /different tax rates/,
  );
});
test('billing periods are half-open: adjacent cycles do not overlap', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 9, n));
  assert.equal(periodsOverlap(day(1), day(8), day(8), day(15)), false);
  assert.equal(periodsOverlap(day(1), day(8), day(7), day(15)), true);
  assert.equal(periodsOverlap(day(1), day(8), day(1), day(8)), true);
});

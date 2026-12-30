import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { calculateMoney } from '../common/money';
import { quoteDocumentSchema } from '../common/validation';
import { assertApprovable, planQuoteSelection, quoteLines } from './quote-options';

// Optional items can be preselected, the client includes or leaves them out,
// and the total adjusts. Tax and discounts of a selection follow the usual money rules.
const stored = (
  id: string,
  unitPriceCents: number,
  extra: Partial<{ optional: boolean; selected: boolean; taxable: boolean }> = {},
) => ({
  id,
  name: id,
  quantity: 1,
  unitPriceCents,
  unitCostCents: 0,
  taxable: true,
  optional: false,
  selected: true,
  position: 0,
  ...extra,
});

test('totals count required and selected optional items, with the exempt-first discount on the included value', () => {
  const lines = [
    { name: 'Base', quantity: 1, unitPriceCents: 10000, taxable: true },
    { name: 'Permit', quantity: 1, unitPriceCents: 2000, taxable: false, optional: true, selected: true },
    { name: 'Upgrade', quantity: 2, unitPriceCents: 2500, taxable: true, optional: true, selected: false },
  ];
  const result = calculateMoney(lines, 1000, 1500);
  assert.equal(result.subtotalCents, 12000);
  assert.equal(result.taxCents, 1000, 'discount consumes the included exempt permit first');
  assert.equal(result.totalCents, 11500);
  assert.equal(result.lineItems[2].totalCents, 5000, 'an excluded item keeps its own amount for display');
  const withUpgrade = calculateMoney(
    lines.map((line) => ({ ...line, selected: true })),
    1000,
    1500,
  );
  assert.equal(withUpgrade.subtotalCents, 17000);
  assert.equal(withUpgrade.taxCents, 1500);
  assert.throws(
    () => calculateMoney([{ name: 'Base', quantity: 1, unitPriceCents: 100, selected: false }]),
    /Only optional items can be left out/,
  );
  assert.throws(
    () => calculateMoney([{ name: 'Add-on', quantity: 1, unitPriceCents: 100, optional: true, selected: false }], 0, 1),
    /Discount exceeds subtotal/,
  );
});

test('quote input marks items optional, preselects them by default and refuses to leave out a required item', () => {
  const base = { clientId: 'c', title: 'Quote', lineItems: [{ name: 'Base', quantity: 1, unitPriceCents: 100 }] };
  const parsed = quoteDocumentSchema.parse({
    ...base,
    lineItems: [...base.lineItems, { name: 'Add-on', quantity: 1, unitPriceCents: 50, optional: true }],
  });
  assert.deepEqual(
    quoteLines(parsed.lineItems).map(({ optional, selected }) => ({ optional, selected })),
    [
      { optional: false, selected: true },
      { optional: true, selected: true },
    ],
  );
  assert.equal(quoteLines([{ optional: true, selected: false }])[0].selected, false);
  assert.equal(
    quoteDocumentSchema.safeParse({
      ...base,
      lineItems: [{ name: 'Base', quantity: 1, unitPriceCents: 100, selected: false }],
    }).success,
    false,
  );
  assert.equal(
    quoteDocumentSchema.safeParse({
      ...base,
      lineItems: [{ name: 'Base', quantity: 1, unitPriceCents: 100, packageId: 'x' }],
    }).success,
    false,
  );
});

test('a client selection recalculates the quote and changes only optional items', () => {
  const quote = {
    taxBps: 1000,
    discountCents: 0,
    depositKind: 'PERCENT',
    depositValue: 2500,
    lineItems: [
      stored('base', 10000),
      { ...stored('wash', 4000, { optional: true }), position: 1 },
      { ...stored('edge', 2000, { optional: true, selected: false }), position: 2 },
    ],
  };
  const plan = planQuoteSelection(quote, ['edge']);
  assert.deepEqual(plan.changes, [
    { id: 'wash', selected: false },
    { id: 'edge', selected: true },
  ]);
  assert.deepEqual(plan.selectedItemIds, ['edge']);
  assert.deepEqual([plan.subtotalCents, plan.taxCents, plan.totalCents], [12000, 1200, 13200]);
  assert.equal(plan.depositCents, 3300, 'a 25% deposit follows the new total');
  assert.deepEqual(planQuoteSelection(quote, ['wash']).changes, [], 'the current selection is unchanged');
  assert.throws(() => planQuoteSelection(quote, ['base']), BadRequestException);
  assert.throws(() => planQuoteSelection(quote, ['unknown']), BadRequestException);
  assert.throws(() => planQuoteSelection(quote, ['edge', 'edge']), BadRequestException);
  const discounted = {
    taxBps: 0,
    discountCents: 3000,
    depositKind: 'NONE',
    depositValue: 0,
    lineItems: [stored('a', 2000, { optional: true }), { ...stored('b', 2000, { optional: true }), position: 1 }],
  };
  assert.throws(
    () => planQuoteSelection(discounted, ['a']),
    (error: unknown) => error instanceof ConflictException && /less than the quote's discount/.test(error.message),
  );
});

test('an approval must include at least one item', () => {
  assert.doesNotThrow(() => assertApprovable([{ optional: false, selected: true }]));
  assert.doesNotThrow(() =>
    assertApprovable([
      { optional: true, selected: true },
      { optional: true, selected: false },
    ]),
  );
  assert.throws(() => assertApprovable([{ optional: true, selected: false }]), ConflictException);
  assert.throws(() => assertApprovable([]), ConflictException);
});

test("A choice that leaves a fixed payment schedule's last installment nothing is refused", () => {
  const quote = {
    taxBps: 0,
    discountCents: 0,
    depositKind: 'NONE',
    depositValue: 0,
    lineItems: [stored('base', 6000), { ...stored('extra', 4000, { optional: true }), position: 1 }],
    installments: [
      { position: 1, kind: 'FIXED', value: 6000 },
      { position: 2, kind: 'FIXED', value: 4000 },
    ],
  };
  assert.throws(() => planQuoteSelection(quote, []), ConflictException);
  assert.equal(planQuoteSelection(quote, ['extra']).totalCents, 10000);
  assert.equal(
    planQuoteSelection(
      {
        ...quote,
        installments: [
          { position: 1, kind: 'PERCENT', value: 5000 },
          { position: 2, kind: 'PERCENT', value: 5000 },
        ],
      },
      [],
    ).totalCents,
    6000,
    'percentages follow any total',
  );
});

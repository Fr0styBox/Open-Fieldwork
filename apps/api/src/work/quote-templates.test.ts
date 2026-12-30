import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCatalog, maxQuoteTemplates, templateInput } from './quote-templates';

test('Template lines take the current price of the catalog item with the same name', () => {
  const lines = [
    { name: 'Lawn mowing', unitPriceCents: 4000, unitCostCents: 0, taxable: true },
    { name: ' hedge TRIMMING ', unitPriceCents: 2500, unitCostCents: 0, taxable: false },
    { name: 'Leaf removal', unitPriceCents: 3000, unitCostCents: 0, taxable: true },
    { name: 'Lawn mowing', unitPriceCents: -500, unitCostCents: 0, taxable: true },
  ];
  const products = [
    { name: 'Lawn mowing', unitPriceCents: 4500, unitCostCents: 1500, taxable: true },
    { name: 'Hedge trimming', unitPriceCents: 2800, unitCostCents: 900, taxable: true },
  ];
  assert.deepEqual(
    linkCatalog(lines, products).map((line) => [line.unitPriceCents, line.unitCostCents, line.taxable, line.linked]),
    [
      [4500, 1500, true, true],
      [2800, 900, true, true],
      [3000, 0, true, false],
      [-500, 0, true, false],
    ],
  );
});

test('templates hold the template sections only, with quote line limits; at most 30 per company', () => {
  const base = { name: 'Spring', title: 'Clean-up', lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 1000 }] };
  assert.equal(templateInput.safeParse(base).success, true);
  assert.equal(templateInput.safeParse({ ...base, discountCents: 100 }).success, false, 'discounts are not templated');
  assert.equal(templateInput.safeParse({ ...base, taxBps: 500 }).success, false, 'taxes are not templated');
  assert.equal(templateInput.safeParse({ ...base, lineItems: [] }).success, false);
  assert.equal(templateInput.safeParse({ ...base, name: ' ' }).success, false);
  assert.equal(maxQuoteTemplates, 30);
});

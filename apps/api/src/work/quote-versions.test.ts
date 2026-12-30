import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { buildSnapshot, termsChanged } from './quote-versions';

// Total, deposit, line items, client message, disclaimer and number are changes that remove a signature;
// Open Fieldwork compares the items, discount, tax rate, deposit requirement and client message it stores.
const line = (extra = {}) => ({
  name: 'Patio',
  quantity: '1.000',
  unitPriceCents: 10000,
  unitCostCents: 4000,
  taxable: true,
  optional: false,
  selected: true,
  totalCents: 10000,
  position: 0,
  ...extra,
});
const accepted = {
  description: 'Client message',
  discountCents: 500,
  taxBps: 1000,
  depositKind: 'PERCENT',
  depositValue: 2500,
  lineItems: [line(), line({ name: 'Edging', optional: true, selected: false, position: 1 })],
};

test('only a change to the accepted terms removes an acceptance', () => {
  assert.equal(
    termsChanged(accepted, { ...accepted, lineItems: accepted.lineItems.map((row) => ({ ...row, quantity: 1 })) }),
    false,
    '1.000 and 1 are the same quantity',
  );
  assert.equal(termsChanged({ ...accepted, description: null }, { ...accepted, description: '' }), false);
  for (const changed of [
    { ...accepted, lineItems: [line({ unitPriceCents: 11000 }), accepted.lineItems[1]] },
    { ...accepted, lineItems: [accepted.lineItems[0], { ...accepted.lineItems[1], selected: true }] },
    { ...accepted, lineItems: [accepted.lineItems[0]] },
    { ...accepted, lineItems: [line({ unitCostCents: 3000 }), accepted.lineItems[1]] },
    { ...accepted, discountCents: 0 },
    { ...accepted, taxBps: 1800 },
    { ...accepted, depositKind: 'FIXED', depositValue: 2500 },
    { ...accepted, description: 'New terms' },
  ])
    assert.equal(termsChanged(accepted, changed), true, JSON.stringify(changed).slice(0, 120));
});

test('a snapshot keeps the accepted items with exact decimal quantities', () => {
  const snapshot = buildSnapshot({
    number: 7,
    title: 'Patio',
    description: null,
    propertyId: null,
    subtotalCents: 10000,
    discountCents: 0,
    taxBps: 0,
    taxCents: 0,
    totalCents: 10000,
    depositKind: 'NONE',
    depositValue: 0,
    depositCents: 0,
    lineItems: [{ ...line(), quantity: new Prisma.Decimal('1.500') }],
  });
  assert.equal(snapshot.lineItems[0].quantity, '1.5');
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'depositCents',
    'depositKind',
    'depositValue',
    'description',
    'discountCents',
    'lineItems',
    'number',
    'propertyId',
    'subtotalCents',
    'taxBps',
    'taxCents',
    'title',
    'totalCents',
  ]);
});

test('An item image is part of the accepted terms; older acceptances compare as no image', () => {
  assert.equal(
    termsChanged(accepted, { ...accepted, lineItems: accepted.lineItems.map((row) => ({ ...row, imageId: null })) }),
    false,
    'no image either way',
  );
  assert.equal(
    termsChanged(accepted, { ...accepted, lineItems: [line({ imageId: 'img-1' }), accepted.lineItems[1]] }),
    true,
    'adding an image',
  );
  const withImage = { ...accepted, lineItems: [line({ imageId: 'img-1' }), accepted.lineItems[1]] };
  assert.equal(
    termsChanged(withImage, { ...withImage, lineItems: [line({ imageId: 'img-2' }), accepted.lineItems[1]] }),
    true,
    'replacing it',
  );
  assert.equal(
    termsChanged(withImage, { ...withImage, lineItems: [line({ imageId: 'img-1' }), accepted.lineItems[1]] }),
    false,
    'keeping it',
  );
});

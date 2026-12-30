import assert from 'node:assert/strict';
import test from 'node:test';
import { bookingDefaults, catalogQuery, markupBps, noBooking, productInput, productUpdate } from './catalog-policy';

test('markup is price over cost in basis points; no cost means no markup', () => {
  assert.equal(markupBps(15000, 10000), 5000);
  assert.equal(markupBps(9000, 10000), -1000);
  assert.equal(markupBps(1000, 3), 3323333);
  assert.equal(markupBps(1000, 0), null);
});

test('inputs: new items need a name and price; edits change at least one known field', () => {
  assert.deepEqual(productInput.parse({ name: 'Mulch', unitPriceCents: 500 }), {
    name: 'Mulch',
    type: 'SERVICE',
    unitPriceCents: 500,
    unitCostCents: 0,
    taxable: true,
  });
  assert.equal(productInput.safeParse({ name: 'Mulch' }).success, false);
  assert.equal(productInput.safeParse({ name: 'Mulch', unitPriceCents: -1 }).success, false);
  assert.equal(productUpdate.safeParse({}).success, false);
  assert.deepEqual(productUpdate.parse({ active: false }), { active: false });
  assert.equal(productUpdate.safeParse({ category: 'x' }).success, false);
});

test('listing defaults to available items sorted by name', () => {
  assert.deepEqual(catalogQuery.parse({}), { status: 'active', sort: 'name' });
  assert.equal(catalogQuery.safeParse({ status: 'archived' }).success, false);
  assert.equal(catalogQuery.safeParse({ sort: 'price' }).success, false);
});

test('A bookable item needs a duration; quantities have a range of 1-99 or exactly 1', () => {
  assert.deepEqual(bookingDefaults(noBooking, { bookable: true, bookingMinutes: 90 }), {
    value: { ...noBooking, bookable: true, bookingMinutes: 90 },
    problem: null,
  });
  assert.equal(bookingDefaults(noBooking, { bookable: true }).problem, 'A bookable item needs a service duration');
  const range = bookingDefaults(noBooking, { allowQuantity: true, minQuantity: 2, maxQuantity: 6 });
  assert.deepEqual([range.value.minQuantity, range.value.maxQuantity, range.problem], [2, 6, null]);
  assert.equal(
    bookingDefaults(noBooking, { allowQuantity: true, minQuantity: 5, maxQuantity: 2 }).problem,
    'The most a client can book must be at least the fewest',
  );
  // Turning quantities off resets the range; a change keeps the item's other defaults.
  const current = { bookable: true, bookingMinutes: 60, allowQuantity: true, minQuantity: 2, maxQuantity: 6 };
  assert.deepEqual(bookingDefaults(current, { allowQuantity: false }).value, {
    bookable: true,
    bookingMinutes: 60,
    allowQuantity: false,
    minQuantity: 1,
    maxQuantity: 1,
  });
  assert.equal(
    bookingDefaults(current, { bookingMinutes: null }).problem,
    'A bookable item needs a service duration',
    'the duration of a bookable item cannot be removed',
  );
  assert.deepEqual(
    bookingDefaults(current, { maxQuantity: undefined }).value,
    current,
    'undefined leaves a field alone',
  );
  for (const minutes of [0, 10, 50, 735])
    assert.equal(
      productInput.safeParse({ name: 'A', unitPriceCents: 1, bookingMinutes: minutes }).success,
      false,
      String(minutes),
    );
  for (const minutes of [15, 45, 720])
    assert.equal(
      productInput.safeParse({ name: 'A', unitPriceCents: 1, bookingMinutes: minutes }).success,
      true,
      String(minutes),
    );
  assert.equal(productUpdate.safeParse({ minQuantity: 100 }).success, false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { heatAreas, postalArea } from './insights-heatmap';

test('Revenue heatmap: postal areas by country', () => {
  assert.equal(postalArea('80202-1234', 'US'), '80202');
  assert.equal(postalArea('8020', 'US'), null, 'not a ZIP');
  assert.equal(postalArea('K1A 0B1', 'CA'), 'K1A');
  assert.equal(postalArea('sw1a 1aa', 'GB'), 'SW1A');
  assert.equal(postalArea('M1 1AE', 'GB'), 'M1');
  assert.equal(postalArea('B33 8TH', 'GB'), 'B33');
  assert.equal(postalArea('M1', 'GB'), null, 'not a full postcode');
  assert.equal(postalArea('682 001', 'IN'), '682001', 'other countries use the whole code');
  assert.equal(postalArea('12345', null), '12345');
  assert.equal(postalArea('  ', 'IN'), null);
  assert.equal(postalArea(null, 'AE'), null);
});

test('Value by area, placed at the middle of its pins, with the rest counted apart', () => {
  const pin = (
    postalCode: string | null,
    latitude: number | null,
    longitude: number | null,
    locationSource: string | null = 'GEOCODED',
  ) => ({ postalCode, latitude, longitude, locationSource });
  const { areas, unplaced } = heatAreas(
    [
      { subtotalCents: 10000, discountCents: 1000, property: pin('682001', 9.9, 76.2) },
      { subtotalCents: 5000, discountCents: 0, property: pin('682 001', 10.1, 76.4, 'MANUAL') },
      { subtotalCents: 30000, discountCents: 0, property: pin('682002', null, null, null) },
      { subtotalCents: 2000, discountCents: 0, property: pin('682003', 1, 1, 'NOT_FOUND') },
      { subtotalCents: 7000, discountCents: 500, property: null },
      { subtotalCents: 1000, discountCents: 0, property: pin(null, 9.9, 76.2) },
    ],
    'IN',
  );
  assert.deepEqual(
    areas,
    [
      { area: '682002', invoices: 1, totalCents: 30000, pins: 0, latitude: null, longitude: null },
      { area: '682001', invoices: 2, totalCents: 14000, pins: 2, latitude: 10, longitude: 76.3 },
      { area: '682003', invoices: 1, totalCents: 2000, pins: 0, latitude: null, longitude: null },
    ],
    'highest first; discounts taken off; a not-found lookup is no pin',
  );
  assert.deepEqual(unplaced, { invoices: 2, totalCents: 7500 }, 'no single service address, or no postal code');
});

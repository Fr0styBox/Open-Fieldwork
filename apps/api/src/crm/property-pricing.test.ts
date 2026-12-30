import assert from 'node:assert/strict';
import { test } from 'node:test';
import { latestPrices, type PricedItem } from './property-pricing';

const item = (
  name: string,
  unitPriceCents: number,
  at: string,
  kind: PricedItem['source']['kind'],
  number: number,
): PricedItem => ({
  name,
  unitPriceCents,
  quantity: 1,
  at: new Date(at),
  source: { kind, id: `${kind}-${number}`, number },
});

test('each product or service once, at the price it last had here, newest first', () => {
  const prices = latestPrices([
    item('Hedge trim', 4000, '2026-09-01T10:00:00Z', 'QUOTE', 3),
    item('Lawn mow', 2500, '2026-10-01T10:00:00Z', 'JOB', 7),
    item('hedge  TRIM ', 4500, '2026-10-05T10:00:00Z', 'INVOICE', 12),
    item('Gutter clean', 6000, '2026-08-01T10:00:00Z', 'QUOTE', 1),
  ]);
  assert.deepEqual(
    prices.map((entry) => [entry.name, entry.unitPriceCents, entry.source.kind]),
    [
      ['hedge  TRIM ', 4500, 'INVOICE'],
      ['Lawn mow', 2500, 'JOB'],
      ['Gutter clean', 6000, 'QUOTE'],
    ],
  );
});

test('ties keep the lower document number; blank names and the limit are respected', () => {
  const prices = latestPrices([
    item('Mulch', 900, '2026-10-01T10:00:00Z', 'QUOTE', 9),
    item('Mulch', 800, '2026-10-01T10:00:00Z', 'QUOTE', 4),
    item('   ', 100, '2026-10-02T10:00:00Z', 'JOB', 1),
  ]);
  assert.deepEqual(
    prices.map((entry) => [entry.name, entry.unitPriceCents]),
    [['Mulch', 800]],
  );
  const many = Array.from({ length: 30 }, (_, index) =>
    item(`Item ${index}`, index, `2026-10-${String((index % 28) + 1).padStart(2, '0')}T10:00:00Z`, 'JOB', index),
  );
  assert.equal(latestPrices(many).length, 20);
  assert.equal(latestPrices(many, 5).length, 5);
});

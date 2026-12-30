import assert from 'node:assert/strict';
import test from 'node:test';
import { byUse, itemKey, productsReportQuery, tally } from './products-report';

test('Products and Services Report: lines group by name, ignoring case and spaces', () => {
  assert.deepEqual(['Hedge trim', '  hedge   TRIM ', 'Hedge-trim', ''].map(itemKey), [
    'hedge trim',
    'hedge trim',
    'hedge-trim',
    '',
  ]);
  const items = new Map();
  tally(
    items,
    [
      { name: 'Hedge trim', totalCents: 9000 },
      { name: ' hedge  trim', totalCents: 4500 },
      { name: 'Waste', totalCents: 1500 },
      { name: '   ', totalCents: 999 },
    ],
    'quotedCount',
    'quotedCents',
  );
  tally(items, [{ name: 'HEDGE TRIM', totalCents: 4500 }], 'invoicedCount', 'invoicedCents');
  tally(
    items,
    [
      { name: 'Waste', totalCents: 1500 },
      { name: 'Waste', totalCents: 1500 },
    ],
    'jobCount',
    'jobCents',
  );
  assert.deepEqual(
    [...items.values()],
    [
      {
        name: 'Hedge trim',
        quotedCount: 2,
        quotedCents: 13500,
        jobCount: 0,
        jobCents: 0,
        invoicedCount: 1,
        invoicedCents: 4500,
      },
      {
        name: 'Waste',
        quotedCount: 1,
        quotedCents: 1500,
        jobCount: 2,
        jobCents: 3000,
        invoicedCount: 0,
        invoicedCents: 0,
      },
    ],
    'the first spelling names the item; blank names are left out',
  );
});

test('Most invoiced first, then quoted, scheduled and name; both dates or neither', () => {
  const row = (name: string, invoicedCents: number, quotedCents = 0, jobCents = 0) => ({
    name,
    invoicedCents,
    quotedCents,
    jobCents,
    invoicedCount: 0,
    quotedCount: 0,
    jobCount: 0,
  });
  assert.deepEqual(
    [row('B', 0, 50), row('A', 100), row('C', 0, 50, 10), row('D', 0, 50, 10)].sort(byUse).map((item) => item.name),
    ['A', 'C', 'D', 'B'],
  );
  assert.equal(productsReportQuery.safeParse({}).success, true);
  assert.equal(productsReportQuery.safeParse({ from: '2026-10-01', to: '2026-10-31' }).success, true);
  assert.equal(productsReportQuery.safeParse({ clientId: 'x' }).success, false);
});

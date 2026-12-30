import assert from 'node:assert/strict';
import test from 'node:test';
import { bySource, firstInvoices, leadSourceQuery } from './lead-source-report';

test("Lead Source Report: each lead's first sent invoice is the one that counts", () => {
  const at = (day: number) => new Date(Date.UTC(2026, 9, day));
  const first = firstInvoices([
    { clientId: 'a', issuedAt: at(10), number: 7, totalCents: 5000 },
    { clientId: 'a', issuedAt: at(3), number: 9, totalCents: 1200 },
    { clientId: 'b', issuedAt: at(5), number: 4, totalCents: 800 },
    { clientId: 'b', issuedAt: at(5), number: 2, totalCents: 300 },
  ]);
  assert.deepEqual(
    [first.get('a')?.totalCents, first.get('b')?.totalCents, first.get('c')],
    [1200, 300, undefined],
    'earliest sent, then the lower number',
  );
});

test('Sources ordered by invoice value, then leads and name; no source last', () => {
  const row = (leadSourceId: string | null, name: string, invoiceValueCents: number, leads: number) => ({
    leadSourceId,
    name,
    active: true,
    leads,
    withRequest: 0,
    withQuote: 0,
    withJob: 0,
    withInvoice: 0,
    invoiceValueCents,
  });
  const rows = [
    row(null, 'No lead source', 99999, 9),
    row('w', 'Website', 1000, 2),
    row('r', 'Referral', 5000, 1),
    row('s', 'Signs', 1000, 5),
    row('f', 'Flyer', 1000, 5),
  ];
  assert.deepEqual(
    rows.sort(bySource).map((item) => item.name),
    ['Referral', 'Flyer', 'Signs', 'Website', 'No lead source'],
  );
  assert.equal(leadSourceQuery.safeParse({ from: '2026-10-01', to: '2026-10-31' }).success, true);
  assert.equal(leadSourceQuery.safeParse({ leadSourceId: 'x' }).success, false);
});

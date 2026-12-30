import assert from 'node:assert/strict';
import test from 'node:test';
import { lessTax, transactionCell, transactionsQuery } from './transactions-report';

test('Transaction list: paid less tax, cells and filters', () => {
  const invoices = new Map([
    ['a', { totalCents: 11000, taxCents: 1000 }],
    ['b', { totalCents: 5000, taxCents: 0 }],
    ['z', { totalCents: 0, taxCents: 0 }],
  ]);
  assert.equal(
    lessTax([{ invoiceId: 'a', amountCents: 5500 }], invoices),
    5000,
    "a payment's share of the invoice's tax is taken out",
  );
  assert.equal(
    lessTax(
      [
        { invoiceId: 'a', amountCents: 11000 },
        { invoiceId: 'b', amountCents: 2000 },
      ],
      invoices,
    ),
    12000,
    'several invoices, each with its own tax',
  );
  assert.equal(lessTax([{ invoiceId: 'a', amountCents: 2000 }], invoices), 1818, 'whole cents');
  assert.equal(lessTax([{ invoiceId: 'z', amountCents: 0 }], invoices), 0);
  assert.equal(lessTax([], invoices), null, 'nothing applied (an unapplied deposit): unknown');
  const row = {
    totalCents: 550000,
    paidLessTaxCents: null,
    invoiceNumbers: [3, 12],
    jobNumbers: [],
    reference: '100234',
    method: 'CHECK',
    note: null,
    refundedOn: '2026-10-18',
    type: 'Payment',
    date: '2026-10-18',
  } as never;
  assert.deepEqual(
    [
      'total',
      'paidLessTax',
      'invoiceNumbers',
      'jobNumbers',
      'reference',
      'method',
      'note',
      'refundedOn',
      'type',
      'date',
    ].map((key) => transactionCell(row, key)),
    ['5500.00', null, '#3, #12', '', '100234', 'CHECK', null, '2026-10-18', 'Payment', '2026-10-18'],
  );
  assert.deepEqual(transactionsQuery.parse({}), { type: 'ALL' });
  for (const query of [{ type: 'VOIDED' }, { clientId: 'x' }])
    assert.equal(transactionsQuery.safeParse(query).success, false, JSON.stringify(query));
});

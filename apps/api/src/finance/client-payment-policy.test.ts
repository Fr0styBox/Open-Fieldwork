import assert from 'node:assert/strict';
import test from 'node:test';
import { clientPaymentInput, planAllocations, sameRequest } from './client-payment-policy';

const invoices = [
  { id: 'a', number: 1, clientId: 'c', status: 'ISSUED', totalCents: 10000, paidCents: 0 },
  { id: 'b', number: 2, clientId: 'c', status: 'PARTIALLY_PAID', totalCents: 8000, paidCents: 3000 },
  { id: 'p', number: 3, clientId: 'c', status: 'PAID', totalCents: 500, paidCents: 500 },
  { id: 'd', number: 4, clientId: 'c', status: 'DRAFT', totalCents: 500, paidCents: 0 },
  { id: 'x', number: 5, clientId: 'other', status: 'ISSUED', totalCents: 700, paidCents: 0 },
];

test('allocations pay open invoices of the client up to each balance and sum to the payment', () => {
  assert.equal(
    planAllocations('c', invoices, [
      { invoiceId: 'a', amountCents: 10000 },
      { invoiceId: 'b', amountCents: 2000 },
    ]),
    12000,
  );
  assert.throws(
    () => planAllocations('c', invoices, [{ invoiceId: 'b', amountCents: 5001 }]),
    /invoice #2 exceeds its balance of 5000 cents/,
  );
  assert.throws(
    () => planAllocations('c', invoices, [{ invoiceId: 'p', amountCents: 1 }]),
    /#3 is not open for payment/,
  );
  assert.throws(
    () => planAllocations('c', invoices, [{ invoiceId: 'd', amountCents: 1 }]),
    /#4 is not open for payment/,
  );
  assert.throws(() => planAllocations('c', invoices, [{ invoiceId: 'x', amountCents: 1 }]), /belong to this client/);
  assert.throws(
    () => planAllocations('c', invoices, [{ invoiceId: 'missing', amountCents: 1 }]),
    /belong to this client/,
  );
});

test('input: known methods, one row per invoice, positive whole amounts, at most 50 invoices', () => {
  const base = {
    method: 'CHECK',
    reference: '2001',
    idempotencyKey: 'bulk-key-0001',
    allocations: [{ invoiceId: 'a', amountCents: 100 }],
  };
  assert.equal(clientPaymentInput.safeParse(base).success, true);
  for (const broken of [
    { ...base, method: 'CRYPTO' },
    { ...base, allocations: [] },
    {
      ...base,
      allocations: [
        { invoiceId: 'a', amountCents: 100 },
        { invoiceId: 'a', amountCents: 1 },
      ],
    },
    { ...base, allocations: [{ invoiceId: 'a', amountCents: 0 }] },
    { ...base, allocations: [{ invoiceId: 'a', amountCents: 1.5 }] },
    { ...base, allocations: Array.from({ length: 51 }, (_, i) => ({ invoiceId: `i${i}`, amountCents: 1 })) },
    { ...base, idempotencyKey: 'short' },
    { ...base, extra: true },
  ])
    assert.equal(clientPaymentInput.safeParse(broken).success, false, JSON.stringify(broken).slice(0, 80));
});

test('a retry repeats the same payment in any allocation order; anything else is a different request', () => {
  const input = clientPaymentInput.parse({
    method: 'CASH',
    idempotencyKey: 'bulk-key-0002',
    allocations: [
      { invoiceId: 'a', amountCents: 100 },
      { invoiceId: 'b', amountCents: 50 },
    ],
  });
  const existing = {
    clientId: 'c',
    method: 'CASH',
    reference: null,
    allocations: [
      { invoiceId: 'b', amountCents: 50 },
      { invoiceId: 'a', amountCents: 100 },
    ],
  };
  assert.equal(sameRequest(existing, 'c', input), true);
  assert.equal(sameRequest({ ...existing, reference: 'x' }, 'c', input), false);
  assert.equal(sameRequest(existing, 'other', input), false);
  assert.equal(sameRequest({ ...existing, allocations: [{ invoiceId: 'a', amountCents: 150 }] }, 'c', input), false);
});

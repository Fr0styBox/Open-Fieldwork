import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { paymentWithRefunds, refundable, refundInput, refundLabel, statusAfterRefund } from './refunds';

test('A payment can be refunded up to what is left of it, in part or in full', () => {
  assert.equal(refundable(10000, 0), 10000);
  assert.equal(refundable(10000, 2500), 7500);
  assert.equal(refundable(10000, 10000), 0);
  assert.deepEqual(
    [refundLabel(10000, 0), refundLabel(10000, 2500), refundLabel(10000, 10000)],
    [null, 'PARTIALLY_REFUNDED', 'REFUNDED'],
  );
  const shown = paymentWithRefunds({
    id: 'p',
    amountCents: 10000,
    refunds: [{ amountCents: 2500 }, { amountCents: 1000 }],
  });
  assert.deepEqual(
    [shown.refundedCents, shown.refundableCents, shown.refundStatus],
    [3500, 6500, 'PARTIALLY_REFUNDED'],
  );
});

test('after a refund the invoice is partly paid while money remains, otherwise awaiting payment', () => {
  assert.equal(statusAfterRefund(4000), 'PARTIALLY_PAID');
  assert.equal(statusAfterRefund(0), 'ISSUED');
});

test('a refund names a positive amount, a known method and an idempotency key', () => {
  assert.equal(
    refundInput.safeParse({ amountCents: 100, method: 'CASH', idempotencyKey: 'refund-key-1' }).success,
    true,
  );
  for (const body of [
    { amountCents: 0, method: 'CASH', idempotencyKey: 'refund-key-1' },
    { amountCents: 100, method: 'BITCOIN', idempotencyKey: 'refund-key-1' },
    { amountCents: 100, method: 'CASH', idempotencyKey: 'short' },
    { amountCents: 100, method: 'CASH', idempotencyKey: 'refund-key-1', extra: true },
  ])
    assert.equal(refundInput.safeParse(body).success, false, JSON.stringify(body));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { balanceFrom } from './client-balance-report';
import { initialBalanceInput } from './initial-balances';

test('Set an initial balance: an amount owed, optional details and a retry key', () => {
  assert.deepEqual(
    initialBalanceInput.parse({ amountCents: 125000, details: '  From the old ledger  ', idempotencyKey: 'opening-1' }),
    { amountCents: 125000, details: 'From the old ledger', idempotencyKey: 'opening-1' },
  );
  for (const invalid of [
    { amountCents: 0 },
    { amountCents: -1 },
    { amountCents: 100000001 },
    { amountCents: 1.5 },
    { details: 'x'.repeat(501) },
    { receivedAt: '2026-10-18' },
  ])
    assert.equal(
      initialBalanceInput.safeParse({ amountCents: 100, idempotencyKey: 'opening-1', ...invalid }).success,
      false,
      JSON.stringify(invalid).slice(0, 40),
    );
  assert.equal(initialBalanceInput.safeParse({ amountCents: 100, idempotencyKey: 'short' }).success, false);
});

test('The client balance summary adds standing initial balances', () => {
  assert.equal(
    balanceFrom({ invoicedCents: 40000, initialCents: 125000, writtenOffCents: 0, paidCents: 25000 }),
    140000,
  );
  assert.equal(
    balanceFrom({ invoicedCents: 40000, writtenOffCents: 5000, paidCents: 10000 }),
    25000,
    'no initial balance',
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applicationAmount,
  canApplyDeposit,
  canRemoveDeposit,
  depositFields,
  depositRequirementInput,
  editDepositInput,
  latestReceivedAt,
  paidStatus,
  recordDepositInput,
  requiredDepositCents,
  sentStatus,
} from './deposit-policy';
import { canVoid } from './invoice-closure';

// Quote deposits are fixed or a percentage.
test('a required deposit is a fixed amount capped at the total or a percentage rounded half up', () => {
  assert.equal(requiredDepositCents('NONE', 0, 10000), 0);
  assert.equal(requiredDepositCents('FIXED', 2500, 10000), 2500);
  assert.equal(
    requiredDepositCents('FIXED', 2500, 1800),
    1800,
    'a smaller total after deselection caps a fixed deposit',
  );
  assert.equal(requiredDepositCents('PERCENT', 2500, 14850), 3713, '25% of 148.50 rounds 37.125 up');
  assert.equal(requiredDepositCents('PERCENT', 3333, 100), 33);
  assert.equal(requiredDepositCents('PERCENT', 10000, 9999), 9999);
  assert.deepEqual(depositFields(undefined, 5000), { depositKind: 'NONE', depositValue: 0, depositCents: 0 });
  assert.deepEqual(depositFields({ kind: 'PERCENT', value: 5000 }, 5001), {
    depositKind: 'PERCENT',
    depositValue: 5000,
    depositCents: 2501,
  });
  assert.throws(() => depositFields({ kind: 'FIXED', value: 5001 }, 5000), /exceeds the quote total/);
  for (const invalid of [
    { kind: 'NONE', value: 1 },
    { kind: 'FIXED', value: 0 },
    { kind: 'PERCENT', value: 0 },
    { kind: 'PERCENT', value: 10001 },
    { kind: 'OTHER', value: 1 },
    { kind: 'FIXED', value: 100, note: 'x' },
  ])
    assert.equal(depositRequirementInput.safeParse(invalid).success, false, JSON.stringify(invalid));
});

test('recorded deposits use the offline payment vocabulary and an idempotency key', () => {
  assert.deepEqual(
    recordDepositInput.parse({ amountCents: 500, method: 'bank_transfer', idempotencyKey: 'deposit-key-1' }),
    { amountCents: 500, method: 'BANK_TRANSFER', idempotencyKey: 'deposit-key-1' },
  );
  for (const invalid of [
    { amountCents: 0, method: 'CASH', idempotencyKey: 'deposit-key-1' },
    { amountCents: 500, method: 'CRYPTO', idempotencyKey: 'deposit-key-1' },
    { amountCents: 500, method: 'CASH', idempotencyKey: 'short' },
    { amountCents: 500, method: 'CASH', idempotencyKey: 'deposit-key-1', card: '4242' },
  ])
    assert.equal(recordDepositInput.safeParse(invalid).success, false, JSON.stringify(invalid));
});

test('applied deposits count as paid: status, application amount, removal and void', () => {
  assert.equal(paidStatus('DRAFT', 10000, 10000), 'DRAFT', 'a draft stays a draft');
  assert.equal(paidStatus('ISSUED', 10000, 4000), 'PARTIALLY_PAID');
  assert.equal(paidStatus('PARTIALLY_PAID', 10000, 10000), 'PAID');
  assert.equal(paidStatus('PAID', 10000, 6000), 'PARTIALLY_PAID', 'removing a deposit reopens the balance');
  assert.equal(paidStatus('PARTIALLY_PAID', 10000, 0), 'ISSUED');
  assert.equal(sentStatus(10000, 0), 'ISSUED');
  assert.equal(sentStatus(10000, 2500), 'PARTIALLY_PAID');
  assert.equal(sentStatus(10000, 10000), 'PAID');
  assert.equal(sentStatus(0, 0), 'PAID');
  assert.equal(applicationAmount(5000, 3000), 3000, 'an invoice takes at most its balance; the rest stays credit');
  assert.equal(applicationAmount(2000, 3000), 2000);
  assert.equal(applicationAmount(5000, 3000, 1200), 1200);
  assert.throws(() => applicationAmount(5000, 3000, 3001), /invoice balance/);
  assert.throws(() => applicationAmount(1000, 3000, 1001), /remaining credit/);
  assert.throws(() => applicationAmount(0, 3000), /no credit left/);
  assert.throws(() => applicationAmount(1000, 0), /no balance/);
  assert.equal(canApplyDeposit({ status: 'DRAFT', totalCents: 100, paidCents: 0 }), true);
  for (const blocked of [
    { status: 'PAID', totalCents: 100, paidCents: 100 },
    { status: 'ISSUED', totalCents: 100, paidCents: 100 },
    { status: 'VOID', totalCents: 100, paidCents: 0 },
    { status: 'BAD_DEBT', totalCents: 100, paidCents: 0 },
  ])
    assert.equal(canApplyDeposit(blocked), false, JSON.stringify(blocked));
  assert.deepEqual(
    ['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID', 'BAD_DEBT'].map((status) => canRemoveDeposit({ status })),
    [true, true, true, true, false, false],
  );
  assert.equal(canVoid({ status: 'PAID', paidCents: 5000, depositCents: 5000 }), true, 'paid only through deposits');
  assert.equal(canVoid({ status: 'PARTIALLY_PAID', paidCents: 2000, depositCents: 2000 }), true);
  assert.equal(canVoid({ status: 'DRAFT', paidCents: 3000, depositCents: 3000 }), true);
  assert.equal(
    canVoid({ status: 'PARTIALLY_PAID', paidCents: 2500, depositCents: 2000 }),
    false,
    'a recorded payment blocks void',
  );
  assert.equal(
    canVoid({ status: 'PAID', paidCents: 0, depositCents: 0 }),
    false,
    'a settled zero-total invoice is not voided',
  );
});

// A deposit's method, reference and date received are corrected; never its amount, client or quote.
test('a deposit edit takes the version and at least one of the method, reference and date received', () => {
  assert.deepEqual(editDepositInput.parse({ version: 2, method: 'check', reference: ' Check 1042 ' }), {
    version: 2,
    method: 'CHECK',
    reference: 'Check 1042',
  });
  assert.deepEqual(
    editDepositInput.parse({ version: 1, reference: null }),
    { version: 1, reference: null },
    'null clears the reference',
  );
  assert.equal(
    editDepositInput.parse({ version: 1, receivedAt: '2026-10-01T12:00:00+05:30' }).receivedAt,
    '2026-10-01T12:00:00+05:30',
  );
  for (const input of [
    { version: 1 },
    { method: 'CASH' },
    { version: 0, method: 'CASH' },
    { version: 1, amountCents: 500 },
    { version: 1, clientId: 'c' },
    { version: 1, method: 'CRYPTO' },
    { version: 1, reference: 'x'.repeat(301) },
  ])
    assert.equal(editDepositInput.safeParse(input).success, false, JSON.stringify(input));
  assert.equal(
    latestReceivedAt(new Date('2026-10-20T00:00:00Z')).toISOString(),
    '2026-10-21T00:00:00.000Z',
    'a day of leeway for the company-local day',
  );
});

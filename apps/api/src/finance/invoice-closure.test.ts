import assert from 'node:assert/strict';
import test from 'node:test';
import {
  badDebtInput,
  badDebtWriteOff,
  canCloseAsBadDebt,
  canVoid,
  reopenedStatus,
  voidInput,
} from './invoice-closure';

// Bad debt applies to awaiting-payment and past-due invoices and writes off only the remaining balance.
const invoice = (status: string, totalCents = 10000, paidCents = 0) => ({ status, totalCents, paidCents });

test('only issued or partially paid invoices with a balance can be written off, for exactly that balance', () => {
  assert.equal(badDebtWriteOff(invoice('ISSUED')), 10000);
  assert.equal(badDebtWriteOff(invoice('PARTIALLY_PAID', 10000, 2500)), 7500);
  for (const blocked of [
    invoice('DRAFT'),
    invoice('PAID', 10000, 10000),
    invoice('VOID'),
    invoice('BAD_DEBT'),
    invoice('ISSUED', 0, 0),
    invoice('ISSUED', 10000, 10000),
  ]) {
    assert.equal(canCloseAsBadDebt(blocked), false, JSON.stringify(blocked));
    assert.throws(() => badDebtWriteOff(blocked), /issued invoices with a balance/);
  }
});

test('reopening restores the payment-derived status and the reason is optional but bounded', () => {
  assert.equal(reopenedStatus({ paidCents: 0 }), 'ISSUED');
  assert.equal(reopenedStatus({ paidCents: 1 }), 'PARTIALLY_PAID');
  assert.deepEqual(badDebtInput.parse({}), {});
  assert.deepEqual(badDebtInput.parse({ reason: '  Client unreachable  ' }), { reason: 'Client unreachable' });
  for (const invalid of [{ reason: '' }, { reason: 'x'.repeat(501) }, { reason: 'ok', badDebtCents: 1 }])
    assert.equal(badDebtInput.safeParse(invalid).success, false);
});

test('void is limited to unpaid drafts and issued invoices with one of the listed reasons', () => {
  assert.equal(canVoid({ status: 'DRAFT', paidCents: 0 }), true);
  assert.equal(canVoid({ status: 'ISSUED', paidCents: 0 }), true);
  for (const blocked of [
    { status: 'ISSUED', paidCents: 1 },
    { status: 'PARTIALLY_PAID', paidCents: 500 },
    { status: 'PAID', paidCents: 0 },
    { status: 'BAD_DEBT', paidCents: 0 },
    { status: 'VOID', paidCents: 0 },
  ])
    assert.equal(canVoid(blocked), false, JSON.stringify(blocked));
  for (const reason of ['DUPLICATE', 'CREATED_IN_ERROR', 'CLIENT_REQUEST'])
    assert.deepEqual(voidInput.parse({ reason }), { reason });
  for (const invalid of [{}, { reason: 'OTHER' }, { reason: 'DUPLICATE', note: 'x' }])
    assert.equal(voidInput.safeParse(invalid).success, false);
});

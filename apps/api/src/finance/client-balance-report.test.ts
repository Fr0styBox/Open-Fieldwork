import assert from 'node:assert/strict';
import test from 'node:test';
import { balanceFrom, byBalance, clientBalanceQuery } from './client-balance-report';

test('Client Balance Summary: balance is invoiced less written off less paid; owing first', () => {
  assert.equal(balanceFrom({ invoicedCents: 50000, writtenOffCents: 7000, paidCents: 30000 }), 13000);
  assert.equal(
    balanceFrom({ invoicedCents: 0, writtenOffCents: 0, paidCents: 2500 }),
    -2500,
    'unapplied deposit credit',
  );
  const rows = [
    { name: 'Cara', balanceCents: -100 },
    { name: 'Bina', balanceCents: 500 },
    { name: 'Asha', balanceCents: 500 },
    { name: 'Dev', balanceCents: 0 },
  ];
  assert.deepEqual(
    rows.sort(byBalance).map((row) => row.name),
    ['Asha', 'Bina', 'Dev', 'Cara'],
  );
  assert.equal(clientBalanceQuery.parse({}).show, 'ALL');
  for (const query of [{ show: 'DEBT' }, { from: '2026-02-30x', to: '2026-03-01' }, { clientId: 'x' }])
    assert.equal(clientBalanceQuery.safeParse(query).success, false, JSON.stringify(query));
});

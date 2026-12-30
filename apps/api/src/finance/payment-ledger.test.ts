import assert from 'node:assert/strict';
import test from 'node:test';
import { ledgerQuery, ledgerWindow } from './payment-ledger';

test('company-local inclusive dates become a half-open UTC window', () => {
  const window = ledgerWindow({ from: '2026-02-01', to: '2026-02-28' }, 'Asia/Kolkata');
  assert.equal(window.start?.toISOString(), '2026-01-31T18:30:00.000Z');
  assert.equal(window.end?.toISOString(), '2026-02-28T18:30:00.000Z');
  assert.deepEqual(ledgerWindow({}, 'Asia/Kolkata'), { start: null, end: null });
  assert.equal(
    ledgerWindow({ to: '2026-03-08' }, 'America/New_York').end?.toISOString(),
    '2026-03-09T04:00:00.000Z',
    'DST day boundary',
  );
  assert.throws(() => ledgerWindow({ from: '2026-02-02', to: '2026-02-01' }, 'UTC'), /must not be after/);
});

test('query: known kinds, statuses and methods; bounded pages', () => {
  assert.deepEqual(ledgerQuery.parse({}), { limit: 25, offset: 0 });
  assert.equal(ledgerQuery.parse({ limit: '100', offset: '50', kind: 'DEPOSIT' }).limit, 100);
  // Refunds are a kind and a status of their own.
  assert.deepEqual(
    [ledgerQuery.safeParse({ kind: 'REFUND' }).success, ledgerQuery.safeParse({ status: 'REFUNDED' }).success],
    [true, true],
  );
  // Online attempts that did not succeed are a kind with five statuses of their own.
  assert.deepEqual(
    ['PENDING', 'REVIEW', 'FAILED', 'CANCELED', 'EXPIRED'].map(
      (status) => ledgerQuery.safeParse({ kind: 'ONLINE', status }).success,
    ),
    [true, true, true, true, true],
  );
  for (const broken of [
    { kind: 'TIP' },
    { status: 'SUCCEEDED' },
    { status: 'DISPUTED' },
    { method: 'BITCOIN' },
    { limit: '101' },
    { from: '2026-13-01' },
    { extra: 'x' },
  ])
    assert.equal(ledgerQuery.safeParse(broken).success, false, JSON.stringify(broken));
});

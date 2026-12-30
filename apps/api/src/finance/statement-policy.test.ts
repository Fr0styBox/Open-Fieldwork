import assert from 'node:assert/strict';
import test from 'node:test';
import { balanceWording, runningLines, selectPeriod, statementInput, type StatementEntry } from './statement-policy';

const at = (iso: string) => new Date(iso);
const entry = (iso: string, key: string, charge: number, credit: number): StatementEntry => ({
  at: at(iso),
  key,
  kind: charge ? 'INVOICE' : 'PAYMENT',
  description: key,
  chargeCents: charge,
  creditCents: credit,
});
const entries = [
  entry('2026-01-10T05:00:00Z', 'inv1', 10000, 0),
  entry('2026-01-20T05:00:00Z', 'pay1', 0, 10000),
  entry('2026-02-01T05:00:00Z', 'inv2', 5000, 0),
  entry('2026-02-01T05:00:00Z', 'pay2', 0, 2000),
  entry('2026-03-01T05:00:00Z', 'dep', 0, 4000),
];

test('running balance in date order; same-moment charges come before credits', () => {
  const lines = runningLines([...entries].reverse());
  assert.deepEqual(
    lines.map((line) => [line.key, line.balanceCents]),
    [
      ['inv1', 10000],
      ['pay1', 0],
      ['inv2', 5000],
      ['pay2', 3000],
      ['dep', -1000],
    ],
  );
});

test('periods: lifetime, since the last zero balance, and from a date with the opening balance carried forward', () => {
  const lines = runningLines(entries);
  const lifetime = selectPeriod(lines, 'LIFETIME', null);
  assert.deepEqual(
    [
      lifetime.openingCents,
      lifetime.lines.length,
      lifetime.closingCents,
      lifetime.totals.chargeCents,
      lifetime.totals.creditCents,
    ],
    [0, 5, -1000, 15000, 16000],
  );
  const sinceZero = selectPeriod(lines, 'SINCE_ZERO', null);
  assert.deepEqual([sinceZero.openingCents, sinceZero.lines.map((line) => line.key)], [0, ['inv2', 'pay2', 'dep']]);
  const from = selectPeriod(lines, 'FROM', at('2026-02-15T00:00:00Z'));
  assert.deepEqual([from.openingCents, from.lines.map((line) => line.key), from.closingCents], [3000, ['dep'], -1000]);
  const future = selectPeriod(lines, 'FROM', at('2027-01-01T00:00:00Z'));
  assert.deepEqual(
    [future.openingCents, future.lines.length, future.closingCents],
    [-1000, 0, -1000],
    'No activity after the date: the opening balance is the closing balance',
  );
  assert.deepEqual(
    selectPeriod(runningLines([entries[0], entries[1]]), 'SINCE_ZERO', null).lines.map((line) => line.key),
    ['inv1', 'pay1'],
    'A balance that only reached zero at the end shows everything up to it',
  );
  assert.deepEqual(selectPeriod([], 'LIFETIME', null).closingCents, 0);
});

test('input and wording', () => {
  assert.deepEqual(statementInput.parse({}), { range: 'LIFETIME' });
  assert.equal(statementInput.safeParse({ range: 'FROM' }).success, false, 'A start date is needed');
  assert.equal(statementInput.safeParse({ range: 'FROM', from: '2026-02-30' }).success, false);
  assert.equal(statementInput.safeParse({ range: 'SINCE_ZERO', extra: 1 }).success, false);
  assert.deepEqual(
    [balanceWording(1), balanceWording(-1), balanceWording(0)],
    ['Balance due', 'Credit on account', 'Nothing owed'],
  );
});

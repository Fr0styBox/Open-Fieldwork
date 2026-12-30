import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { builtInTerms, dueDay, effectiveTerm, termKey } from './payment-terms';

test('Work Settings: built-in terms and the due day each gives', () => {
  assert.deepEqual(
    builtInTerms.map((term) => term.name),
    ['Due upon receipt', 'Net 7', 'Net 15', 'Net 30', 'Net 45', 'Net 60', 'End of the month', 'End of next month'],
  );
  assert.equal(dueDay({ rule: 'DAYS', days: 0 }, '2026-10-18'), '2026-10-18', 'due upon receipt is the sending day');
  assert.equal(dueDay({ rule: 'DAYS', days: 30 }, '2026-10-18'), '2026-11-17');
  assert.equal(dueDay({ rule: 'DAYS', days: 15 }, '2026-12-25'), '2027-01-09');
  assert.equal(dueDay({ rule: 'END_OF_MONTH', days: null }, '2026-02-10'), '2026-02-28');
  assert.equal(dueDay({ rule: 'END_OF_MONTH', days: null }, '2028-02-10'), '2028-02-29');
  assert.equal(dueDay({ rule: 'END_OF_NEXT_MONTH', days: null }, '2026-01-31'), '2026-02-28');
  assert.equal(dueDay({ rule: 'END_OF_NEXT_MONTH', days: null }, '2026-12-05'), '2027-01-31');
  for (const key of ['DUE_ON_RECEIPT', 'NET_45', 'END_OF_NEXT_MONTH', 'custom:cmvd4lgn70001mbu4ao372mff'])
    assert.ok(termKey.safeParse(key).success, key);
  for (const key of ['NET_90', 'custom:', 'custom:BAD', 'net_30']) assert.ok(!termKey.safeParse(key).success, key);
});

test('A client follows its own term, else the residential or commercial default', () => {
  const company = {
    terms: [
      ...builtInTerms,
      { key: 'custom:abcdefgh1', name: 'Net 10', rule: 'DAYS' as const, days: 10, builtIn: false },
    ],
    residentialTermKey: 'DUE_ON_RECEIPT',
    commercialTermKey: 'NET_30',
  };
  assert.deepEqual(
    [effectiveTerm(company, { paymentTermKey: null, companyNamePrimary: false })].map((row) => [
      row.term.name,
      row.source,
    ]),
    [['Due upon receipt', 'RESIDENTIAL_DEFAULT']],
  );
  assert.deepEqual(
    [effectiveTerm(company, { paymentTermKey: null, companyNamePrimary: true })].map((row) => [
      row.term.name,
      row.source,
    ]),
    [['Net 30', 'COMMERCIAL_DEFAULT']],
  );
  assert.deepEqual(
    [effectiveTerm(company, { paymentTermKey: 'custom:abcdefgh1', companyNamePrimary: true })].map((row) => [
      row.term.name,
      row.source,
    ]),
    [['Net 10', 'CLIENT']],
  );
  assert.equal(
    effectiveTerm(company, { paymentTermKey: 'custom:removed00', companyNamePrimary: false }).term.name,
    'Due upon receipt',
    'a removed own term falls back to the default',
  );
  assert.equal(
    effectiveTerm(
      { ...company, commercialTermKey: 'custom:gone00000' },
      { paymentTermKey: null, companyNamePrimary: true },
    ).term.name,
    'Due upon receipt',
    'a missing default falls back to due upon receipt',
  );
});

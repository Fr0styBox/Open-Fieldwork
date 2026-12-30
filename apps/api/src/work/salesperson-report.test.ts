import assert from 'node:assert/strict';
import test from 'node:test';
import { salesConversion, salespersonCell, salespersonQuery } from './salesperson-report';

test('Salesperson Performance: conversion rate, cells and filters', () => {
  const quote = (sent: boolean, converted: boolean) => ({ sent, converted });
  assert.equal(salesConversion([quote(true, true), quote(true, false)]), 50);
  assert.equal(
    salesConversion([quote(true, true), quote(true, false), quote(false, true)]),
    66.7,
    'a quote converted without being sent counts in the base too',
  );
  assert.equal(salesConversion([quote(false, false)]), null, 'nothing sent or converted: no rate');
  assert.equal(salesConversion([]), null);
  const row = {
    userId: 'u',
    name: 'Sol',
    active: true,
    sent: 2,
    sentCents: 14000,
    converted: 1,
    convertedCents: 10000,
    conversionRate: 50,
    drafted: 4,
    draftedCents: 19000,
    archived: 1,
    archivedCents: 2000,
    issued: 1,
    issuedCents: 10000,
  };
  const keys = [
    'sentQuotes',
    'sentQuotesValue',
    'convertedQuotes',
    'convertedQuotesValue',
    'conversionRate',
    'draftedQuotes',
    'draftedQuotesValue',
    'archivedQuotes',
    'archivedQuotesValue',
    'issuedInvoices',
    'issuedInvoicesValue',
    'unknown',
  ];
  assert.deepEqual(
    keys.map((key) => salespersonCell(row, key)),
    [2, '140.00', 1, '100.00', 50, 4, '190.00', 1, '20.00', 1, '100.00', null],
  );
  assert.deepEqual(salespersonQuery.parse({}), {});
  for (const query of [{ salespersonId: 'x' }, { from: '2026-13-01' }])
    assert.equal(salespersonQuery.safeParse(query).success, false, JSON.stringify(query));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { jobCell, oneOffJobsQuery, profitPercent, recurringJobsQuery } from './jobs-report';

test('One-Off and Recurring Jobs Reports: profit percentage and cells', () => {
  assert.deepEqual(
    [profitPercent(2500, 10000), profitPercent(-1234, 10000), profitPercent(100, 0), profitPercent(1, 3)],
    [25, -12.3, null, 33.3],
  );
  const row = {
    jobNumber: 7,
    title: 'Hedges',
    visitsAssignedTo: ['Ana', 'Ben'],
    invoiceNumbers: [3, 12],
    quoteNumber: 4,
    totalRevenueCents: 12345,
    quoteDiscountCents: 0,
    onlineBooking: true,
    totalCents: 9900,
    completedVisits: 2,
    custom: { f1: 'Gate 4' },
    costing: {
      expensesCents: 500,
      trackedSeconds: 3900,
      laborCents: 2000,
      lineItemCostCents: 3000,
      totalCostCents: 5500,
      profitCents: 6845,
      revenueCents: 12345,
      profitPercent: 55.4,
    },
  };
  const keys = [
    'visitsAssignedTo',
    'invoiceNumbers',
    'quoteNumber',
    'totalRevenue',
    'quoteDiscount',
    'onlineBooking',
    'total',
    'expensesTotal',
    'timeTracked',
    'laborCost',
    'lineItemCost',
    'totalCosts',
    'profit',
    'profitPercent',
    'title',
    'completedVisits',
    'custom:f1',
    'custom:gone',
  ];
  assert.deepEqual(
    keys.map((key) => jobCell(row as never, key)),
    [
      'Ana, Ben',
      '#3, #12',
      '#4',
      '123.45',
      '0.00',
      'Yes',
      '99.00',
      '5.00',
      '1:05',
      '20.00',
      '30.00',
      '55.00',
      '68.45',
      55.4,
      'Hedges',
      2,
      'Gate 4',
      null,
    ],
  );
  const plain = {
    ...row,
    costing: undefined,
    quoteNumber: null,
    quoteDiscountCents: null,
    onlineBooking: false,
    visitsAssignedTo: [],
    invoiceNumbers: [],
  };
  assert.deepEqual(
    [
      'quoteNumber',
      'quoteDiscount',
      'onlineBooking',
      'visitsAssignedTo',
      'invoiceNumbers',
      'profit',
      'timeTracked',
    ].map((key) => jobCell(plain as never, key)),
    [null, null, 'No', '', '', null, null],
    'no quote, no costing',
  );
});

test('Jobs report filters', () => {
  assert.deepEqual(oneOffJobsQuery.parse({}), { dateField: 'SCHEDULED_VISITS' });
  assert.deepEqual(recurringJobsQuery.parse({}), { billing: 'ALL', active: 'ALL' });
  for (const query of [{ dateField: 'LATER' }, { from: '2043-02-30' }, { costing: '1' }])
    assert.equal(oneOffJobsQuery.safeParse(query).success, false, JSON.stringify(query));
  for (const query of [{ billing: 'MONTHLY' }, { active: 'MAYBE' }, { dateField: 'CREATED' }])
    assert.equal(recurringJobsQuery.safeParse(query).success, false, JSON.stringify(query));
});

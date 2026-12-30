import assert from 'node:assert/strict';
import test from 'node:test';
import {
  balanceOf,
  cellFor,
  daysBetween,
  invoicesCsvQuery,
  invoicesReportQuery,
  lineSummary,
  MAX_CHART_WEEKS,
  paidDate,
  statusGroup,
  statusLabel,
  weeklyIssued,
  weekStartOf,
} from './invoices-report';

test('Invoices Report: status words, balances, days to paid and line summaries', () => {
  const now = new Date('2026-10-17T06:00:00Z'),
    zone = 'Asia/Kolkata';
  const invoice = (status: string, dueAt: string | null, paidCents = 0) => ({
    status,
    dueAt: dueAt ? new Date(dueAt) : null,
    totalCents: 10000,
    paidCents,
  });
  assert.deepEqual(
    [
      statusLabel(invoice('DRAFT', null), now, zone),
      statusLabel(invoice('ISSUED', '2026-10-20T00:00:00Z'), now, zone),
      statusLabel(invoice('ISSUED', '2026-10-15T00:00:00Z'), now, zone),
      statusLabel(invoice('PARTIALLY_PAID', '2026-10-15T00:00:00Z', 4000), now, zone),
      statusLabel(invoice('PARTIALLY_PAID', null, 4000), now, zone),
      statusLabel(invoice('PAID', '2026-10-01T00:00:00Z', 10000), now, zone),
      statusLabel(invoice('VOID', '2026-10-01T00:00:00Z'), now, zone),
      statusLabel(invoice('BAD_DEBT', '2026-10-01T00:00:00Z'), now, zone),
    ],
    ['Draft', 'Awaiting payment', 'Past due', 'Past due', 'Partially paid', 'Paid', 'Void', 'Bad debt'],
  );
  assert.deepEqual(
    [
      balanceOf(invoice('ISSUED', null)),
      balanceOf(invoice('PARTIALLY_PAID', null, 4000)),
      balanceOf(invoice('PAID', null, 10000)),
      balanceOf(invoice('VOID', null)),
      balanceOf(invoice('BAD_DEBT', null, 4000)),
    ],
    [10000, 6000, 0, 0, 0],
  );
  assert.deepEqual(
    [
      daysBetween('2026-10-01', '2026-10-17'),
      daysBetween('2026-12-31', '2027-01-01'),
      daysBetween('2026-03-28', '2026-03-30'),
    ],
    [16, 1, 2],
  );
  assert.equal(
    lineSummary([
      { name: 'Hedge trim', quantity: '2', totalCents: 9000 },
      { name: 'Waste', quantity: 1.5, totalCents: 1505 },
    ]),
    'Hedge trim (2, 90.00); Waste (1.5, 15.05)',
  );
});

test('The paid date is the latest payment or applied deposit of a paid invoice', () => {
  const payments = [{ createdAt: new Date('2026-10-02T05:00:00Z') }, { createdAt: new Date('2026-10-09T05:00:00Z') }];
  assert.equal(
    paidDate({
      status: 'PAID',
      payments,
      depositApplications: [{ appliedAt: new Date('2026-10-05T05:00:00Z') }],
    })?.toISOString(),
    '2026-10-09T05:00:00.000Z',
  );
  assert.equal(
    paidDate({
      status: 'PAID',
      payments: [],
      depositApplications: [{ appliedAt: new Date('2026-10-05T05:00:00Z') }],
    })?.toISOString(),
    '2026-10-05T05:00:00.000Z',
  );
  assert.equal(paidDate({ status: 'PARTIALLY_PAID', payments, depositApplications: [] }), null);
  assert.equal(
    paidDate({ status: 'PAID', payments: [], depositApplications: [] }),
    null,
    'a zero-total invoice has no payment date',
  );
});

test('Cells and filters', () => {
  const row = {
    sentTo: ['a@example.invalid', 'b@example.invalid'],
    visitsAssignedTo: ['Ana', 'Ben'],
    jobNumbers: [3, 12],
    statusLabel: 'Past due',
    totalCents: 123456,
    balanceCents: 0,
    taxBps: 1250,
    depositCents: 500,
    discountCents: 0,
    taxCents: -5,
    clientName: 'Asha',
    daysToPaid: 0,
    custom: { f1: 'Gate 4', f2: null },
  };
  const cell = (key: string) => cellFor(row as never, key);
  assert.deepEqual(
    [
      'sentTo',
      'visitsAssignedTo',
      'jobNumbers',
      'status',
      'total',
      'balance',
      'taxPercent',
      'deposit',
      'taxAmount',
      'clientName',
      'daysToPaid',
      'custom:f1',
      'custom:f2',
      'custom:missing',
    ].map(cell),
    [
      'a@example.invalid; b@example.invalid',
      'Ana, Ben',
      '#3, #12',
      'Past due',
      '1234.56',
      '0.00',
      '12.5',
      '5.00',
      '-0.05',
      'Asha',
      0,
      'Gate 4',
      null,
      null,
    ],
  );
  assert.equal(invoicesReportQuery.parse({}).dateField, 'CREATED');
  for (const query of [{ dateField: 'SENT' }, { from: '2026-13-01', to: '2026-10-01' }, { extra: '1' }])
    assert.equal(invoicesReportQuery.safeParse(query).success, false, JSON.stringify(query));
  assert.equal(invoicesCsvQuery.safeParse({ columns: 'clientName,total' }).success, true);
});

test("The overview's invoice types", () => {
  const now = new Date('2026-10-17T06:00:00Z'),
    zone = 'Asia/Kolkata';
  const invoice = (status: string, dueAt: string | null, paidCents = 0) => ({
    status,
    dueAt: dueAt ? new Date(dueAt) : null,
    totalCents: 10000,
    paidCents,
  });
  assert.deepEqual(
    [
      invoice('DRAFT', null),
      invoice('ISSUED', '2026-10-20T00:00:00Z'),
      invoice('PARTIALLY_PAID', null, 10),
      invoice('ISSUED', '2026-10-10T00:00:00Z'),
      invoice('PARTIALLY_PAID', '2026-10-10T00:00:00Z', 10),
      invoice('PAID', '2026-10-10T00:00:00Z', 10000),
      invoice('BAD_DEBT', null),
      invoice('VOID', null),
    ].map((row) => statusGroup(row, now, zone)),
    ['DRAFT', 'AWAITING_PAYMENT', 'AWAITING_PAYMENT', 'PAST_DUE', 'PAST_DUE', 'PAID', 'BAD_DEBT', 'VOID'],
  );
  assert.equal(invoicesReportQuery.safeParse({ status: 'BAD_DEBT' }).success, true);
  assert.equal(invoicesReportQuery.safeParse({ status: 'OVERDUE' }).success, false);
});

// The value issued and the payments collected, by week, with each payment in
// its invoice's issued week.
test("Weeks start on the company's first weekday", () => {
  // 2026-10-14 is a Wednesday.
  assert.deepEqual(
    [
      weekStartOf('2026-10-14', 1),
      weekStartOf('2026-10-14', 0),
      weekStartOf('2026-10-12', 1),
      weekStartOf('2026-10-11', 1),
      weekStartOf('2026-10-17', 6),
    ],
    ['2026-10-12', '2026-10-11', '2026-10-12', '2026-10-05', '2026-10-17'],
  );
});

test('The weekly chart sums issued invoices by issued week, leaves out drafts and void, and fills empty weeks', () => {
  const row = (status: string, issuedDate: string | null, totalCents: number, paidCents = 0) => ({
    status,
    issuedDate,
    totalCents,
    paidCents,
  });
  const rows = [
    row('PAID', '2026-10-13', 10000, 10000),
    row('PARTIALLY_PAID', '2026-10-18', 5000, 2000),
    row('BAD_DEBT', '2026-10-28', 3000, 500),
    row('VOID', '2026-10-14', 9999),
    row('DRAFT', null, 7000),
    row('ISSUED', '2026-10-26', 4000),
  ];
  assert.deepEqual(weeklyIssued(rows, 1), {
    weekStartsOn: 1,
    omittedWeeks: 0,
    weeks: [
      { start: '2026-10-12', count: 2, issuedCents: 15000, collectedCents: 12000 },
      { start: '2026-10-19', count: 0, issuedCents: 0, collectedCents: 0 },
      { start: '2026-10-26', count: 2, issuedCents: 7000, collectedCents: 500 },
    ],
  });
  // An issued-date range sets the weeks shown, including empty ones at either end.
  assert.deepEqual(
    weeklyIssued(rows.slice(0, 2), 1, { from: '2026-10-01', to: '2026-10-20' }).weeks.map((week) => [
      week.start,
      week.issuedCents,
    ]),
    [
      ['2026-09-28', 0],
      ['2026-10-05', 0],
      ['2026-10-12', 15000],
      ['2026-10-19', 0],
    ],
  );
  assert.deepEqual(weeklyIssued([row('DRAFT', null, 100)], 1), { weekStartsOn: 1, weeks: [], omittedWeeks: 0 });
});

test('A long range charts only the latest weeks and says how many were left out', () => {
  const chart = weeklyIssued([{ status: 'PAID', issuedDate: '2026-10-14', totalCents: 100, paidCents: 100 }], 1, {
    from: '2024-10-14',
    to: '2026-10-14',
  });
  assert.equal(chart.weeks.length, MAX_CHART_WEEKS);
  assert.equal(chart.omittedWeeks, 105 - MAX_CHART_WEEKS);
  assert.deepEqual(chart.weeks.at(-1), { start: '2026-10-12', count: 1, issuedCents: 100, collectedCents: 100 });
});

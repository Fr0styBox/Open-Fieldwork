import assert from 'node:assert/strict';
import test from 'node:test';
import { clientCell, clientsReportQuery } from './clients-report';

test('Clients Report: cells and filters', () => {
  const row = {
    id: 'c1',
    clientName: 'Asha',
    status: 'Lead',
    createdDate: '2026-10-17',
    leadSource: null,
    sentQuotes: 3,
    sentQuotesCents: 123456,
    jobs: 1,
    jobsCents: 50000,
    sentInvoices: 0,
    sentInvoicesCents: 0,
    conversionRate: 33.3,
  };
  const keys = [
    'status',
    'createdDate',
    'leadSource',
    'sentQuotes',
    'sentQuotesValue',
    'jobs',
    'jobsValue',
    'sentInvoices',
    'sentInvoicesValue',
    'conversionRate',
  ];
  assert.deepEqual(
    keys.map((key) => clientCell(row, key)),
    ['Lead', '2026-10-17', null, 3, '1234.56', 1, '500.00', 0, '0.00', 33.3],
  );
  assert.equal(clientCell({ ...row, conversionRate: null }, 'conversionRate'), null, 'no sent quotes, no rate');
  assert.deepEqual(clientsReportQuery.parse({}), { status: 'ALL', leadSource: 'ALL' });
  for (const query of [{ status: 'ARCHIVED' }, { leadSource: 'MAYBE' }, { from: '2026-02-30' }, { clientId: 'x' }])
    assert.equal(clientsReportQuery.safeParse(query).success, false, JSON.stringify(query));
});

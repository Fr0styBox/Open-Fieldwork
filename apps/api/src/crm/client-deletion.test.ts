import assert from 'node:assert/strict';
import test from 'node:test';
import { clientDeletionBlockers, clientDeletionRefusal } from './client-deletion';

const none = {
  requests: 0,
  quotes: 0,
  jobs: 0,
  invoices: 0,
  payments: 0,
  deposits: 0,
  chemicalTreatments: 0,
  statements: 0,
};

test('Any request, quote, job, invoice, payment, deposit, treatment record or emailed statement keeps the client', () => {
  assert.deepEqual(clientDeletionBlockers(none), []);
  assert.deepEqual(clientDeletionBlockers({ ...none, quotes: 2, invoices: 1 }), ['2 quotes', '1 invoice']);
  assert.deepEqual(
    clientDeletionBlockers({
      requests: 1,
      quotes: 1,
      jobs: 3,
      invoices: 2,
      payments: 1,
      deposits: 2,
      chemicalTreatments: 1,
      statements: 2,
      messages: 1,
      files: 3,
    }),
    [
      '1 request',
      '1 quote',
      '3 jobs',
      '2 invoices',
      '1 payment',
      '2 deposits',
      '1 chemical treatment record',
      '2 emailed statements',
      '1 emailed message',
      '3 files',
    ],
  );
});

test('The refusal names what the client has and suggests archiving', () => {
  assert.equal(
    clientDeletionRefusal(['1 request']),
    'This client has 1 request, so they cannot be deleted. Archive them instead to keep their history.',
  );
  assert.equal(
    clientDeletionRefusal(['2 quotes', '1 job', '1 emailed statement']),
    'This client has 2 quotes, 1 job and 1 emailed statement, so they cannot be deleted. Archive them instead to keep their history.',
  );
});

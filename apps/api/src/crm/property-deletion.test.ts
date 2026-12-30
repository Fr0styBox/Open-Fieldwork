import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { propertyDeletionBlockers, propertyDeletionRefusal } from './property-deletion';

test('A property used by work is kept, and the refusal names what uses it', () => {
  assert.deepEqual(propertyDeletionBlockers({ requests: 0, quotes: 0, jobs: 0, invoices: 0 }), []);
  assert.deepEqual(propertyDeletionBlockers({ requests: 1, quotes: 2, jobs: 0, invoices: 1 }), [
    '1 request',
    '2 quotes',
    '1 invoice',
  ]);
  assert.equal(
    propertyDeletionRefusal(['1 job']),
    'This property has 1 job, so it cannot be deleted. Its records keep the address; add a new property for new work instead.',
  );
  assert.equal(
    propertyDeletionRefusal(['1 request', '2 quotes', '1 invoice']),
    'This property has 1 request, 2 quotes and 1 invoice, so it cannot be deleted. Its records keep the address; add a new property for new work instead.',
  );
});

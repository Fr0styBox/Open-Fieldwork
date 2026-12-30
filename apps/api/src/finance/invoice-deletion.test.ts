import assert from 'node:assert/strict';
import test from 'node:test';
import { deletableDraft } from './invoice-closure';
import { draftBlockers, draftDeletionBlockers, draftDeletionRefusal } from './invoice-deletion';

test('Only a draft never sent can be deleted, and only with nothing to keep', () => {
  assert.equal(deletableDraft({ status: 'DRAFT', issuedAt: null }), true);
  assert.equal(deletableDraft({ status: 'DRAFT', issuedAt: new Date() }), false, 'a draft marked as sent was issued');
  for (const status of ['ISSUED', 'PARTIALLY_PAID', 'PAID', 'BAD_DEBT', 'VOID'])
    assert.equal(deletableDraft({ status, issuedAt: null }), false, status);
  const none = Object.fromEntries(draftBlockers.map((blocker) => [blocker, 0])) as Record<
    (typeof draftBlockers)[number],
    number
  >;
  assert.deepEqual(draftDeletionBlockers(none), []);
  const blocked = draftDeletionBlockers({ ...none, DEPOSITS: 1, FILES: 2 });
  assert.deepEqual(blocked, ['DEPOSITS', 'FILES']);
  assert.equal(
    draftDeletionRefusal(blocked),
    'This draft has deposits and files on its notes, which must be kept, so it cannot be deleted. Void it instead.',
  );
  assert.equal(
    draftDeletionRefusal(['PAYMENTS', 'REFUNDS', 'EMAILS']),
    'This draft has payments, refunds and emails, which must be kept, so it cannot be deleted. Void it instead.',
  );
  assert.equal(
    draftDeletionRefusal(['DELIVERIES']),
    'This draft has a delivery record, which must be kept, so it cannot be deleted. Void it instead.',
  );
});

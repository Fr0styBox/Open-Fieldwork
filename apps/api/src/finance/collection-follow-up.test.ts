import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canCloseFollowUp,
  closeFollowUpInput,
  hasCollectionFollowUp,
  reopenFollowUpInput,
} from './collection-follow-up';

// Closing collection follow-up is administrative and leaves the money alone.
const invoice = (status: string, totalCents = 10000, paidCents = 0) => ({ status, totalCents, paidCents });

test('only an issued or partly paid invoice with a balance has collection follow-up to close', () => {
  assert.equal(hasCollectionFollowUp(invoice('ISSUED')), true);
  assert.equal(hasCollectionFollowUp(invoice('PARTIALLY_PAID', 10000, 2500)), true);
  for (const settled of [
    invoice('DRAFT'),
    invoice('PAID', 10000, 10000),
    invoice('VOID'),
    invoice('BAD_DEBT'),
    invoice('ISSUED', 0, 0),
    invoice('ISSUED', 10000, 10000),
  ])
    assert.equal(hasCollectionFollowUp(settled), false, settled.status);
  assert.equal(canCloseFollowUp(invoice('ISSUED'), false), true);
  assert.equal(canCloseFollowUp(invoice('ISSUED'), true), false, 'one open closure at a time');
  assert.equal(canCloseFollowUp(invoice('PAID', 10000, 10000), false), false);
});

test('closing needs a reason of at most 500 characters; reopening may give one; nothing else is accepted', () => {
  assert.deepEqual(closeFollowUpInput.parse({ reason: '  Client disputes the visit  ' }), {
    reason: 'Client disputes the visit',
  });
  for (const invalid of [
    {},
    { reason: '   ' },
    { reason: 'x'.repeat(501) },
    { reason: 'Plan', paidCents: 100 },
    { reason: 'Plan', status: 'PAID' },
  ])
    assert.equal(closeFollowUpInput.safeParse(invalid).success, false, JSON.stringify(invalid).slice(0, 60));
  assert.deepEqual(reopenFollowUpInput.parse({}), {});
  assert.deepEqual(reopenFollowUpInput.parse({ reason: ' Plan missed ' }), { reason: 'Plan missed' });
  for (const invalid of [{ reason: '' }, { reason: 'x'.repeat(501) }, { writeOff: true }])
    assert.equal(reopenFollowUpInput.safeParse(invalid).success, false, JSON.stringify(invalid).slice(0, 60));
});

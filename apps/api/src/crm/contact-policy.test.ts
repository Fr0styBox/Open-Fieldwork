import test from 'node:test';
import assert from 'node:assert/strict';
import { BillingContact, billingRecipients, hasActiveWork, normalizeLabel } from './contact-policy';

const contact = (id: string, changes: Partial<BillingContact> = {}): BillingContact => ({
  id,
  name: id,
  email: `${id}@example.invalid`,
  active: true,
  isBillingContact: true,
  properties: [],
  ...changes,
});
test('billing recipients include primary and eligible billing contacts once per email', () => {
  const client = {
    name: 'Main',
    email: 'Shared@Example.invalid',
    contacts: [
      contact('duplicate', { email: 'shared@example.invalid' }),
      contact('billing'),
      contact('nonbilling', { isBillingContact: false }),
      contact('disabled', { active: false }),
      contact('invalid', { email: 'no-email' }),
    ],
  };
  assert.deepEqual(
    billingRecipients(client).map((item) => item.email),
    ['Shared@Example.invalid', 'billing@example.invalid'],
  );
});
test('property contact billing never leaks to another service location or propertyless work', () => {
  const client = {
    name: 'Main',
    email: null,
    contacts: [
      contact('global'),
      contact('site-a', {
        properties: [{ propertyId: 'a' }, { propertyId: 'c' }],
      }),
      contact('site-b', { properties: [{ propertyId: 'b' }] }),
    ],
  };
  assert.deepEqual(
    billingRecipients(client, 'a').map((item) => item.contactId),
    ['global', 'site-a'],
  );
  assert.deepEqual(
    billingRecipients(client).map((item) => item.contactId),
    ['global'],
  );
});
test('archive safety treats every active work category as a blocker', () => {
  const empty = { requests: 0, quotes: 0, jobs: 0, invoices: 0 };
  assert.equal(hasActiveWork(empty), false);
  for (const category of Object.keys(empty)) assert.equal(hasActiveWork({ ...empty, [category]: 1 }), true);
});
test('label identities normalize case, outer spaces and compatibility characters', () => {
  assert.equal(normalizeLabel('  ＧＯＯＧＬＥ '), normalizeLabel('Google'));
  assert.notEqual(normalizeLabel('North'), normalizeLabel('North east'));
});

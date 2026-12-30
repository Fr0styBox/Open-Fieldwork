import assert from 'node:assert/strict';
import test from 'node:test';
import { presentCommunication, recipientEmails, type CommunicationRow } from './client-communications';

test('Communication tab: recipients are read from addresses or {name, email} entries, once each', () => {
  assert.deepEqual(recipientEmails(['a@example.invalid', 'b@example.invalid', 'a@example.invalid']), [
    'a@example.invalid',
    'b@example.invalid',
  ]);
  assert.deepEqual(
    recipientEmails([
      { name: 'Main', email: 'a@example.invalid', source: 'PRIMARY' },
      { name: 'No address' },
      'c@example.invalid',
      null,
      4,
    ]),
    ['a@example.invalid', 'c@example.invalid'],
  );
  assert.deepEqual(
    [recipientEmails(null), recipientEmails({ email: 'a@example.invalid' }), recipientEmails('a@example.invalid')],
    [[], [], []],
  );
});

test('A communication carries its record, and its last error only while it is failed or unconfigured', () => {
  const row: CommunicationRow = {
    id: 'e1',
    type: 'invoice.send_requested',
    status: 'FAILED',
    attempts: 5,
    createdAt: new Date('2026-10-17T05:00:00Z'),
    processedAt: null,
    lastError: 'SMTP_REFUSED',
    kind: 'INVOICE',
    entityId: 'i1',
    number: 12,
    title: 'Gutters',
    subject: null,
    recipients: [{ name: 'Main', email: 'a@example.invalid' }],
  };
  const failed = presentCommunication(row);
  assert.deepEqual(
    [failed.error, failed.reference, failed.recipients],
    ['SMTP_REFUSED', { kind: 'INVOICE', id: 'i1', number: 12, title: 'Gutters' }, ['a@example.invalid']],
  );
  assert.equal(
    presentCommunication({ ...row, status: 'NEEDS_CONFIGURATION', lastError: 'MAIL_DISABLED' }).error,
    'MAIL_DISABLED',
  );
  assert.deepEqual(
    ['PENDING', 'PROCESSING', 'DELIVERED_LOCAL', 'CANCELED'].map(
      (status) => presentCommunication({ ...row, status }).error,
    ),
    [null, null, null, null],
  );
});

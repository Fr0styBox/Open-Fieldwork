import assert from 'node:assert/strict';
import test from 'node:test';
import {
  communicationCell,
  communicationStatus,
  communicationsReportQuery,
  communicationTypes,
} from './client-communications-report';

test('Client Communications Report: statuses, types, cells and filters', () => {
  assert.deepEqual(
    ['DELIVERED_LOCAL', 'PENDING', 'PROCESSING', 'FAILED', 'NEEDS_CONFIGURATION', 'CANCELED'].map(communicationStatus),
    ['Sent', 'Not sent', 'Not sent', 'Failed', 'Not sent: email is not set up', 'Cancelled'],
  );
  assert.deepEqual(
    [
      communicationTypes['quote.send_requested'],
      communicationTypes['client.statement_requested'],
      communicationTypes['appointment.reminder'],
    ],
    ['Quote', 'Account statement', 'Appointment reminder'],
  );
  assert.equal(
    communicationTypes['quote.reply_notification'],
    undefined,
    'staff notices are not client communications',
  );
  const row = {
    to: ['a@example.invalid', 'b@example.invalid'],
    requestedAt: '2026-10-17T10:00:00.000Z',
    sentDate: null,
    status: 'Not sent',
    type: 'Quote',
    subject: null,
  } as never;
  assert.deepEqual(
    ['to', 'requestedAt', 'sentDate', 'status', 'subject'].map((key) => communicationCell(row, key)),
    ['a@example.invalid, b@example.invalid', '2026-10-17T10:00:00.000Z', null, 'Not sent', null],
  );
  assert.deepEqual(communicationsReportQuery.parse({}), {});
  for (const query of [{ status: 'SENT' }, { from: '2026-02-30' }])
    assert.equal(communicationsReportQuery.safeParse(query).success, false, JSON.stringify(query));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PrismaService } from '../common/prisma';
import { copyAddresses, copyPayload } from './email-copy';

// Who gets the blind copy when an email is sent.
function fixture(user: { id: string; companyId: string; email: string; active: boolean } | null) {
  const asked: unknown[] = [];
  const db = {
    user: {
      findFirst: async (query: { where: { id: string; companyId: string; active: boolean } }) => {
        asked.push(query.where);
        return user &&
          user.id === query.where.id &&
          user.companyId === query.where.companyId &&
          user.active === query.where.active
          ? { email: user.email }
          : null;
      },
    },
  };
  return { db: db as unknown as PrismaService, asked };
}
const sender = { id: 'user-a', companyId: 'company-a', email: 'Asha@Example.invalid', active: true };
const event = (type: string, payload: Record<string, unknown>) => ({ companyId: 'company-a', type, payload });

test('the send records who asked for a copy, only when they did', () => {
  assert.deepEqual(copyPayload(true, 'user-a'), { copyToId: 'user-a' });
  assert.deepEqual(copyPayload(false, 'user-a'), {});
  assert.deepEqual(copyPayload(undefined, 'user-a'), {});
});

test('quote, invoice and job follow-up emails copy the active sender', async () => {
  for (const type of ['quote.send_requested', 'invoice.send_requested', 'job.follow_up']) {
    const { db } = fixture(sender);
    assert.deepEqual(
      await copyAddresses(db, event(type, { copyToId: 'user-a' }), ['client@example.invalid']),
      ['Asha@Example.invalid'],
      type,
    );
  }
});

test('no copy without a request, for other emails, for someone who left or another company, or when the sender already receives it', async () => {
  const { db, asked } = fixture(sender);
  assert.deepEqual(await copyAddresses(db, event('quote.send_requested', {}), ['client@example.invalid']), []);
  assert.deepEqual(
    await copyAddresses(db, event('reminder.send_requested', { copyToId: 'user-a' }), ['client@example.invalid']),
    [],
    'reminders are other messages',
  );
  assert.deepEqual(
    await copyAddresses(db, event('payment.receipt_requested', { copyToId: 'user-a' }), ['client@example.invalid']),
    [],
  );
  assert.equal(asked.length, 0, 'nobody is looked up for those');
  assert.deepEqual(
    await copyAddresses(
      fixture({ ...sender, active: false }).db,
      event('quote.send_requested', { copyToId: 'user-a' }),
      ['client@example.invalid'],
    ),
    [],
  );
  assert.deepEqual(
    await copyAddresses(
      fixture({ ...sender, companyId: 'company-b' }).db,
      event('quote.send_requested', { copyToId: 'user-a' }),
      ['client@example.invalid'],
    ),
    [],
  );
  assert.deepEqual(
    await copyAddresses(db, event('quote.send_requested', { copyToId: 'user-a' }), ['asha@example.invalid']),
    [],
    'already a recipient, ignoring case',
  );
  assert.deepEqual(
    await copyAddresses(db, event('quote.send_requested', { copyToId: 7 }), ['client@example.invalid']),
    [],
  );
});

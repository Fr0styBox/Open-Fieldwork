import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PrismaService } from '../common/prisma';
import { copiedTypes, keepSentCopy, presentCopy, sentCopy, withoutLinkCodes } from './sent-copies';

// The copy kept of a client email as sent.
const token = 'aB3_dE6-gH9iJ2kL5mN8oP1qR4sT7uV0wX3yZ6aB9cD';

test('link codes are removed from the copy; ordinary links and record ids stay', () => {
  assert.equal(
    withoutLinkCodes(`Open your client hub: http://localhost:3100/portal#token=${token}\nThanks`),
    'Open your client hub: http://localhost:3100/portal#token=[link code removed]\nThanks',
  );
  assert.equal(
    withoutLinkCodes(`Choose a score from 0 to 10: https://app.example.invalid/feedback/${token}`),
    'Choose a score from 0 to 10: https://app.example.invalid/feedback/[link code removed]',
  );
  assert.equal(
    withoutLinkCodes('See https://example.invalid/quotes/cmvdwp6nc0007mbu058yxhr3g for details'),
    'See https://example.invalid/quotes/cmvdwp6nc0007mbu058yxhr3g for details',
  );
  assert.equal(withoutLinkCodes(`A code outside a link stays: ${token}`), `A code outside a link stays: ${token}`);
});

test('the copy keeps the subject, message, recipients, blind copy and file names within the stored limits', () => {
  const copy = sentCopy(
    { id: 'event-a', companyId: 'company-a' },
    {
      to: ['mira@example.invalid'],
      subject: 'Quote #4',
      text: 'Hi Mira',
      attachments: [{ filename: 'plan.pdf', content: Buffer.alloc(1200), contentType: 'application/pdf' }],
    },
    ['office@example.invalid'],
  );
  assert.deepEqual(copy, {
    outboxId: 'event-a',
    companyId: 'company-a',
    subject: 'Quote #4',
    body: 'Hi Mira',
    recipients: ['mira@example.invalid'],
    copies: ['office@example.invalid'],
    attachments: [{ fileName: 'plan.pdf', contentType: 'application/pdf', size: 1200 }],
  });
  const long = sentCopy(
    { id: 'e', companyId: 'c' },
    { to: ['a@example.invalid'], subject: 'S'.repeat(400), text: 'x'.repeat(25000) },
    [],
  );
  assert.deepEqual([long.subject.length, long.body.length, long.attachments], [300, 20000, []]);
  assert.equal(
    sentCopy({ id: 'e', companyId: 'c' }, { to: ['a@example.invalid'], subject: '', text: '' }, []).subject,
    '(no subject)',
  );
});

test('copies are kept of client emails only, once', async () => {
  const written: unknown[] = [];
  const db = {
    sentEmail: {
      createMany: async (input: { data: unknown[]; skipDuplicates: boolean }) => {
        assert.equal(input.skipDuplicates, true);
        written.push(...input.data);
        return { count: 1 };
      },
    },
  } as unknown as PrismaService;
  const message = { to: ['mira@example.invalid'], subject: 'Receipt', text: 'Thanks' };
  assert.equal(
    await keepSentCopy(db, { id: 'e1', companyId: 'c', type: 'payment.receipt_requested' }, message, []),
    true,
  );
  assert.equal(
    await keepSentCopy(db, { id: 'e2', companyId: 'c', type: 'quote.reply_notification' }, message, []),
    false,
    'a staff notice',
  );
  assert.equal(await keepSentCopy(db, { id: 'e3', companyId: 'c', type: 'team.reminder' }, message, []), false);
  assert.equal(
    await keepSentCopy(db, { id: 'e4', companyId: 'c', type: 'job.follow_up' }, { ...message, to: [] }, []),
    false,
    'nobody it went to',
  );
  assert.equal(written.length, 1);
  assert.ok(copiedTypes.has('job.follow_up') && !copiedTypes.has('request.form_submitted'));
});

test('a kept copy reads back as stored, ignoring malformed entries', () => {
  const sentAt = new Date('2026-10-18T10:00:00Z');
  assert.deepEqual(
    presentCopy({
      subject: 'S',
      body: 'B',
      recipients: ['a@example.invalid', 3],
      copies: 'x',
      attachments: [{ fileName: 'f.png', contentType: 'image/png', size: 68 }],
      sentAt,
    }),
    {
      subject: 'S',
      body: 'B',
      sentAt,
      recipients: ['a@example.invalid'],
      copies: [],
      attachments: [{ fileName: 'f.png', contentType: 'image/png', size: 68 }],
    },
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { averageScore } from './job-follow-ups-report';
import {
  DEFAULT_FOLLOW_UP_QUESTION,
  followUpAnswerInput,
  followUpBlocked,
  followUpLink,
  followUpRecipients,
  followUpSendInput,
  followUpSettingsInput,
  followUpTokenHash,
  surveyLines,
  validFollowUpToken,
} from './job-follow-up-policy';

// The rules are in docs/features/job-follow-ups.md.
const contact = (
  email: string | null,
  extra: Partial<{ active: boolean; jobFollowUpsEnabled: boolean; properties: { propertyId: string }[] }> = {},
) => ({ email, active: true, jobFollowUpsEnabled: true, properties: [], ...extra });

test("a follow-up goes to the client and the active contacts covering the job's property, unless they opted out", () => {
  const client = {
    email: 'client@example.invalid',
    jobFollowUpsEnabled: true,
    contacts: [
      contact('site@example.invalid', { properties: [{ propertyId: 'home' }] }),
      contact('other-site@example.invalid', { properties: [{ propertyId: 'shop' }] }),
      contact('general@example.invalid'),
      contact('CLIENT@example.invalid'),
      contact('gone@example.invalid', { active: false }),
      contact('quiet@example.invalid', { jobFollowUpsEnabled: false }),
      contact(null),
    ],
  };
  assert.deepEqual(
    followUpRecipients(client, 'home'),
    ['client@example.invalid', 'site@example.invalid', 'general@example.invalid'],
    'one address once, case-insensitively',
  );
  assert.deepEqual(followUpRecipients({ ...client, jobFollowUpsEnabled: false }, 'shop'), [
    'other-site@example.invalid',
    'general@example.invalid',
    'CLIENT@example.invalid',
  ]);
  assert.equal(
    followUpBlocked({ email: 'client@example.invalid', jobFollowUpsEnabled: false }, []),
    'This client turned job follow-ups off.',
  );
  assert.equal(
    followUpBlocked({ email: null, jobFollowUpsEnabled: true }, []),
    'This client has no email address that can receive job follow-ups.',
  );
  assert.equal(followUpBlocked({ email: null, jobFollowUpsEnabled: true }, ['site@example.invalid']), null);
});

test('settings, a send and an answer take only what the contract describes', () => {
  assert.equal(DEFAULT_FOLLOW_UP_QUESTION, 'How likely are you to recommend us to a friend or colleague?');
  assert.equal(followUpSettingsInput.safeParse({ auto: true }).success, true);
  for (const bad of [
    {},
    { question: ' ' },
    { question: 'Two\nlines' },
    { question: 'x'.repeat(201) },
    { auto: 'yes' },
    { other: true },
  ])
    assert.equal(followUpSettingsInput.safeParse(bad).success, false, JSON.stringify(bad));
  assert.equal(followUpSendInput.safeParse({ survey: false }).success, true);
  for (const bad of [
    {},
    { survey: true, message: { subject: 'Two\nlines', body: 'x' } },
    { survey: true, cc: 'x@example.invalid' },
  ])
    assert.equal(followUpSendInput.safeParse(bad).success, false, JSON.stringify(bad));
  assert.deepEqual(
    [followUpAnswerInput.parse({ score: 0 }).score, followUpAnswerInput.parse({ score: 0 }).comment],
    [0, undefined],
  );
  assert.deepEqual(followUpAnswerInput.parse({ score: 10, comment: '  Great crew  ' }), {
    score: 10,
    comment: 'Great crew',
  });
  assert.equal(
    followUpAnswerInput.parse({ score: 7, comment: '   ' }).comment,
    undefined,
    'a blank comment is no comment',
  );
  for (const bad of [
    { score: 11 },
    { score: -1 },
    { score: 7.5 },
    { score: '7' },
    { score: 7, comment: 'x'.repeat(2001) },
    {},
  ])
    assert.equal(followUpAnswerInput.safeParse(bad).success, false, JSON.stringify(bad));
});

test('the answer link: a 43-character token in the email, its SHA-256 hash kept, valid for 60 days', () => {
  const now = new Date('2026-10-18T10:00:00Z');
  const link = followUpLink(now);
  assert.equal(validFollowUpToken(link.token), true);
  assert.equal(link.tokenHash, followUpTokenHash(link.token));
  assert.match(link.tokenHash, /^[0-9a-f]{64}$/);
  assert.equal(link.expiresAt.toISOString(), '2026-12-17T10:00:00.000Z');
  assert.notEqual(followUpLink(now).token, link.token);
  for (const bad of ['', 'short', `${link.token}=`, link.token.slice(1), 42, null])
    assert.equal(validFollowUpToken(bad), false, String(bad));
  assert.deepEqual(surveyLines('How did we do?', 'http://localhost:3100/feedback/abc'), [
    'How did we do?',
    'Choose a score from 0 to 10: http://localhost:3100/feedback/abc',
  ]);
});

test("Reporting: the report's average score is to one decimal, none without answers", () => {
  assert.equal(averageScore([]), null);
  assert.equal(averageScore([9]), 9);
  assert.equal(averageScore([9, 8, 10]), 9);
  assert.equal(averageScore([7, 8, 8]), 7.7);
  assert.equal(averageScore([0, 10]), 5);
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  newResetToken,
  passwordProblem,
  RESET_LINK_MINUTES,
  RESETS_PER_HOUR,
  resetEmailText,
  resetLink,
  resetTargetProblem,
  resetTokenHash,
  validResetToken,
} from './password-reset-policy';

// Staff password reset rules.
test('a reset token is 256 random bits; only its SHA-256 hash is kept; the link carries it in the fragment', () => {
  const first = newResetToken(),
    second = newResetToken();
  assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first.token, second.token);
  assert.equal(first.hash, createHash('sha256').update(first.token).digest('hex'));
  assert.equal(resetTokenHash(first.token), first.hash);
  assert.deepEqual(
    [validResetToken(first.token), validResetToken(first.hash), validResetToken('short'), validResetToken(42)],
    [true, false, false, false],
  );
  assert.equal(
    resetLink('https://app.example.invalid/', 'abc'),
    'https://app.example.invalid/reset-password#token=abc',
  );
  assert.deepEqual([RESET_LINK_MINUTES, RESETS_PER_HOUR], [60, 3]);
});

test('a new password has 12 to 200 characters and is not the email address', () => {
  assert.equal(passwordProblem('short-pass', 'a@example.invalid'), 'Use at least 12 characters.');
  assert.equal(passwordProblem('x'.repeat(201), 'a@example.invalid'), 'Use at most 200 characters.');
  assert.equal(
    passwordProblem(' Staff@Example.invalid ', 'staff@example.invalid'),
    'Do not use your email address as your password.',
  );
  assert.equal(passwordProblem('correct horse battery', 'staff@example.invalid'), null);
});

test('an administrator sends links only to active members of their company with the same or a lower role, never to themselves', () => {
  const admin = { id: 'admin', role: 'ADMIN', companyId: 'co' };
  const member = (role: string, extra = {}) => ({ id: `m-${role}`, role, companyId: 'co', active: true, ...extra });
  assert.equal(resetTargetProblem(admin, member('FIELD')), null);
  assert.equal(resetTargetProblem(admin, member('OFFICE')), null);
  assert.equal(resetTargetProblem(admin, member('ADMIN')), null);
  assert.equal(resetTargetProblem({ ...admin, role: 'OFFICE' }, member('FIELD')), 'Administrator access required');
  assert.equal(resetTargetProblem(admin, null), 'Team member not found');
  assert.equal(resetTargetProblem(admin, member('FIELD', { companyId: 'other' })), 'Team member not found');
  assert.match(resetTargetProblem(admin, { ...member('ADMIN'), id: 'admin' })!, /Forgot password/);
  assert.equal(resetTargetProblem(admin, member('FIELD', { active: false })), 'This team member is inactive');
  assert.match(resetTargetProblem(admin, member('OWNER'))!, /higher role/, 'an unknown, higher role is refused');
});

test('the email names who sent it, holds the link and never a password', () => {
  const base = {
    name: 'Asha',
    companyName: 'Greenway Services',
    link: 'https://app.example.invalid/reset-password#token=abc',
    expiresAt: new Date('2026-10-19T10:00:00Z'),
  };
  const self = resetEmailText({ ...base, sentBy: null });
  assert.match(self, /Someone asked to reset the password of your Greenway Services account/);
  assert.match(self, /reset-password#token=abc/);
  assert.match(self, /until 2026-10-19 10:00 UTC/);
  assert.match(self, /authenticator app, it is still asked for/);
  assert.match(
    resetEmailText({ ...base, sentBy: 'Ravi' }),
    /Ravi, an administrator of Greenway Services, sent you a link/,
  );
  assert.ok(!/password:/i.test(self.replace('Choose a new password:', '')), 'no password value');
});

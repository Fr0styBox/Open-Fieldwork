import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  base32Decode,
  base32Encode,
  looksLikeRecoveryCode,
  matchTotp,
  mfaKey,
  newRecoveryCodes,
  newTotpSecret,
  normalizeRecoveryCode,
  openSecret,
  otpauthUrl,
  recoveryCodeHash,
  sealSecret,
  totpCode,
  totpStep,
} from './mfa-policy';

// authenticator-app MFA.
const rfcSecret = base32Encode(Buffer.from('12345678901234567890'));

test('TOTP follows RFC 6238 (SHA-1 test vectors, 6 digits)', () => {
  assert.equal(rfcSecret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode(rfcSecret).toString(), '12345678901234567890');
  for (const [seconds, code] of [
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ] as const) {
    assert.equal(totpCode(rfcSecret, totpStep(new Date(seconds * 1000))), code, String(seconds));
  }
  assert.match(newTotpSecret(), /^[A-Z2-7]{32}$/);
  assert.throws(() => base32Decode('not base32!'));
});

test('a code matches within one step of drift, never twice, and only as six digits', () => {
  const now = new Date(1_111_111_109_000),
    step = totpStep(now);
  assert.equal(matchTotp(rfcSecret, '081804', now), step);
  assert.equal(matchTotp(rfcSecret, ' 081 804 ', now), step, 'spaces are ignored');
  assert.equal(matchTotp(rfcSecret, totpCode(rfcSecret, step - 1), now), step - 1, 'the previous step (clock drift)');
  assert.equal(matchTotp(rfcSecret, totpCode(rfcSecret, step + 1), now), step + 1, 'the next step');
  assert.equal(matchTotp(rfcSecret, totpCode(rfcSecret, step - 2), now), null, 'two steps away');
  assert.equal(matchTotp(rfcSecret, '081804', now, step), null, 'a used step is refused (replay)');
  assert.equal(matchTotp(rfcSecret, totpCode(rfcSecret, step - 1), now, step), null, 'and so is an earlier one');
  for (const code of ['', '12345', '1234567', 'abcdef']) assert.equal(matchTotp(rfcSecret, code, now), null, code);
  assert.equal(
    otpauthUrl('Greenway Services', 'asha@example.invalid', rfcSecret),
    'otpauth://totp/Greenway%20Services:asha%40example.invalid?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Greenway%20Services&algorithm=SHA1&digits=6&period=30',
  );
});

test('the secret is sealed with AES-256-GCM for one person; the key must be 32 bytes in base64', () => {
  const key = randomBytes(32);
  assert.equal(mfaKey(key.toString('base64'))!.equals(key), true);
  assert.equal(mfaKey(undefined), null);
  assert.equal(mfaKey(' '), null);
  for (const bad of ['short', randomBytes(16).toString('base64'), '!!!!'])
    assert.throws(() => mfaKey(bad), /MFA_ENCRYPTION_KEY must be 32 bytes in base64/);
  const sealed = sealSecret(rfcSecret, key, 'user-a');
  assert.match(sealed, /^v1:[^:]+:[^:]+:[^:]+$/);
  assert.ok(!sealed.includes(rfcSecret));
  assert.equal(openSecret(sealed, key, 'user-a'), rfcSecret);
  assert.throws(() => openSecret(sealed, key, 'user-b'), 'moved to another person');
  assert.throws(() => openSecret(sealed, randomBytes(32), 'user-a'), 'another key');
  assert.notEqual(sealSecret(rfcSecret, key, 'user-a'), sealed, 'a fresh IV every time');
});

test('recovery codes are ten random single-use codes, matched without case, spaces or dashes', () => {
  const codes = newRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) assert.match(code, /^[a-z2-7]{5}-[a-z2-7]{5}$/);
  assert.equal(normalizeRecoveryCode(' AbCdE-fGhIj '), 'abcdefghij');
  assert.equal(recoveryCodeHash('abcde-fghij'), recoveryCodeHash('ABCDE FGHIJ'));
  assert.match(recoveryCodeHash('abcde-fghij'), /^[0-9a-f]{64}$/);
  assert.deepEqual(
    [looksLikeRecoveryCode('abcde-fghij'), looksLikeRecoveryCode('123456'), looksLikeRecoveryCode('abcde-fghi')],
    [true, false, false],
  );
});

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Optional authenticator-app MFA. RFC 6238 TOTP (HMAC-SHA1, 30-second steps, 6 digits) with one step of clock drift
 * either way and no step used twice; the secret is sealed with AES-256-GCM under MFA_ENCRYPTION_KEY; recovery codes
 * are random, single-use and stored as hashes.
 */
export const TOTP_STEP_SECONDS = 30,
  TOTP_DIGITS = 6,
  TOTP_DRIFT_STEPS = 1;
/** An enrollment must be confirmed within ten minutes; a sign-in code step lasts five minutes and five tries. */
export const MFA_SETUP_MINUTES = 10,
  MFA_CHALLENGE_MINUTES = 5,
  MFA_CHALLENGE_ATTEMPTS = 5;
/** Wrong codes a person may give across all their sign-in steps in the window before the code step pauses. */
export const MFA_FAILURES_PER_WINDOW = 10,
  MFA_FAILURE_WINDOW_MINUTES = 15;
export const RECOVERY_CODE_COUNT = 10;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(bytes: Buffer) {
  let bits = 0,
    value = 0,
    out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(text: string) {
  const clean = text.replace(/[\s=-]/g, '').toUpperCase();
  if (!/^[A-Z2-7]+$/.test(clean)) throw new Error('Invalid base32');
  let bits = 0,
    value = 0;
  const out: number[] = [];
  for (const char of clean) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new 160-bit secret, as authenticator apps expect it (base32). */
export const newTotpSecret = () => base32Encode(randomBytes(20));
export const totpStep = (now: Date) => Math.floor(now.getTime() / 1000 / TOTP_STEP_SECONDS);

/** The code for one time step. */
export function totpCode(secret: string, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const binary = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/**
 * The time step a code matches, within one step of drift, or null. A step at or before `lastUsedStep` never matches,
 * so a code (or an earlier one) is never accepted twice.
 */
export function matchTotp(secret: string, code: string, now: Date, lastUsedStep: number | null = null) {
  const digits = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(digits)) return null;
  const current = totpStep(now);
  for (let step = current - TOTP_DRIFT_STEPS; step <= current + TOTP_DRIFT_STEPS; step++) {
    if (lastUsedStep !== null && step <= lastUsedStep) continue;
    if (timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(digits))) return step;
  }
  return null;
}

/** The link an authenticator app opens (or a QR code would carry). */
export const otpauthUrl = (issuer: string, account: string, secret: string) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;

/**
 * MFA_ENCRYPTION_KEY: 32 random bytes in base64 (for example `openssl rand -base64 32`). Unset turns enrollment off; a
 * wrong value is a configuration error. The key must stay the same for as long as anyone has MFA on.
 */
export function mfaKey(value = process.env.MFA_ENCRYPTION_KEY) {
  const setting = value?.trim();
  if (!setting) return null;
  const key = Buffer.from(setting, 'base64');
  if (key.length !== 32 || key.toString('base64').replace(/=+$/, '') !== setting.replace(/=+$/, ''))
    throw Object.assign(new Error('MFA_ENCRYPTION_KEY must be 32 bytes in base64'), { name: 'MfaConfigurationError' });
  return key;
}

/** Seals a secret for one person: the person's id is authenticated data, so a sealed secret cannot be moved to another. */
export function sealSecret(secret: string, key: Buffer, userId: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(userId));
  const sealed = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${sealed.toString('base64')}`;
}
export function openSecret(sealed: string, key: Buffer, userId: string) {
  const [version, iv, tag, data] = sealed.split(':');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Unsupported sealed secret');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

/** A recovery code as typed: case, spaces and dashes do not matter. */
export const normalizeRecoveryCode = (code: string) => code.replace(/[\s-]/g, '').toLowerCase();
export const recoveryCodeHash = (code: string) =>
  createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');
/** Ten codes of ten base32 characters (50 bits each), shown once as xxxxx-xxxxx. */
export function newRecoveryCodes(count = RECOVERY_CODE_COUNT) {
  return Array.from({ length: count }, () => {
    const raw = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}
export const looksLikeRecoveryCode = (code: string) => /^[a-z2-7]{10}$/.test(normalizeRecoveryCode(code));

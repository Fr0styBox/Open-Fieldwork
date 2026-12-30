/**
 * Optional two-step sign-in with an authenticator app. The API checks every code; these helpers only shape what the
 * screens show.
 */
export type MfaStatus = { enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number; available: boolean };
export type MfaSetup = { secret: string; otpauthUrl: string; expiresAt: string };
/** What POST /auth/login answers when the password was right and two-step sign-in is on. */
export type MfaChallenge = { mfaRequired: true; challenge: string; expiresInSeconds: number };

export const isMfaChallenge = (value: unknown): value is MfaChallenge =>
  !!value &&
  typeof value === 'object' &&
  (value as { mfaRequired?: unknown }).mfaRequired === true &&
  typeof (value as { challenge?: unknown }).challenge === 'string';

/** The key in groups of four, easier to type into an app by hand. */
export const groupedSecret = (secret: string) => secret.replace(/(.{4})(?=.)/g, '$1 ');

/** Quick check before sending: six digits from the app, or a recovery code when `recovery` is chosen. */
export function codeProblem(code: string, recovery = false) {
  const clean = code.replace(/[\s-]/g, '');
  if (recovery)
    return /^[a-z2-7]{10}$/i.test(clean) ? null : 'A recovery code has ten letters and numbers, like abcde-fghij.';
  return /^\d{6}$/.test(clean) ? null : 'Enter the 6-digit code from your authenticator app.';
}

/** The recovery codes as one block to copy or print. */
export const recoveryCodesText = (codes: string[], companyName: string, email: string) =>
  [
    `Open Fieldwork recovery codes for ${email} (${companyName})`,
    'Each code works once if you cannot use your authenticator app.',
    '',
    ...codes,
  ].join('\n');

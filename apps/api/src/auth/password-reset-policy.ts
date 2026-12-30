import { createHash, randomBytes } from 'node:crypto';

/**
 * Staff password reset. A person asks for a link from the sign-in page, or an administrator sends one from the team;
 * the link works once, for an hour, and only the hash of its token is stored.
 */
export const RESET_LINK_MINUTES = 60;
/** Reset emails per person in an hour, whoever asked; further requests get the same answer and send nothing. */
export const RESETS_PER_HOUR = 3;
/** Requests and link checks from one sender in ten minutes. */
export const RESET_SENDER_WINDOW_MS = 10 * 60_000,
  RESET_REQUESTS_PER_SENDER = 10,
  RESET_CHECKS_PER_SENDER = 30;

export const resetTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
/** A 256-bit token for the emailed link, and the hash the database keeps. */
export function newResetToken() {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: resetTokenHash(token) };
}
/** A token as the web page sends it back (base64url, 43 characters). */
export const validResetToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

/** The link in the email. The token travels in the fragment, so it never reaches a server log or a Referer header. */
export const resetLink = (webOrigin: string, token: string) =>
  `${webOrigin.replace(/\/$/, '')}/reset-password#token=${token}`;

/** The same answer whether or not the address belongs to an active staff member. */
export const RESET_REQUEST_REPLY =
  'If this email address belongs to an active Open Fieldwork user, a password reset link is on its way. It works once, for one hour. If it does not arrive in a few minutes, check your spam folder.';

/** Why a new password is refused, or null. The same length rule as when an administrator adds a team member. */
export function passwordProblem(password: string, email: string) {
  if (password.length < 12) return 'Use at least 12 characters.';
  if (password.length > 200) return 'Use at most 200 characters.';
  if (password.trim().toLowerCase() === email.trim().toLowerCase())
    return 'Do not use your email address as your password.';
  return null;
}

const rank: Record<string, number> = { FIELD: 0, OFFICE: 1, ADMIN: 2 };
/**
 * Whether an administrator may send a reset link to this person: an active member of the same company, not themselves
 * (they use the sign-in page), and never someone with a higher role.
 */
export function resetTargetProblem(
  actor: { id: string; role: string; companyId: string },
  target: { id: string; role: string; companyId: string; active: boolean } | null,
) {
  if (actor.role !== 'ADMIN') return 'Administrator access required';
  if (!target || target.companyId !== actor.companyId) return 'Team member not found';
  if (target.id === actor.id) return 'Use Forgot password on the sign-in page to reset your own password';
  if (!target.active) return 'This team member is inactive';
  if ((rank[target.role] ?? 3) > (rank[actor.role] ?? -1))
    return 'You cannot reset the password of someone with a higher role';
  return null;
}

/** The reset email. A link an administrator sent says so; the email never contains a password. */
export function resetEmailText(input: {
  name: string;
  companyName: string;
  link: string;
  expiresAt: Date;
  sentBy: string | null;
}) {
  return [
    `Hi ${input.name},`,
    '',
    input.sentBy
      ? `${input.sentBy}, an administrator of ${input.companyName}, sent you a link to choose a new Open Fieldwork password.`
      : `Someone asked to reset the password of your ${input.companyName} account on Open Fieldwork.`,
    '',
    `Choose a new password: ${input.link}`,
    '',
    `The link works once, until ${input.expiresAt.toISOString().replace('T', ' ').slice(0, 16)} UTC. Choosing a new password signs you out everywhere. If you use an authenticator app, it is still asked for when you sign in.`,
    '',
    input.sentBy
      ? 'If you did not expect this, tell your administrator.'
      : 'If you did not ask for this, you can ignore this email; your password stays the same.',
  ].join('\n');
}

/**
 * Staff password reset in the web app. The API decides everything; these helpers only read the link and give quick
 * feedback before sending.
 */

/** The token from a reset link's fragment (`#token=…`), or null. It is never sent to the server in a URL. */
export function resetTokenFrom(hash: string) {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

/** Quick checks of a new password and its confirmation; the API applies the same rules. */
export function newPasswordProblem(password: string, confirm: string) {
  if (password.length < 12) return 'Use at least 12 characters.';
  if (password.length > 200) return 'Use at most 200 characters.';
  if (password !== confirm) return 'The two passwords do not match.';
  return null;
}

const rank: Record<string, number> = { FIELD: 0, OFFICE: 1, ADMIN: 2 };
/** Whether an administrator sees "Send password reset link" for this team member (the API checks again). */
export function canSendReset(
  viewer: { id: string; role: string },
  member: { id: string; role: string; active?: boolean },
) {
  return (
    viewer.role === 'ADMIN' &&
    member.id !== viewer.id &&
    member.active !== false &&
    (rank[member.role] ?? 3) <= rank[viewer.role]
  );
}

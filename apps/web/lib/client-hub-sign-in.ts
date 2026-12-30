/**
 * The company's public client hub sign-in page and the prompt shown for an expired portal link.
 * See docs/features/client-hub-sign-in.md.
 */
export type SignInPage = { companyName: string; hasLogo: boolean; brandColor: string | null };

export const signInPath = (key: string) => `/client-hub/${encodeURIComponent(key)}`;

/** The sign-in page key that the refusal of an expired or replaced portal link carries; an unknown link has none. */
export function expiredLinkKey(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const { status, body } = error as { status?: unknown; body?: unknown };
  if (status !== 401 || !body || typeof body !== 'object') return null;
  const { code, signIn } = body as { code?: unknown; signIn?: unknown };
  return code === 'PORTAL_LINK_EXPIRED' && typeof signIn === 'string' && /^[0-9a-f]{32}$/.test(signIn) ? signIn : null;
}

/** A quick check before sending; the API decides. */
export function emailProblem(value: string) {
  const email = value.trim();
  if (!email) return 'Enter your email address.';
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Enter a valid email address.';
  return '';
}

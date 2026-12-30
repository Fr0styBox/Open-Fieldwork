'use client';

import { useResource } from '@/lib/hooks';

type Me = { email?: string } | { user?: { email?: string } };
const emailOf = (me: Me | null) =>
  (me && 'user' in me ? me.user?.email : me && 'email' in me ? me.email : undefined) ?? null;

/**
 * "Send me a copy", a blind copy of this email to the person sending it, at their address when it goes out. Not for
 * reminders or follow-ups of the email.
 */
export function SendCopyCheckbox({
  checked,
  onChange,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const email = emailOf(useResource<Me>('auth/me').data);
  return (
    <label className="inline-checkbox send-copy">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      Send me a copy{email && <small className="muted">A blind copy to {email}</small>}
    </label>
  );
}

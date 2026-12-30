'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { KeyRound, Mail } from 'lucide-react';
import { save, type User } from '@/lib/api';
import { emailProblem } from '@/lib/client-hub-sign-in';
import { canSendReset, newPasswordProblem, resetTokenFrom } from '@/lib/password-reset';
import { Button, Empty, ErrorMessage, Field, Loading, Modal } from './ui';

/** /forgot-password, where a staff member asks for a reset link. The answer never says whether the address is known. */
export function ForgotPassword() {
  const [email, setEmail] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [sent, setSent] = useState('');
  async function submit() {
    const problem = emailProblem(email);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      setSent((await save<{ message: string }>('auth/password-reset', { email: email.trim() })).message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Your request could not be sent. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const header = (
    <header>
      <small>Open Fieldwork</small>
      <h1>Reset your password</h1>
    </header>
  );
  if (sent)
    return (
      <div className="public-form-shell">
        <div className="card public-form account-reset" role="status">
          {header}
          <div className="success-box">
            <Mail size={17} />
            <span>{sent}</span>
          </div>
          <p className="muted">Open the link in the email to choose a new password. You can close this page.</p>
          <Link className="button secondary" href="/">
            Back to sign in
          </Link>
        </div>
      </div>
    );
  return (
    <div className="public-form-shell">
      <form
        className="card public-form account-reset"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {header}
        <p>
          Enter the email address you sign in with. If it belongs to an active account, we will email you a link to
          choose a new password.
        </p>
        <Field label="Email address">
          <input
            type="email"
            autoComplete="username"
            inputMode="email"
            maxLength={320}
            value={email}
            disabled={busy}
            onChange={(event) => {
              setEmail(event.target.value);
              setError('');
            }}
          />
        </Field>
        {error && <ErrorMessage message={error} />}
        <Button type="submit" disabled={busy}>
          <Mail size={15} />
          {busy ? 'Sending…' : 'Email me a reset link'}
        </Button>
        <Link className="account-reset-back" href="/">
          Back to sign in
        </Link>
      </form>
    </div>
  );
}

/** /reset-password#token=…, where the link from the email lets the person choose a new password. */
export function ResetPassword() {
  // valid: null while checking, 'error' when the check itself failed (the link may still work).
  const [token, setToken] = useState<string | null | undefined>(undefined),
    [valid, setValid] = useState<boolean | 'error' | null>(null),
    [attempt, setAttempt] = useState(0);
  const [password, setPassword] = useState(''),
    [confirm, setConfirm] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [done, setDone] = useState(false);
  // Read once: the address bar is cleared right after, and React may run this effect twice in development.
  const read = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (read.current === undefined) {
      read.current = resetTokenFrom(window.location.hash);
      // The token leaves the address bar and the history at once.
      if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
    }
    const found = read.current;
    setToken(found);
    if (!found) {
      setValid(false);
      return;
    }
    setValid(null);
    save<{ valid: boolean }>('auth/password-reset/check', { token: found })
      .then((result) => setValid(result.valid))
      .catch(() => setValid('error'));
  }, [attempt]);
  async function submit() {
    const problem = newPasswordProblem(password, confirm);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save('auth/password-reset/complete', { token, password });
      setDone(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Your password could not be changed. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const header = (
    <header>
      <small>Open Fieldwork</small>
      <h1>Choose a new password</h1>
    </header>
  );
  if (token === undefined || valid === null)
    return (
      <div className="public-form-shell">
        <Loading />
      </div>
    );
  if (done)
    return (
      <div className="public-form-shell">
        <div className="card public-form account-reset" role="status">
          {header}
          <div className="success-box">
            <KeyRound size={17} />
            <span>Your password is changed, and you are signed out everywhere.</span>
          </div>
          <Link className="button primary" href="/">
            Sign in with your new password
          </Link>
        </div>
      </div>
    );
  if (valid === 'error')
    return (
      <div className="public-form-shell">
        <div className="card public-form account-reset">
          {header}
          <ErrorMessage message="The link could not be checked. Check your connection and try again." />
          <Button type="button" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </Button>
        </div>
      </div>
    );
  if (!valid)
    return (
      <div className="public-form-shell">
        <div className="card public-form account-reset">
          {header}
          <Empty
            title="This link no longer works"
            text="Reset links work once, for one hour, and a newer link replaces an older one."
          />
          <Link className="button primary" href="/forgot-password">
            Ask for a new link
          </Link>
        </div>
      </div>
    );
  return (
    <div className="public-form-shell">
      <form
        className="card public-form account-reset"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {header}
        <p>
          Use at least 12 characters. Choosing a new password signs you out on every device; if you use an authenticator
          app, it is still asked for.
        </p>
        <Field label="New password">
          <input
            type="password"
            autoComplete="new-password"
            maxLength={200}
            value={password}
            disabled={busy}
            onChange={(event) => {
              setPassword(event.target.value);
              setError('');
            }}
          />
        </Field>
        <Field label="Confirm new password">
          <input
            type="password"
            autoComplete="new-password"
            maxLength={200}
            value={confirm}
            disabled={busy}
            onChange={(event) => {
              setConfirm(event.target.value);
              setError('');
            }}
          />
        </Field>
        {error && <ErrorMessage message={error} />}
        <Button type="submit" disabled={busy}>
          <KeyRound size={15} />
          {busy ? 'Saving…' : 'Set new password'}
        </Button>
      </form>
    </div>
  );
}

/** Team → Send password reset link, confirmed with the administrator's own password. */
export function PasswordResetButton({
  viewer,
  member,
  notify,
}: {
  viewer: User;
  member: User;
  notify: (message: string) => void;
}) {
  const [open, setOpen] = useState(false),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  if (!canSendReset(viewer, member)) return null;
  const close = () => {
    setOpen(false);
    setPassword('');
    setError('');
  };
  async function send() {
    if (!password) {
      setError('Enter your own password to confirm.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await save<{ to: string }>(`users/${member.id}/password-reset`, { currentPassword: password });
      close();
      notify(`A password reset link was sent to ${result.to}.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The link could not be sent.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        <KeyRound size={14} />
        Reset password
      </Button>
      {open && (
        <Modal title="Send a password reset link" subtitle={member.name} onClose={close}>
          <form
            className="form-fields"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <p className="confirm-copy">
              {member.name} gets an email at {member.email} with a link to choose a new password. You never see or set
              their password, and their current password keeps working until they use the link. If they use an
              authenticator app, it stays on.
            </p>
            <Field label="Your password" hint="Confirms that you are sending it.">
              <input
                type="password"
                autoComplete="current-password"
                maxLength={200}
                value={password}
                disabled={busy}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError('');
                }}
              />
            </Field>
            {error && <ErrorMessage message={error} />}
            <footer className="form-footer">
              <Button variant="secondary" type="button" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" busy={busy}>
                <Mail size={15} />
                Send reset link
              </Button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}

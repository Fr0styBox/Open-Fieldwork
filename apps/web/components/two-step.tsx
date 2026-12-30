'use client';
import { useEffect, useRef, useState } from 'react';
import { Copy, Download, KeyRound, ShieldCheck, ShieldOff } from 'lucide-react';
import { date, save, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { codeProblem, groupedSecret, recoveryCodesText, type MfaSetup, type MfaStatus } from '@/lib/mfa';
import { canSendReset } from '@/lib/password-reset';
import { Button, ErrorMessage, Field, Loading, Modal } from './ui';
import type { PageProps } from './workspace';

/**
 * /account, where anyone signed in turns optional two-step sign-in (an authenticator app) on or off and replaces
 * recovery codes. It is off until the person turns it on.
 */
export function AccountSecurity({ user, refresh, notify }: PageProps) {
  const status = useResource<MfaStatus>('account/mfa', refresh);
  const [dialog, setDialog] = useState<'on' | 'off' | 'codes' | null>(null);
  if (status.loading) return <Loading />;
  if (status.error || !status.data)
    return <ErrorMessage message={status.error || 'Account security could not be loaded.'} retry={status.reload} />;
  const mfa = status.data;
  const close = (message?: string) => {
    setDialog(null);
    if (message) notify(message);
    else status.reload();
  };
  return (
    <section className="card account-security">
      <header className="account-security-head">
        <span className="square-icon">
          <ShieldCheck size={18} />
        </span>
        <div>
          <h2>Two-step sign-in</h2>
          <p>
            After your password, Open Fieldwork also asks for a code from an authenticator app on your phone, such as
            Google Authenticator or Microsoft Authenticator. It is optional and off unless you turn it on.
          </p>
        </div>
        <span className={`badge ${mfa.enabled ? 'green' : 'gray'}`}>
          <span />
          {mfa.enabled ? 'On' : 'Off'}
        </span>
      </header>
      {mfa.enabled ? (
        <>
          <p className="account-security-detail">
            On since {date(mfa.enabledAt!)}. {mfa.recoveryCodesLeft} of 10 recovery codes left
            {mfa.recoveryCodesLeft <= 3 ? ' — replace them soon.' : '.'}
          </p>
          <div className="action-group">
            <Button variant="secondary" onClick={() => setDialog('codes')}>
              <KeyRound size={15} />
              Replace recovery codes
            </Button>
            <Button variant="ghost" onClick={() => setDialog('off')}>
              <ShieldOff size={15} />
              Turn off
            </Button>
          </div>
        </>
      ) : mfa.available ? (
        <Button onClick={() => setDialog('on')}>
          <ShieldCheck size={15} />
          Turn on two-step sign-in
        </Button>
      ) : (
        <p className="invoicing-help">Two-step sign-in is not available on this server yet. Ask your administrator.</p>
      )}
      <p className="account-security-detail">
        Forgot your password? Sign out and use "Forgot your password?" on the sign-in page. A new password does not turn
        two-step sign-in off.
      </p>
      {dialog === 'on' && <TurnOnDialog user={user} onClose={close} />}
      {(dialog === 'off' || dialog === 'codes') && <ConfirmDialog mode={dialog} user={user} onClose={close} />}
    </section>
  );
}

function RecoveryCodes({ codes, user, onDone }: { codes: string[]; user: User; onDone: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'blocked' | null>(null);
  const text = recoveryCodesText(codes, user.company?.name ?? 'Open Fieldwork', user.email);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('yes');
    } catch {
      setCopied('blocked');
    }
  }
  // A file needs no clipboard permission, so it works where copying is blocked.
  function download() {
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'open-fieldwork-recovery-codes.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <div className="form-fields">
      <p className="confirm-copy">
        Keep these recovery codes somewhere safe, apart from your phone. Each one signs you in once if you cannot use
        your authenticator app. They are shown only now.
      </p>
      <ol className="recovery-codes">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ol>
      {copied === 'blocked' && (
        <p className="account-security-detail" role="status">
          This browser did not allow copying. Download the codes or write them down.
        </p>
      )}
      <footer className="form-footer">
        <Button variant="secondary" type="button" onClick={() => void copy()}>
          <Copy size={15} />
          {copied === 'yes' ? 'Copied' : 'Copy codes'}
        </Button>
        <Button variant="secondary" type="button" onClick={download}>
          <Download size={15} />
          Download
        </Button>
        <Button type="button" onClick={onDone}>
          I saved my recovery codes
        </Button>
      </footer>
    </div>
  );
}

function TurnOnDialog({ user, onClose }: { user: User; onClose: (message?: string) => void }) {
  const [step, setStep] = useState<'password' | 'code' | 'codes'>('password'),
    [password, setPassword] = useState(''),
    [code, setCode] = useState('');
  const [setup, setSetup] = useState<MfaSetup | null>(null),
    [codes, setCodes] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const start = () =>
    run(async () => {
      if (!password) throw new Error('Enter your password.');
      setSetup(await save<MfaSetup>('account/mfa/setup', { currentPassword: password }));
      setPassword('');
      setStep('code');
    });
  const confirm = () =>
    run(async () => {
      const problem = codeProblem(code);
      if (problem) throw new Error(problem);
      setCodes(
        (await save<{ recoveryCodes: string[] }>('account/mfa/enable', { code: code.replace(/\s/g, '') }))
          .recoveryCodes,
      );
      setStep('codes');
    });
  return (
    <Modal
      title="Turn on two-step sign-in"
      subtitle={
        step === 'password'
          ? 'Step 1 of 3: confirm it is you'
          : step === 'code'
            ? 'Step 2 of 3: add Open Fieldwork to your authenticator app'
            : 'Step 3 of 3: save your recovery codes'
      }
      onClose={() => onClose(step === 'codes' ? 'Two-step sign-in is on.' : undefined)}
      wide
    >
      {step === 'password' && (
        <form
          className="form-fields"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <Field label="Your password">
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
            <Button variant="secondary" type="button" onClick={() => onClose()}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              Continue
            </Button>
          </footer>
        </form>
      )}
      {step === 'code' && setup && (
        <form
          className="form-fields"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          <p className="confirm-copy">
            In your authenticator app, add an account and enter this key (time-based), or on this phone open the link.
            Then type the 6-digit code the app shows. The key works for ten minutes.
          </p>
          <div className="mfa-secret">
            <code>{groupedSecret(setup.secret)}</code>
            <a className="button secondary" href={setup.otpauthUrl}>
              Open in authenticator app
            </a>
          </div>
          <Field label="6-digit code">
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              value={code}
              disabled={busy}
              onChange={(event) => {
                setCode(event.target.value);
                setError('');
              }}
            />
          </Field>
          {error && <ErrorMessage message={error} />}
          <footer className="form-footer">
            <Button variant="secondary" type="button" onClick={() => onClose()}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              Turn on
            </Button>
          </footer>
        </form>
      )}
      {step === 'codes' && (
        <RecoveryCodes codes={codes} user={user} onDone={() => onClose('Two-step sign-in is on.')} />
      )}
    </Modal>
  );
}

function ConfirmDialog({
  mode,
  user,
  onClose,
}: {
  mode: 'off' | 'codes';
  user: User;
  onClose: (message?: string) => void;
}) {
  const [password, setPassword] = useState(''),
    [code, setCode] = useState(''),
    [recovery, setRecovery] = useState(false),
    [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function submit() {
    const problem = !password ? 'Enter your password.' : codeProblem(code, recovery);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (mode === 'off') {
        await save('account/mfa/disable', { currentPassword: password, code });
        onClose('Two-step sign-in is off.');
      } else
        setCodes(
          (await save<{ recoveryCodes: string[] }>('account/mfa/recovery-codes', { currentPassword: password, code }))
            .recoveryCodes,
        );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }
  if (codes.length)
    return (
      <Modal
        title="New recovery codes"
        subtitle="Your old codes no longer work."
        onClose={() => onClose('Recovery codes replaced.')}
        wide
      >
        <RecoveryCodes codes={codes} user={user} onDone={() => onClose('Recovery codes replaced.')} />
      </Modal>
    );
  return (
    <Modal
      title={mode === 'off' ? 'Turn off two-step sign-in' : 'Replace recovery codes'}
      subtitle="Confirm with your password and a code."
      onClose={() => onClose()}
    >
      <form
        className="form-fields"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {mode === 'off' && <p className="confirm-copy">Signing in will need only your password again.</p>}
        <Field label="Your password">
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
        <Field label={recovery ? 'Recovery code' : '6-digit code from your app'}>
          <input
            inputMode={recovery ? 'text' : 'numeric'}
            autoComplete="one-time-code"
            maxLength={recovery ? 12 : 7}
            value={code}
            disabled={busy}
            onChange={(event) => {
              setCode(event.target.value);
              setError('');
            }}
          />
        </Field>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setRecovery((value) => !value);
            setCode('');
            setError('');
          }}
        >
          {recovery ? 'Use a code from the app instead' : 'Use a recovery code instead'}
        </button>
        {error && <ErrorMessage message={error} />}
        <footer className="form-footer">
          <Button variant="secondary" type="button" onClick={() => onClose()}>
            Cancel
          </Button>
          <Button type="submit" variant={mode === 'off' ? 'danger' : 'primary'} busy={busy}>
            {mode === 'off' ? 'Turn off' : 'Replace codes'}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

/** The code step of signing in, after a right password with two-step sign-in on. */
export function MfaLoginStep({
  challenge,
  onSignedIn,
  onRestart,
}: {
  challenge: string;
  onSignedIn: () => Promise<void>;
  onRestart: () => void;
}) {
  const [code, setCode] = useState(''),
    [recovery, setRecovery] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // Sending disables the field, which drops focus; give it back so a wrong code can be retyped straight away.
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!busy && error) {
      input.current?.focus();
      input.current?.select();
    }
  }, [busy, error]);
  useEffect(() => {
    input.current?.focus();
  }, [recovery]);
  async function submit() {
    const problem = codeProblem(code, recovery);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save('auth/login/mfa', { challenge, code });
      await onSignedIn();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'That code did not work.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="mfa-step"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="mfa-step-intro">
        {recovery
          ? 'Enter one of your recovery codes. Each works once.'
          : 'Enter the 6-digit code from your authenticator app.'}
      </p>
      <Field label={recovery ? 'Recovery code' : 'Code'}>
        <input
          ref={input}
          autoFocus
          inputMode={recovery ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          maxLength={recovery ? 12 : 7}
          value={code}
          disabled={busy}
          onChange={(event) => {
            setCode(event.target.value);
            setError('');
          }}
        />
      </Field>
      {error && <ErrorMessage message={error} />}
      <footer className="form-footer">
        <Button type="submit" busy={busy}>
          Verify and sign in
        </Button>
      </footer>
      <div className="mfa-step-links">
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setRecovery((value) => !value);
            setCode('');
            setError('');
          }}
        >
          {recovery ? 'Use a code from the app instead' : 'Use a recovery code instead'}
        </button>
        <button type="button" className="link-button" onClick={onRestart}>
          Start again
        </button>
      </div>
    </form>
  );
}

/** Team → Remove two-step sign-in, an administrator's exceptional recovery for a lost phone. */
export function RemoveMfaButton({
  viewer,
  member,
  notify,
}: {
  viewer: User;
  member: User & { mfaEnabled?: boolean };
  notify: (message: string) => void;
}) {
  const [open, setOpen] = useState(false),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  if (!member.mfaEnabled || !canSendReset(viewer, member)) return null;
  const close = () => {
    setOpen(false);
    setPassword('');
    setError('');
  };
  async function remove() {
    if (!password) {
      setError('Enter your own password to confirm.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save(`users/${member.id}/mfa/remove`, { currentPassword: password });
      close();
      notify(`Two-step sign-in was removed for ${member.name}, who was signed out and told by email.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'It could not be removed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        <ShieldOff size={14} />
        Remove two-step
      </Button>
      {open && (
        <Modal title="Remove two-step sign-in" subtitle={member.name} onClose={close}>
          <form
            className="form-fields"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void remove();
            }}
          >
            <p className="confirm-copy">
              Use this only when {member.name} has lost their phone and their recovery codes. They will be signed out
              everywhere, told by email, and can sign in with their password and turn it on again. This does not change
              their password.
            </p>
            <Field label="Your password" hint="Confirms that you are doing this.">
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
              <Button type="submit" variant="danger" busy={busy}>
                Remove two-step sign-in
              </Button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}

'use client';
import { useEffect, useState } from 'react';
import { Copy, Mail, RefreshCw } from 'lucide-react';
import { api, ApiError, save } from '@/lib/api';
import { readableOn } from '@/lib/branding';
import { emailProblem, type SignInPage } from '@/lib/client-hub-sign-in';
import { Button, Empty, ErrorMessage, Field, Loading, Modal } from './ui';

/**
 * Client Hub Settings: the public page at /client-hub/<key>, where a client enters their email address and is sent a
 * fresh client hub link.
 */
export function ClientHubSignIn({ hubKey }: { hubKey: string }) {
  const [page, setPage] = useState<SignInPage | null>(null),
    [loadError, setLoadError] = useState('');
  const [email, setEmail] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [sent, setSent] = useState('');
  const path = `public/client-hub/${encodeURIComponent(hubKey)}`;
  useEffect(() => {
    api<SignInPage>(path)
      .then(setPage)
      .catch((failure) =>
        setLoadError(
          failure instanceof ApiError && failure.status === 404
            ? 'The address may be out of date. Use the sign-in link on the company’s website, or a link from one of its emails.'
            : failure instanceof Error
              ? failure.message
              : 'This sign-in page could not be loaded.',
        ),
      );
  }, [path]);
  async function submit() {
    const problem = emailProblem(email);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      setSent((await save<{ message: string }>(`${path}/sign-in`, { email: email.trim() })).message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Your request could not be sent. Try again.');
    } finally {
      setBusy(false);
    }
  }
  if (loadError)
    return (
      <div className="public-form-shell">
        <div className="card public-form">
          <Empty title="This sign-in page is not available" text={loadError} />
        </div>
      </div>
    );
  if (!page)
    return (
      <div className="public-form-shell">
        <Loading />
      </div>
    );
  // The company's main color is the button color, with readable text on it.
  const brand = page.brandColor
    ? ({ '--form-brand': page.brandColor, '--form-brand-text': readableOn(page.brandColor) } as React.CSSProperties)
    : undefined;
  const header = (
    <header>
      {page.hasLogo && (
        <img className="public-form-logo" src={`/api/v1/${path}/logo`} alt={`${page.companyName} logo`} />
      )}
      <small>{page.companyName}</small>
      <h1>Sign in to your client hub</h1>
    </header>
  );
  if (sent)
    return (
      <div className="public-form-shell">
        <div className={`card public-form client-hub-sign-in${brand ? ' branded' : ''}`} style={brand} role="status">
          {header}
          <div className="success-box">
            <Mail size={17} />
            <span>{sent}</span>
          </div>
          <p className="muted">Open the link in the email to sign in. You can close this page.</p>
          <Button
            variant="secondary"
            onClick={() => {
              setSent('');
              setEmail('');
            }}
          >
            Use another email address
          </Button>
        </div>
      </div>
    );
  return (
    <div className="public-form-shell">
      <form
        className={`card public-form client-hub-sign-in${brand ? ' branded' : ''}`}
        style={brand}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {header}
        <p className="client-hub-sign-in-intro">
          See your quotes, invoices and appointments and request new work. There is no password: enter the email address{' '}
          {page.companyName} has for you and we will email you a link to sign in.
        </p>
        <Field label="Email address">
          <input
            type="email"
            autoComplete="email"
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
          {busy ? 'Sending…' : 'Email me a sign-in link'}
        </Button>
      </form>
    </div>
  );
}

/** Settings → Client hub (administrators): the sign-in page address for the company website, with Copy and Replace. */
export function ClientHubSignInLink({ url, notify }: { url: string; notify: (message: string) => void }) {
  const [copied, setCopied] = useState(false),
    [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Copy the address by selecting it.');
    }
  }
  async function replace() {
    setBusy(true);
    setError('');
    try {
      await save('settings/client-hub/sign-in-link', {});
      setConfirm(false);
      notify('The client hub sign-in address was replaced. Update the link on your website.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The address could not be replaced.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="client-hub-sign-in-link">
      <h3>Sign-in link for your website</h3>
      <p className="muted">
        Add this address to your website as a link or button. Clients enter their email address there and get a link to
        their client hub; no password is needed.
      </p>
      <div className="client-hub-link-row">
        <input
          readOnly
          value={url}
          aria-label="Client hub sign-in address"
          onFocus={(event) => event.target.select()}
        />
        <Button variant="secondary" onClick={() => void copy()}>
          <Copy size={14} />
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button variant="secondary" onClick={() => setConfirm(true)}>
          <RefreshCw size={14} />
          Replace
        </Button>
      </div>
      {error && !confirm && <ErrorMessage message={error} />}
      {confirm && (
        <Modal
          title="Replace the sign-in address?"
          subtitle="Use this if the address is being misused."
          onClose={() => setConfirm(false)}
        >
          <p className="confirm-copy">
            The current address stops working at once, so update the link on your website afterwards. Client hub links
            already sent keep working. Your published legal documents use the same address, so their public links change
            too.
          </p>
          {error && <ErrorMessage message={error} />}
          <div className="form-footer">
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void replace()}>
              {busy ? 'Replacing…' : 'Replace address'}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

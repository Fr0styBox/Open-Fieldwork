'use client';
import { useState } from 'react';
import { FileCheck2 } from 'lucide-react';
import { dayText, legalPath, type TermsToAccept } from '@/lib/legal-documents';
import { Button, ErrorMessage } from '../ui';
import { LegalText } from './legal-text';

/**
 * When the business asks clients to accept its Client Hub Terms, the client hub shows them first. Accepting is
 * recorded once per version; until then approving, confirming, paying and requesting wait (the API refuses them too).
 * A staff preview only says that the client will be asked.
 */
export function PortalTermsGate({
  terms,
  preview,
  onAccept,
}: {
  terms: TermsToAccept;
  preview: boolean;
  onAccept: () => Promise<void>;
}) {
  const [agreed, setAgreed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  if (preview)
    return (
      <div className="info-note" role="note">
        This client will be asked to accept the {terms.title} (version {terms.version}) before they can approve,
        confirm, pay or request anything.
      </div>
    );
  async function accept() {
    setBusy(true);
    setError('');
    try {
      await onAccept();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Your acceptance could not be recorded. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card portal-terms-gate" aria-labelledby="portal-terms-title">
      <div className="portal-terms-head">
        <span className="square-icon">
          <FileCheck2 size={19} />
        </span>
        <div>
          <h1 id="portal-terms-title">{terms.title}</h1>
          <p className="muted">
            Version {terms.version}
            {terms.effectiveDate ? `, in effect since ${dayText(terms.effectiveDate)}` : ''}. Please read and accept
            these terms to use your client hub.
          </p>
        </div>
      </div>
      <div className="portal-terms-text" tabIndex={0} aria-label={`${terms.title} text`}>
        <LegalText text={terms.body} />
      </div>
      <p className="muted">
        <a href={legalPath(terms.url)} target="_blank" rel="noopener">
          Open the terms in a new tab
        </a>
      </p>
      <label className="check-row">
        <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />I have read and
        accept the {terms.title}.
      </label>
      {error && <ErrorMessage message={error} />}
      <div className="form-footer">
        <Button type="button" busy={busy} disabled={!agreed} onClick={() => void accept()}>
          Accept and continue
        </Button>
      </div>
    </section>
  );
}

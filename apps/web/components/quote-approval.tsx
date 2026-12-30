'use client';
import { useState } from 'react';
import { Send, ShieldCheck } from 'lucide-react';
import { date, type Work } from '@/lib/api';
import { acceptanceLabel } from '@/lib/quote-approval';
import { PdfFileDownload } from './pdf-download';
import { Button, SectionTitle } from './ui';
import { ReapproveQuoteDialog } from './email-attachments';

/**
 * Accepted quote versions: every approval keeps what the client accepted. Editing an approved
 * quote's terms removes the approval but keeps the Approved status; staff then send it for approval again.
 */
export function QuoteApproval({ quote, onChanged }: { quote: Work; onChanged: (message: string) => void }) {
  const [confirming, setConfirming] = useState(false);
  const versions = quote.versions ?? [];
  if (!versions.length && !quote.acceptanceRemoved) return null;
  return (
    <section className="card">
      <SectionTitle title="Client approval" description="Each approval keeps the terms the client accepted." />
      {quote.acceptanceRemoved && quote.status === 'APPROVED' && (
        <div className="info-note approval-removed">
          <ShieldCheck size={17} />
          <span>
            This quote was edited after the client approved it, so their approval was removed. It stays approved in your
            records; send it to the client to approve the current terms.
          </span>
          <Button onClick={() => setConfirming(true)}>
            <Send size={15} />
            Send for re-approval
          </Button>
        </div>
      )}
      <div className="version-list">
        {versions.map((version) => (
          <div key={version.id ?? version.version} className={version.supersededAt ? 'superseded' : undefined}>
            <div>
              <strong>Version {version.version}</strong>
              <small>
                {acceptanceLabel(version)} · {date(version.acceptedAt)}
              </small>
              {version.supersededAt && <small>Superseded by an edit {date(version.supersededAt)}</small>}
            </div>
            <span className={`badge ${version.supersededAt ? 'gray' : 'green'}`}>
              <span />
              {version.supersededAt ? 'Superseded' : 'Standing approval'}
            </span>
            {version.id && (
              <PdfFileDownload
                path={`quotes/${quote.id}/versions/${version.id}/pdf`}
                filename={`quote-${quote.number}-accepted-v${version.version}.pdf`}
                label="Accepted PDF"
              />
            )}
          </div>
        ))}
      </div>
      {/* The message and attachments, as when the quote was first sent. */}
      {confirming && (
        <ReapproveQuoteDialog
          quoteId={quote.id}
          onClose={() => setConfirming(false)}
          onSent={() => {
            setConfirming(false);
            onChanged('Quote sent for approval again.');
          }}
        />
      )}
    </section>
  );
}

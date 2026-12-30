'use client';

import { useState } from 'react';
import { save } from '@/lib/api';
import { invoiceViewOf, invoiceViewOptions, type InvoiceView } from '@/lib/document-settings';
import { Button, ErrorMessage, SectionTitle } from './ui';

/**
 * What the client sees on this invoice's PDF and in the client hub. New invoices start from the company's document
 * settings. Presentation only, so it can change on any invoice that is not void.
 */
export function InvoiceClientView({
  invoice,
  canEdit,
  onSaved,
}: {
  invoice: Partial<InvoiceView> & { id: string; status: string };
  canEdit: boolean;
  onSaved: (message: string) => void;
}) {
  const [view, setView] = useState<InvoiceView>(() => invoiceViewOf(invoice));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saved = invoiceViewOf(invoice);
  const changed = invoiceViewOptions.some((option) => view[option.key] !== saved[option.key]);
  const editable = canEdit && invoice.status !== 'VOID';
  async function submit() {
    setBusy(true);
    setError('');
    try {
      await save(`invoices/${invoice.id}/client-view`, view, 'PATCH');
      onSaved('Client view updated.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The client view could not be saved.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card invoice-client-view">
      <SectionTitle
        title="Client view"
        description="What your client sees on this invoice's PDF and in the client hub."
      />
      <div className="client-view-options">
        {invoiceViewOptions.map((option) => (
          <label key={option.key} className="line-tax">
            <input
              type="checkbox"
              disabled={!editable || busy}
              checked={view[option.key]}
              onChange={(event) => setView((current) => ({ ...current, [option.key]: event.target.checked }))}
            />
            {option.label}
          </label>
        ))}
      </div>
      {error && <ErrorMessage message={error} />}
      {editable && changed && (
        <div className="form-footer">
          <Button variant="secondary" disabled={busy} onClick={() => setView(saved)}>
            Undo
          </Button>
          <Button busy={busy} onClick={() => void submit()}>
            Save client view
          </Button>
        </div>
      )}
    </section>
  );
}

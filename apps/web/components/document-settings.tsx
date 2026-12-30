'use client';

import { useState } from 'react';
import { save } from '@/lib/api';
import { DEPOSIT_TEXT_MAX, documentSettingsBody, documentTabs, type DocumentSettings } from '@/lib/document-settings';
import { Field, Form, SectionTitle } from './ui';
import { DocumentPreview } from './document-preview';
import { previewKindForTab } from '@/lib/document-preview';

/**
 * Quotes, Invoices and Jobs tabs. The quote and invoice choices are the client view
 * new documents start with; each quote or invoice can then change its own, and existing documents are not updated.
 */
export function DocumentSettingsCard({
  company,
  notify,
}: {
  company: Partial<DocumentSettings>;
  notify: (message: string) => void;
}) {
  const [tab, setTab] = useState<(typeof documentTabs)[number]['key']>('quotes');
  const [checked, setChecked] = useState(
    () =>
      Object.fromEntries(
        documentTabs.flatMap((group) =>
          group.flags.map((flag) => [
            flag.key,
            company[flag.key] ??
              !/LateStamp|AccountBalance|PaidDate|SignatureLine|AsEstimate|PaymentStub/.test(flag.key),
          ]),
        ),
      ) as Record<string, boolean>,
  );
  const [depositText, setDepositText] = useState(company.quoteDepositText ?? '');
  const current = documentTabs.find((group) => group.key === tab)!;
  return (
    <section className="card document-settings">
      <SectionTitle
        title="Client document settings"
        description="What quotes, invoices and job PDFs show your clients. Quote and invoice choices are the defaults for new documents; each document can change its own client view."
      />
      <div className="history-tabs" role="tablist" aria-label="Document type">
        {documentTabs.map((group) => (
          <button
            key={group.key}
            type="button"
            role="tab"
            aria-selected={tab === group.key}
            className={tab === group.key ? 'selected' : ''}
            onClick={() => setTab(group.key)}
          >
            {group.label}
          </button>
        ))}
      </div>
      <Form
        submitLabel="Save document settings"
        onSubmit={async () => {
          await save('settings', documentSettingsBody(checked, depositText), 'PATCH');
          notify('Document settings updated.');
        }}
      >
        <div className="document-flags">
          {current.flags.map((flag) => (
            <label key={flag.key} className="inline-checkbox">
              <input
                type="checkbox"
                checked={checked[flag.key] === true}
                onChange={(event) => setChecked((state) => ({ ...state, [flag.key]: event.target.checked }))}
              />
              <span>
                {flag.label}
                {flag.hint && <small>{flag.hint}</small>}
              </span>
            </label>
          ))}
        </div>
        {tab === 'quotes' && (
          <Field
            label="Deposit language"
            hint="Shown under the required deposit on quotes that ask for one, on the PDF, in the client hub and in the quote email."
          >
            <textarea
              rows={3}
              maxLength={DEPOSIT_TEXT_MAX}
              value={depositText}
              onChange={(event) => setDepositText(event.target.value)}
              placeholder="A deposit secures your place in our schedule."
            />
          </Field>
        )}
      </Form>
      <DocumentPreview kind={previewKindForTab(tab)} documents={documentSettingsBody(checked, depositText)} />
    </section>
  );
}

'use client';
import { EyeOff } from 'lucide-react';
import type { Work } from '@/lib/api';
import {
  CLIENT_MESSAGE_MAX,
  DISCLAIMER_MAX,
  clientViewOptions,
  hiddenFromClient,
  type QuoteDetailsState,
} from '@/lib/quote-details';
import { Field, SectionTitle, Select } from './ui';

type Member = { id: string; name: string; role?: string };

/** Salesperson, client message, contract/disclaimer and client view in the quote editors. */
export function QuoteDetailsFields({
  state,
  onChange,
  team,
  current,
  canApplyDefault,
}: {
  state: QuoteDetailsState;
  onChange: (next: QuoteDetailsState) => void;
  team: Member[];
  current?: Member | null;
  canApplyDefault: boolean;
}) {
  const set = (patch: Partial<QuoteDetailsState>) => onChange({ ...state, ...patch });
  // A deactivated salesperson stays selectable on the quote that already names them.
  const members = current && !team.some((member) => member.id === current.id) ? [...team, current] : team;
  return (
    <div className="quote-details-fields">
      <Field
        label="Salesperson"
        hint="Who sold this work. It carries to the job and invoices created from this quote and is never shown to the client."
      >
        <Select
          aria-label="Salesperson"
          value={state.salespersonId}
          onChange={(event) => set({ salespersonId: event.target.value })}
        >
          <option value="">No salesperson</option>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Client message" hint="Shown at the end of the quote PDF and in the client portal.">
        <textarea
          name="clientMessage"
          rows={3}
          maxLength={CLIENT_MESSAGE_MAX}
          value={state.clientMessage}
          onChange={(event) => set({ clientMessage: event.target.value })}
          placeholder="Thank you for the opportunity to quote on this work."
        />
      </Field>
      <Field
        label="Contract / disclaimer"
        hint="Printed at the bottom of the quote PDF and shown in the client portal. New quotes start with your default."
      >
        <textarea
          name="disclaimer"
          rows={4}
          maxLength={DISCLAIMER_MAX}
          value={state.disclaimer}
          onChange={(event) => set({ disclaimer: event.target.value })}
        />
      </Field>
      {canApplyDefault && (
        <label className="inline-checkbox quote-default-disclaimer">
          <input
            type="checkbox"
            checked={state.applyDisclaimerToFutureQuotes}
            onChange={(event) => set({ applyDisclaimerToFutureQuotes: event.target.checked })}
          />
          Apply to all future quotes
        </label>
      )}
      <fieldset className="client-view-options">
        <legend>Client view</legend>
        <p>Choose what your client sees on the quote PDF and in the portal.</p>
        <div>
          {clientViewOptions.map((option) => (
            <label className="line-tax" key={option.key}>
              <input
                type="checkbox"
                checked={state[option.key]}
                onChange={(event) => set({ [option.key]: event.target.checked } as Partial<QuoteDetailsState>)}
              />
              {option.label}
            </label>
          ))}
          <label className="line-tax">
            <input
              type="checkbox"
              checked={state.showSignatureLine}
              onChange={(event) => set({ showSignatureLine: event.target.checked })}
            />
            Client signature line (PDF)
          </label>
        </div>
      </fieldset>
    </div>
  );
}

/** Portal quote: the client message and contract/disclaimer follow the items and totals. */
export function PortalQuoteNotes({ quote }: { quote: { clientMessage?: string | null; disclaimer?: string | null } }) {
  if (!quote.clientMessage && !quote.disclaimer) return null;
  return (
    <div className="portal-quote-notes">
      {quote.clientMessage && (
        <div>
          <small>Message</small>
          <p className="prose-text">{quote.clientMessage}</p>
        </div>
      )}
      {quote.disclaimer && (
        <div>
          <small>Contract / disclaimer</small>
          <p className="prose-text disclaimer-text">{quote.disclaimer}</p>
        </div>
      )}
    </div>
  );
}

/** Quote page card: what the client reads besides the items, and what the client view hides. */
export function QuoteClientDetails({ quote }: { quote: Work }) {
  const hidden = hiddenFromClient(quote);
  if (!quote.clientMessage && !quote.disclaimer && !hidden) return null;
  return (
    <section className="card quote-client-details">
      <SectionTitle
        title="Client message & disclaimer"
        description="What your client reads on the quote PDF and in the portal."
      />
      {hidden && (
        <div className="info-note">
          <EyeOff size={17} />
          <span>{hidden}</span>
        </div>
      )}
      {quote.clientMessage && (
        <div>
          <small>Client message</small>
          <p className="prose-text">{quote.clientMessage}</p>
        </div>
      )}
      {quote.disclaimer && (
        <div>
          <small>Contract / disclaimer</small>
          <p className="prose-text disclaimer-text">{quote.disclaimer}</p>
        </div>
      )}
    </section>
  );
}

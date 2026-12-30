'use client';

import { Mail } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useResource } from '@/lib/hooks';
import {
  clientEmailLabel,
  emptyRecipientState,
  recipientChoice,
  recipientRole,
  toggled,
  type RecipientOptions,
  type RecipientResult,
  type RecipientState,
} from '@/lib/email-recipients';
import { ErrorMessage, Field } from './ui';

/**
 * Who this one email goes to. The usual recipients start ticked, the client's other emails unticked, and up to ten
 * other addresses can be typed. `onChange` gets the choice (null when unchanged) and why it cannot be sent. Reminders
 * and follow-ups still go only to the people ticked.
 */
export function EmailRecipientsPicker({
  kind,
  id,
  onChange,
  disabled = false,
}: {
  kind: 'QUOTE' | 'INVOICE' | 'JOB_FOLLOW_UP';
  id: string;
  onChange: (result: RecipientResult) => void;
  disabled?: boolean;
}) {
  const options = useResource<RecipientOptions>(`email-recipients?kind=${kind}&id=${encodeURIComponent(id)}`);
  const [state, setState] = useState<RecipientState>(emptyRecipientState);
  const result = options.data ? recipientChoice(options.data, state) : { choice: null, problem: null };
  // Reported when it changes; `onChange` is expected to be a state setter.
  const key = JSON.stringify(result);
  useEffect(() => {
    onChange(JSON.parse(key) as RecipientResult);
  }, [key, onChange]);
  // A one-line placeholder in the To box, so the dialog does not jump while it loads.
  if (options.loading && !options.data)
    return (
      <fieldset className="email-recipients">
        <legend>
          <Mail size={13} />
          To
        </legend>
        <p className="muted email-recipients-loading" role="status">
          Loading recipients…
        </p>
      </fieldset>
    );
  if (options.error || !options.data)
    return <ErrorMessage message={options.error || 'Recipients could not load.'} retry={options.reload} />;
  const data = options.data;
  const reminders =
    kind === 'JOB_FOLLOW_UP'
      ? 'It goes to the people ticked and the addresses added.'
      : 'Follow-ups and reminders go only to the people ticked, never to added addresses.';
  return (
    <fieldset className="email-recipients" disabled={disabled}>
      <legend>
        <Mail size={13} />
        To
      </legend>
      {data.recipients.length ? (
        data.recipients.map((recipient) => (
          <label key={recipient.email} className="inline-checkbox">
            <input
              type="checkbox"
              checked={!state.leftOut.some((entry) => entry.toLowerCase() === recipient.email.toLowerCase())}
              onChange={(event) =>
                setState({ ...state, leftOut: toggled(state.leftOut, recipient.email, !event.target.checked) })
              }
            />
            <span>
              {recipient.name ?? recipient.email}
              <small>
                {recipient.name ? `${recipient.email} · ` : ''}
                {recipientRole(recipient)}
              </small>
            </span>
          </label>
        ))
      ) : (
        <small className="muted">Nobody can receive it now. Add an address below to email it anyway.</small>
      )}
      {data.clientEmails.map((entry) => (
        <label key={entry.address} className="inline-checkbox">
          <input
            type="checkbox"
            checked={state.clientPicked.some((address) => address.toLowerCase() === entry.address.toLowerCase())}
            onChange={(event) =>
              setState({ ...state, clientPicked: toggled(state.clientPicked, entry.address, event.target.checked) })
            }
          />
          <span>
            {entry.address}
            <small>{clientEmailLabel(entry.type)}</small>
          </span>
        </label>
      ))}
      <Field
        label="Other addresses"
        hint={`For this email only, up to ${data.maxOthers}, separated by commas. ${reminders}`}
      >
        <input
          aria-label="Other addresses for this email"
          value={state.typed}
          placeholder="name@example.com"
          onChange={(event) => setState({ ...state, typed: event.target.value })}
        />
      </Field>
      {result.problem && (
        <p className="email-size-note" role="alert">
          {result.problem}
        </p>
      )}
    </fieldset>
  );
}

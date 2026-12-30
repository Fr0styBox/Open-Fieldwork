'use client';

import { useState } from 'react';
import { save } from '@/lib/api';
import { clientHubFlags, hubOn, type ClientHubSettings } from '@/lib/client-hub';
import { Form, SectionTitle } from './ui';
import { ClientHubSignInLink } from './client-hub-sign-in';

/** What client hub offers. Every setting starts on. */
export function ClientHubSettingsCard({
  company,
  notify,
}: {
  company: ClientHubSettings & { clientHubSignInUrl?: string };
  notify: (message: string) => void;
}) {
  const [checked, setChecked] = useState(
    () =>
      Object.fromEntries(clientHubFlags.map((flag) => [flag.key, hubOn(company, flag.key)])) as Record<
        keyof ClientHubSettings,
        boolean
      >,
  );
  return (
    <section className="card client-hub-settings">
      <SectionTitle title="Client hub" description="What your clients can see and do in client hub." />
      <Form
        submitLabel="Save client hub settings"
        onSubmit={async () => {
          await save('settings', checked, 'PATCH');
          notify('Client hub settings updated.');
        }}
      >
        <div className="document-flags">
          {clientHubFlags.map((flag) => (
            <label key={flag.key} className="inline-checkbox">
              <input
                type="checkbox"
                checked={checked[flag.key]}
                onChange={(event) => setChecked((state) => ({ ...state, [flag.key]: event.target.checked }))}
              />
              <span>
                {flag.label}
                <small>{flag.hint}</small>
              </span>
            </label>
          ))}
        </div>
      </Form>
      {company.clientHubSignInUrl && <ClientHubSignInLink url={company.clientHubSignInUrl} notify={notify} />}
    </section>
  );
}

'use client';
import { save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { ErrorMessage, Field, Form, Loading, SectionTitle, Select } from './ui';

type StatementSettings = { order: 'NEWEST_FIRST' | 'OLDEST_FIRST'; disclaimer: string | null };

/** The order of a statement's transactions and the disclaimer at its bottom. */
export function StatementSettingsCard({ notify }: { notify: (message: string) => void }) {
  const resource = useResource<StatementSettings>('statement-settings');
  return (
    <section className="card statement-settings-card">
      <SectionTitle
        title="Statements"
        description="How client statements list their transactions, and a message at the bottom of every statement."
      />
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !resource.data ? (
        <Loading />
      ) : (
        <Form
          key={`${resource.data.order}:${resource.data.disclaimer ?? ''}`}
          submitLabel="Save statement settings"
          onSubmit={async (form) => {
            await save(
              'statement-settings',
              { order: String(form.get('order')), disclaimer: String(form.get('disclaimer') || '') },
              'PUT',
            );
            notify('Statement settings saved.');
            resource.reload();
          }}
        >
          <Field label="Sort order of billing history" hint="The order of payments and invoices on a statement.">
            <Select name="order" defaultValue={resource.data.order}>
              <option value="NEWEST_FIRST">Newest first</option>
              <option value="OLDEST_FIRST">Oldest first</option>
            </Select>
          </Field>
          <Field label="Contract / disclaimer" hint="This message will appear at the bottom of every statement.">
            <textarea name="disclaimer" rows={3} maxLength={5000} defaultValue={resource.data.disclaimer ?? ''} />
          </Field>
        </Form>
      )}
    </section>
  );
}

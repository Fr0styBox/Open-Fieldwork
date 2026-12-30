'use client';

import { useState } from 'react';
import type { Classification } from '@/lib/api';
import { exportPath } from '@/lib/client-export';
import { ChecklistFileDownload } from './checklists/file-download';
import { Modal } from './ui';

/**
 * Administrators download the client list as CSV or vCard, everyone or only the clients with every chosen tag. The
 * CSV uses the client import's headings, one row per property.
 */
export function ClientExportDialog({ tags, onClose }: { tags: Classification[]; onClose: () => void }) {
  const [chosen, setChosen] = useState<string[]>([]);
  const toggle = (id: string, on: boolean) =>
    setChosen((current) => (on ? [...current, id] : current.filter((item) => item !== id)));
  return (
    <Modal
      title="Export clients"
      subtitle="Download your client list with contact details, tags, service properties and custom fields."
      onClose={onClose}
    >
      {tags.length ? (
        <fieldset className="email-recipients export-tags">
          <legend>Only clients with every tag chosen (optional)</legend>
          {tags.map((tag) => (
            <label key={tag.id} className="inline-checkbox">
              <input
                type="checkbox"
                checked={chosen.includes(tag.id)}
                onChange={(event) => toggle(tag.id, event.target.checked)}
              />
              {tag.name}
              {!tag.active && <small className="muted"> (inactive)</small>}
            </label>
          ))}
        </fieldset>
      ) : null}
      <p className="confirm-copy">
        {chosen.length
          ? `Clients with ${chosen.length === 1 ? 'this tag' : `all ${chosen.length} tags`}, archived ones included.`
          : 'Every client, archived ones included.'}{' '}
        The CSV has one row per service property and can be imported again.
      </p>
      <footer className="form-footer">
        <ChecklistFileDownload
          path={exportPath('csv', chosen)}
          fileName="clients.csv"
          label="Download CSV"
          type="text/csv"
        />
        <ChecklistFileDownload
          path={exportPath('vcard', chosen)}
          fileName="clients.vcf"
          label="Download vCard"
          type="text/vcard"
        />
      </footer>
    </Modal>
  );
}

'use client';

import { useState } from 'react';
import { Image, PenLine } from 'lucide-react';
import type { ChecklistSection } from '@/lib/checklist-types';
import { Field, Select } from '../ui';

export function ChecklistPreview({ sections }: { sections: ChecklistSection[] }) {
  const [mobile, setMobile] = useState(false);
  return (
    <>
      <div className="checklist-preview-toolbar segmented" role="group" aria-label="Preview width">
        <button className={!mobile ? 'selected' : ''} aria-pressed={!mobile} onClick={() => setMobile(false)}>
          Desktop
        </button>
        <button className={mobile ? 'selected' : ''} aria-pressed={mobile} onClick={() => setMobile(true)}>
          Mobile
        </button>
      </div>
      <div className={`checklist-preview ${mobile ? 'mobile' : ''}`}>
        {sections.map((section) => (
          <section key={section.id}>
            <h3>{section.title || 'Untitled section'}</h3>
            {section.fields.map((field) => (
              <div key={field.id}>
                {field.type === 'CHECKBOX' ? (
                  <label className="inline-checkbox">
                    <input type="checkbox" disabled />
                    <span>
                      {field.label || 'Untitled question'}
                      {field.required ? ' *' : ''}
                    </span>
                  </label>
                ) : (
                  <Field label={field.label || 'Untitled question'} required={field.required} hint={field.description}>
                    {field.type === 'LONG_TEXT' ? (
                      <textarea disabled rows={3} />
                    ) : field.type === 'DROPDOWN' ? (
                      <Select disabled>
                        <option>Select a choice</option>
                        {field.options?.map((option, index) => (
                          <option key={index}>{option}</option>
                        ))}
                      </Select>
                    ) : field.type === 'IMAGE' || field.type === 'SIGNATURE' ? (
                      <span className="checklist-preview-media">
                        {field.type === 'IMAGE' ? <Image size={22} /> : <PenLine size={22} />}
                        {field.type === 'IMAGE' ? 'Upload images' : 'Collect a signature and signer name'}
                      </span>
                    ) : (
                      <input
                        disabled
                        type={field.type === 'NUMBER' ? 'number' : field.type === 'DATE' ? 'date' : 'text'}
                      />
                    )}
                  </Field>
                )}
                {field.type === 'CHECKBOX' && field.description && (
                  <p className="checklist-help">{field.description}</p>
                )}
              </div>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

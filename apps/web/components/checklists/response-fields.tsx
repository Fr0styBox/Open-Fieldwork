'use client';

import type { ChecklistDefinition, ChecklistValue } from '@/lib/checklist-types';
import { Field, Select } from '../ui';
import { ChecklistMediaField } from './media-fields';

export function ResponseFields({
  instanceId,
  definition,
  answers,
  disabled,
  onChange,
  onBusy,
}: {
  instanceId: string;
  definition: ChecklistDefinition;
  answers: Record<string, ChecklistValue>;
  disabled: boolean;
  onChange: (fieldId: string, answer: ChecklistValue) => void;
  onBusy?: (fieldId: string, busy: boolean) => void;
}) {
  const imageCount = Object.values(answers).reduce<number>(
    (total, answer) =>
      total + (answer && typeof answer === 'object' && 'assetIds' in answer ? answer.assetIds.length : 0),
    0,
  );
  return (
    <div className="checklist-response-sections">
      {definition.sections.map((section) => (
        <section key={section.id}>
          <h3>{section.title}</h3>
          {section.fields.map((field) => {
            const answer = answers[field.id];
            const text = typeof answer === 'string' || typeof answer === 'number' ? String(answer) : '';
            if (field.type === 'IMAGE' || field.type === 'SIGNATURE')
              return (
                <ChecklistMediaField
                  key={field.id}
                  instanceId={instanceId}
                  field={field}
                  answer={answer}
                  disabled={disabled}
                  remainingImages={Math.max(0, 10 - imageCount)}
                  onChange={(value) => onChange(field.id, value)}
                  onBusy={(busy) => onBusy?.(field.id, busy)}
                />
              );
            if (field.type === 'CHECKBOX')
              return (
                <div key={field.id} className="checklist-answer-checkbox">
                  <label>
                    <input
                      type="checkbox"
                      checked={answer === true}
                      disabled={disabled}
                      onChange={(event) => onChange(field.id, event.target.checked)}
                    />
                    <span>
                      {field.label}
                      {field.required && <span className="required"> *</span>}
                    </span>
                  </label>
                  {field.description && <p>{field.description}</p>}
                </div>
              );
            return (
              <Field key={field.id} label={field.label} hint={field.description} required={field.required}>
                {field.type === 'LONG_TEXT' ? (
                  <textarea
                    value={text}
                    rows={4}
                    maxLength={10000}
                    disabled={disabled}
                    onChange={(event) => onChange(field.id, event.target.value)}
                  />
                ) : field.type === 'DROPDOWN' ? (
                  <Select
                    value={text}
                    disabled={disabled}
                    onChange={(event) => onChange(field.id, event.target.value || null)}
                  >
                    <option value="">Choose an option</option>
                    {field.options?.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <input
                    type={field.type === 'NUMBER' ? 'number' : field.type === 'DATE' ? 'date' : 'text'}
                    step={field.type === 'NUMBER' ? 'any' : undefined}
                    min={field.type === 'NUMBER' ? -1000000000 : undefined}
                    max={field.type === 'NUMBER' ? 1000000000 : undefined}
                    maxLength={field.type === 'SHORT_TEXT' ? 500 : undefined}
                    value={text}
                    disabled={disabled}
                    onChange={(event) =>
                      onChange(
                        field.id,
                        event.target.value === ''
                          ? null
                          : field.type === 'NUMBER'
                            ? Number(event.target.value)
                            : event.target.value,
                      )
                    }
                  />
                )}
              </Field>
            );
          })}
        </section>
      ))}
    </div>
  );
}

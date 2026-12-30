'use client';
import { useState } from 'react';
import { save } from '@/lib/api';
import type { ScheduleSettings } from '@/lib/calendar-time';
import { Form, Modal } from './ui';

const choices: {
  key: Exclude<keyof ScheduleSettings, 'showWeekends'>;
  legend: string;
  hint: string;
  options: { value: string; label: string; hint: string }[];
}[] = [
  {
    key: 'appointmentLayout',
    legend: 'Appointment layout',
    hint: 'How appointments appear in the Week view.',
    options: [
      { value: 'NESTED', label: 'Nested', hint: 'Overlapping appointments share each time block, side by side.' },
      {
        value: 'STACKED',
        label: 'Stacked',
        hint: 'Appointments in a single column, so gaps in your day are easier to spot.',
      },
    ],
  },
  {
    key: 'completedStyle',
    legend: 'Completed appointment styling',
    hint: 'How completed appointments look.',
    options: [
      { value: 'GRAYED', label: 'Grayed out', hint: 'Less visual noise; overdue items stand out.' },
      { value: 'STRIKETHROUGH', label: 'Strikethrough', hint: 'Keeps the colors and strikes the title through.' },
    ],
  },
  {
    key: 'dayOrientation',
    legend: 'Day view orientation',
    hint: 'How time is laid out in the Day view.',
    options: [
      { value: 'VERTICAL', label: 'Vertical', hint: 'Hours down the page; anytime appointments at the top.' },
      { value: 'HORIZONTAL', label: 'Horizontal', hint: 'The day as a timeline; anytime appointments in a column.' },
    ],
  },
];

/** The person's own schedule settings; teammates' views do not change. */
export function ScheduleSettingsDialog({
  settings,
  onClose,
  onSaved,
}: {
  settings: ScheduleSettings;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [draft, setDraft] = useState(settings);
  return (
    <Modal
      title="Schedule settings"
      subtitle="These settings are yours; your teammates’ schedules do not change."
      onClose={onClose}
    >
      <Form
        submitLabel="Save schedule settings"
        onCancel={onClose}
        onSubmit={async () => {
          await save('schedule-settings', draft, 'PUT');
          onSaved('Schedule settings saved.');
        }}
      >
        {choices.map((choice) => (
          <fieldset key={choice.key} className="schedule-setting">
            <legend>{choice.legend}</legend>
            <small>{choice.hint}</small>
            {choice.options.map((option) => (
              <label key={option.value} className="schedule-setting-option">
                <input
                  type="radio"
                  aria-label={option.label}
                  name={choice.key}
                  value={option.value}
                  checked={draft[choice.key] === option.value}
                  onChange={() => setDraft((current) => ({ ...current, [choice.key]: option.value }))}
                />
                <span>
                  <strong>{option.label}</strong>
                  <small>{option.hint}</small>
                </span>
              </label>
            ))}
          </fieldset>
        ))}
        <label className="inline-checkbox">
          <input
            type="checkbox"
            aria-label="Show weekends"
            checked={draft.showWeekends}
            onChange={(event) => setDraft((current) => ({ ...current, showWeekends: event.target.checked }))}
          />
          Show weekends (Saturday and Sunday in the Week and Month views)
        </label>
      </Form>
    </Modal>
  );
}

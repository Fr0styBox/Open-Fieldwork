'use client';
import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { save, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  areas,
  blockedBy,
  change,
  levelLabels,
  levelsFor,
  noteOptions,
  presetLabels,
  scheduleOptions,
  switchList,
  type Level,
  type NoteLevel,
  type Permissions,
  expenseOptions,
  timesheetOptions,
} from '@/lib/permissions';
import { Button, ErrorMessage, Field, Form, Loading, Modal, Select } from './ui';

type Detail = {
  user: { id: string; name: string; role: string };
  editable: boolean;
  permissions: Permissions;
  preset: string | null;
  presets: Record<string, Permissions>;
};

// Administrators tailor what an office user can do. Dependants of a removed prerequisite switch off
// with a notice, mirroring the API, which re-validates and is authoritative.
export function PermissionsDialog({
  member,
  onClose,
  onSaved,
}: {
  member: User;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const resource = useResource<Detail>(`users/${member.id}/permissions`);
  const [draft, setDraft] = useState<Permissions | null>(null);
  const [notice, setNotice] = useState('');
  const detail = resource.data;
  const current = draft ?? detail?.permissions ?? null;
  const update = (patch: Partial<Permissions>) => {
    if (!current) return;
    const result = change(current, patch);
    setDraft(result.permissions);
    setNotice(result.turnedOff.length ? `Also turned off: ${result.turnedOff.join(', ')}.` : '');
  };
  // A choice the API would refuse (it newly turns on something whose prerequisites are missing) is shown disabled, with why.
  const option = <V extends string>(key: keyof Permissions, value: V, label: string) => {
    const needs = current ? blockedBy(current, { [key]: value } as Partial<Permissions>) : [];
    return (
      <option key={value} value={value} disabled={needs.length > 0}>
        {label}
        {needs.length ? ` (needs ${needs.join(' and ')})` : ''}
      </option>
    );
  };
  const preset =
    current && detail
      ? (Object.entries(detail.presets).find(
          ([, value]) =>
            JSON.stringify(
              Object.keys(value)
                .sort()
                .map((key) => value[key as keyof Permissions]),
            ) ===
            JSON.stringify(
              Object.keys(value)
                .sort()
                .map((key) => current[key as keyof Permissions]),
            ),
        )?.[0] ?? 'CUSTOM')
      : 'CUSTOM';
  return (
    <Modal
      title={`Permissions · ${member.name}`}
      subtitle="Office staff only. Administrators always have every permission; field staff see their own assigned work."
      onClose={onClose}
      wide
    >
      {resource.loading && !detail ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        detail &&
        current &&
        (!detail.editable ? (
          <p className="reminder-help">
            {detail.user.role === 'ADMIN'
              ? 'Administrators always have every permission.'
              : 'Field staff keep the field crew permissions. Change the role to Office staff to tailor permissions.'}
          </p>
        ) : (
          <Form
            submitLabel="Save permissions"
            onCancel={onClose}
            onSubmit={async () => {
              const result = await save<{ preset: string; turnedOff: string[] }>(
                `users/${member.id}/permissions`,
                { permissions: current },
                'PUT',
              );
              onSaved(
                `Permissions saved (${presetLabels[result.preset] ?? result.preset}).${result.turnedOff.length ? ` Also turned off: ${result.turnedOff.join(', ')}.` : ''} They apply on ${member.name}'s next action.`,
              );
            }}
          >
            <Field label="Preset" hint="Choose a starting point, then adjust anything below.">
              <Select
                value={preset}
                onChange={(event) => {
                  const chosen = detail.presets[event.target.value];
                  if (chosen) {
                    setDraft({ ...chosen });
                    setNotice('');
                  }
                }}
              >
                {Object.keys(detail.presets).map((name) => (
                  <option key={name} value={name}>
                    {presetLabels[name] ?? name}
                  </option>
                ))}
                <option value="CUSTOM" disabled>
                  Custom
                </option>
              </Select>
            </Field>
            <div className="permission-grid">
              <h3>Records</h3>
              {areas.map((area) => (
                <Field key={area.key} label={area.label} hint={area.note}>
                  <Select
                    value={current[area.key]}
                    onChange={(event) => update({ [area.key]: event.target.value as Level })}
                  >
                    {levelsFor(area.key).map((level) => option(area.key, level, levelLabels[level]))}
                  </Select>
                </Field>
              ))}
              <h3>Notes and menu</h3>
              <Field
                label="Notes"
                hint="Jobs and visits only hides notes on clients, requests, quotes and invoices. Authors can always change their own notes where they may add them."
              >
                <Select value={current.notes} onChange={(event) => update({ notes: event.target.value as NoteLevel })}>
                  {noteOptions.map((row) => option('notes', row.value, row.label))}
                </Select>
              </Field>
              <fieldset className="permission-menu">
                <legend>Show on the menu</legend>
                {areas.map((area) => {
                  const needs = current.menu[area.key]
                    ? []
                    : blockedBy(current, { menu: { ...current.menu, [area.key]: true } });
                  return (
                    <label
                      key={area.key}
                      className="inline-checkbox"
                      title={needs.length ? `Needs ${needs.join(' and ')}` : undefined}
                    >
                      <input
                        type="checkbox"
                        checked={current.menu[area.key]}
                        disabled={needs.length > 0}
                        onChange={(event) => update({ menu: { ...current.menu, [area.key]: event.target.checked } })}
                      />
                      {area.label}
                    </label>
                  );
                })}
                <small>
                  {current.clients === 'NAME_ADDRESS'
                    ? 'Choose View for clients to show the client list.'
                    : 'Pages stay reachable from links; this only tidies the side menu.'}
                </small>
              </fieldset>
              <h3>Schedule and time</h3>
              <Field label="Schedule" hint="With their own schedule, they see and work on what they are assigned to.">
                <Select
                  value={current.schedule}
                  onChange={(event) => update({ schedule: event.target.value as Permissions['schedule'] })}
                >
                  {scheduleOptions.map((row) => option('schedule', row.value, row.label))}
                </Select>
              </Field>
              <Field label="Timesheets" hint="Timers only cannot add or change time entries by hand.">
                <Select
                  value={current.timesheets}
                  onChange={(event) => update({ timesheets: event.target.value as Permissions['timesheets'] })}
                >
                  {timesheetOptions.map((row) => option('timesheets', row.value, row.label))}
                </Select>
              </Field>
              <Field label="Expenses" hint="Their own: expenses they recorded or are reimbursed for.">
                <Select
                  value={current.expenses}
                  onChange={(event) => update({ expenses: event.target.value as Permissions['expenses'] })}
                >
                  {expenseOptions.map((row) => option('expenses', row.value, row.label))}
                </Select>
              </Field>
              <h3>Access</h3>
              {switchList.map((item) => {
                const needs = current[item.key] ? [] : blockedBy(current, { [item.key]: true });
                const blocked = needs.length > 0;
                return (
                  <label key={item.key} className="inline-checkbox permission-switch">
                    <input
                      type="checkbox"
                      checked={current[item.key]}
                      disabled={blocked}
                      onChange={(event) => update({ [item.key]: event.target.checked })}
                    />
                    <span>
                      <strong>{item.label}</strong>
                      <small>{blocked ? `Needs ${needs.join(' and ')}.` : item.hint}</small>
                    </span>
                  </label>
                );
              })}
            </div>
            {notice && (
              <p className="info-note permission-notice">
                <ShieldCheck size={16} />
                {notice}
              </p>
            )}
          </Form>
        ))
      )}
    </Modal>
  );
}

/** Team-table action for office users. */
export function PermissionsButton({ member, notify }: { member: User; notify: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  if (member.role !== 'OFFICE') return null;
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        <ShieldCheck size={14} />
        Permissions
      </Button>
      {open && (
        <PermissionsDialog
          member={member}
          onClose={() => setOpen(false)}
          onSaved={(message) => {
            setOpen(false);
            notify(message);
          }}
        />
      )}
    </>
  );
}

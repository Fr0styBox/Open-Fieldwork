'use client';

import { useState } from 'react';
import { companyDateKey, getTimeZone, save, type User } from '@/lib/api';
import { Field, Form, Modal, value } from '../ui';
import { useRequestKey } from './timer-state';
import { PayrollDialog } from '../expenses/payroll-dialog';

export function ReviewDialog({
  mode,
  users,
  selectedUserId,
  throughDate,
  onClose,
  onSaved,
}: {
  mode: 'approve' | 'payroll';
  users: User[];
  selectedUserId: string;
  throughDate: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  if (mode === 'payroll')
    return (
      <PayrollDialog
        users={users.map((user) => ({ id: user.id, name: user.name, active: user.active !== false }))}
        selectedUserId={selectedUserId}
        throughDate={throughDate}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  return (
    <ApproveTimeDialog
      users={users}
      selectedUserId={selectedUserId}
      throughDate={throughDate}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function ApproveTimeDialog({
  users,
  selectedUserId,
  throughDate,
  onClose,
  onSaved,
}: {
  users: User[];
  selectedUserId: string;
  throughDate: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>(selectedUserId ? [selectedUserId] : []);
  const keyFor = useRequestKey();
  return (
    <Modal title="Approve time" subtitle="Approve recorded time for the selected team members." onClose={onClose}>
      <Form
        onCancel={onClose}
        submitLabel="Approve entries"
        onSubmit={async (data) => {
          if (!selected.length) throw new Error('Select at least one team member.');
          const body = { userIds: [...selected].sort(), throughDate: value(data, 'throughDate') };
          const result = await save<{ updatedCount: number }>('timesheets/approve', {
            ...body,
            idempotencyKey: keyFor(body),
          });
          onSaved(`${result.updatedCount} ${result.updatedCount === 1 ? 'entry' : 'entries'} approved.`);
        }}
      >
        <Field
          label="Through date"
          required
          hint={`Includes all eligible entries ending by the end of this date in ${getTimeZone()}, including earlier weeks.`}
        >
          <input name="throughDate" type="date" required defaultValue={throughDate || companyDateKey(new Date())} />
        </Field>
        <div className="time-review-people">
          <div>
            <strong>Team members</strong>
            <button
              type="button"
              className="text-link"
              onClick={() => setSelected(selected.length === users.length ? [] : users.map((user) => user.id))}
            >
              {selected.length === users.length ? 'Clear selection' : 'Select all'}
            </button>
          </div>
          {users.map((user) => (
            <label key={user.id}>
              <input
                type="checkbox"
                checked={selected.includes(user.id)}
                onChange={(event) =>
                  setSelected((current) =>
                    event.target.checked ? [...current, user.id] : current.filter((id) => id !== user.id),
                  )
                }
              />
              <span>
                {user.name}
                {user.active === false ? ' · Inactive' : ''}
              </span>
            </label>
          ))}
        </div>
        <p className="time-notice">
          Running and deleted entries are excluded. The cutoff applies across all dates, regardless of the timesheet
          currently on screen.
        </p>
      </Form>
    </Modal>
  );
}

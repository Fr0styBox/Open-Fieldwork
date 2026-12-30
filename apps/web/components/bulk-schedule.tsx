'use client';

import { useState } from 'react';
import { Check, X } from 'lucide-react';
import { save, type User } from '@/lib/api';
import {
  bulkDoneMessage,
  bulkRequest,
  noChoice,
  selectedCount,
  selectionLabel,
  type BulkChoice,
  type BulkResult,
  type Selection,
} from '@/lib/bulk-schedule';
import { useResource } from '@/lib/hooks';
import { Button, ErrorMessage } from './ui';

/**
 * While it is open, choosing visits and assessments on the schedule selects them (the schedule can still be navigated
 * and filtered). They move to one day, keeping their times, or to the unscheduled list, and/or get a new team, all at
 * once. Clients are not notified of bulk changes.
 */
export function BulkSchedulePanel({
  selection,
  today,
  onClear,
  onClose,
  onDone,
}: {
  selection: Selection;
  today: string;
  onClear: () => void;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const team = useResource<User[]>('team');
  const [choice, setChoice] = useState<BulkChoice>({ ...noChoice, date: today });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [failed, setFailed] = useState(false);
  const change = (patch: Partial<BulkChoice>) => {
    setChoice((current) => ({ ...current, ...patch }));
    setError('');
    setFailed(false);
  };
  async function confirm() {
    const request = bulkRequest(selection, choice, today);
    if (!('body' in request)) {
      setError(request.error ?? 'Choose a new day or a new team.');
      return;
    }
    setBusy(true);
    setError('');
    setFailed(false);
    try {
      onDone(bulkDoneMessage(await save<BulkResult>('schedule/reschedule-reassign', request.body)));
    } catch (failure) {
      // The selections stay, so the same change can be tried again.
      setError(failure instanceof Error ? failure.message : 'The appointments could not be updated.');
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const count = selectedCount(selection);
  return (
    <section className="bulk-panel" aria-label="Reschedule and reassign">
      <div className="bulk-panel-head">
        <div>
          <strong>Reschedule &amp; reassign</strong>
          <span role="status">{selectionLabel(selection)}</span>
        </div>
        <div className="action-group">
          {count > 0 && (
            <Button variant="ghost" disabled={busy} onClick={onClear}>
              Clear selection
            </Button>
          )}
          <button type="button" className="icon-button" aria-label="Close reschedule and reassign" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
      </div>
      <div className="bulk-panel-body">
        <fieldset>
          <legend>Reschedule to</legend>
          <label className="inline-checkbox">
            <input
              type="radio"
              name="bulk-move"
              checked={choice.move === 'keep'}
              onChange={() => change({ move: 'keep' })}
            />
            Keep their days
          </label>
          <label className="inline-checkbox bulk-date">
            <input
              type="radio"
              name="bulk-move"
              checked={choice.move === 'date'}
              onChange={() => change({ move: 'date' })}
            />
            A new day
            <input
              type="date"
              aria-label="New day"
              min={today}
              value={choice.date}
              onChange={(event) => change({ move: 'date', date: event.target.value })}
            />
          </label>
          <label className="inline-checkbox">
            <input
              type="radio"
              name="bulk-move"
              checked={choice.move === 'unscheduled'}
              onChange={() => change({ move: 'unscheduled' })}
            />
            Unscheduled (pick a day later)
          </label>
          <p className="muted">Each keeps its start time and length; anytime work stays anytime.</p>
        </fieldset>
        <fieldset>
          <legend>Reassign to</legend>
          <label className="inline-checkbox">
            <input
              type="checkbox"
              checked={choice.reassign}
              onChange={(event) => change({ reassign: event.target.checked })}
            />
            Replace their team with
          </label>
          {team.loading && !team.data ? (
            <p className="muted">Loading team…</p>
          ) : team.error ? (
            <ErrorMessage message={team.error} retry={team.reload} />
          ) : (
            <div className="checkbox-list bulk-team">
              {team.data
                ?.filter((member) => member.active !== false)
                .map((member) => (
                  <label key={member.id}>
                    <input
                      type="checkbox"
                      disabled={!choice.reassign}
                      checked={choice.userIds.includes(member.id)}
                      onChange={(event) =>
                        change({
                          userIds: event.target.checked
                            ? [...choice.userIds, member.id]
                            : choice.userIds.filter((id) => id !== member.id),
                        })
                      }
                    />
                    <span>{member.name}</span>
                  </label>
                ))}
            </div>
          )}
        </fieldset>
      </div>
      {error && <ErrorMessage message={error} retry={failed ? () => void confirm() : undefined} />}
      <div className="bulk-panel-foot">
        <Button busy={busy} disabled={!count} onClick={() => void confirm()}>
          <Check size={15} />
          {count ? `Confirm for ${count}` : 'Confirm'}
        </Button>
      </div>
    </section>
  );
}

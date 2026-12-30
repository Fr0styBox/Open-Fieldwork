'use client';
import { useState } from 'react';
import { Clock3, MapPin, Users } from 'lucide-react';
import { ApiError, date, save, visitTimeRange, type User, type Visit } from '@/lib/api';
import { canComplete } from '@/lib/permissions';
import { Badge, Button, ErrorMessage, Modal } from './ui';

type Place = { name?: string; address?: string; city?: string | null; postalCode?: string | null };
/** The service address on one line: street, then town and postal code. */
export const serviceAddress = (place?: Place | null) =>
  [place?.address, [place?.city, place?.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');

/**
 * With client access at NAME_ADDRESS there is no job page, so a visit on their
 * schedule opens here: the work, the client's name, the service address, the time and the team, and starting or
 * completing it as their schedule level allows. The API sends nothing more than this.
 */
export function AssignedVisitDialog({
  visit,
  user,
  onClose,
  onChanged,
}: {
  visit: Visit;
  user: User;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [missingAnswers, setMissingAnswers] = useState(false);
  const allowed = canComplete(user, visit, 'jobs') && ['SCHEDULED', 'IN_PROGRESS'].includes(visit.status);
  async function change(status: 'IN_PROGRESS' | 'COMPLETED', completeAnyway = false) {
    setBusy(true);
    setError('');
    try {
      await save(`visits/${visit.id}`, { status, ...(completeAnyway ? { completeAnyway: true } : {}) }, 'PATCH');
      onChanged(
        status === 'IN_PROGRESS'
          ? 'Visit started.'
          : completeAnyway
            ? 'Visit completed with missing checklist answers recorded.'
            : 'Visit completed.',
      );
    } catch (failure) {
      // Required checklist answers are filled in by people with the jobs area; this level can only record the exception.
      if (
        failure instanceof ApiError &&
        (failure.body as { code?: string } | undefined)?.code === 'CHECKLIST_INCOMPLETE'
      )
        setMissingAnswers(true);
      setError(failure instanceof Error ? failure.message : 'The visit could not be changed.');
    } finally {
      setBusy(false);
    }
  }
  const place = serviceAddress(visit.job?.property);
  return (
    <Modal title={visit.job?.title || 'Visit'} subtitle={visit.job?.client?.name} onClose={onClose}>
      <div className="assigned-visit">
        <p>
          <Clock3 size={15} />
          {visit.startAt ? `${date(visit.startAt)} · ${visitTimeRange(visit)}` : 'Not scheduled yet'}
        </p>
        {place && (
          <p>
            <MapPin size={15} />
            {place}
          </p>
        )}
        <p>
          <Users size={15} />
          {visit.assignments
            ?.map((assignment) => assignment.user?.name)
            .filter(Boolean)
            .join(', ') || 'Unassigned'}
        </p>
        <Badge status={visit.status} />
        {error && <ErrorMessage message={error} />}
        {missingAnswers && (
          <Button type="button" variant="secondary" busy={busy} onClick={() => void change('COMPLETED', true)}>
            Complete with missing answers
          </Button>
        )}
        {allowed && !missingAnswers && (
          <footer className="form-footer">
            <Button type="button" variant="secondary" onClick={onClose}>
              Close
            </Button>
            {visit.status === 'SCHEDULED' && (
              <Button type="button" variant="secondary" busy={busy} onClick={() => void change('IN_PROGRESS')}>
                Start visit
              </Button>
            )}
            <Button type="button" busy={busy} onClick={() => void change('COMPLETED')}>
              Complete visit
            </Button>
          </footer>
        )}
      </div>
    </Modal>
  );
}

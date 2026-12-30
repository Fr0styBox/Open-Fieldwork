'use client';

import { useState } from 'react';
import { CalendarHeart, CheckCircle2, Pencil, Trash2 } from 'lucide-react';
import {
  companyDateKey,
  companyDateTimeInput,
  date,
  getTimeZone,
  localInputToIso,
  save,
  time,
  type User,
} from '@/lib/api';
import { eventBody, eventPassed, mayChangeEvent, type TeamEvent } from '@/lib/schedule-events';
import { Button, ErrorMessage, Field, Form, Modal, value } from './ui';

export function TeamEventCard({
  event,
  compact,
  onClick,
}: {
  event: TeamEvent;
  compact?: boolean;
  onClick: () => void;
}) {
  const passed = eventPassed(event, new Date());
  return (
    <button
      type="button"
      onClick={onClick}
      className={`calendar-visit calendar-event ${compact ? 'compact' : ''}${passed ? ' status-completed' : ''}`}
      aria-haspopup="dialog"
    >
      <div className="appointment-kind">
        {passed ? <CheckCircle2 size={10} /> : <CalendarHeart size={10} />}
        {passed ? 'Event · done' : 'Event · whole team'}
      </div>
      <div className="calendar-visit-time">
        {event.anytime ? 'All day' : compact ? time(event.startAt) : `${time(event.startAt)} – ${time(event.endAt)}`}
      </div>
      <strong>{event.title}</strong>
    </button>
  );
}

/** New event, or an edit of one. */
export function EventFormDialog({
  event,
  onClose,
  onSaved,
}: {
  event?: TeamEvent;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [allDay, setAllDay] = useState(event?.anytime ?? false);
  const today = companyDateKey(new Date());
  return (
    <Modal
      title={event ? 'Edit event' : 'New event'}
      subtitle={`For your whole team: everyone sees it on their schedule. Times are in ${getTimeZone()}.`}
      onClose={onClose}
    >
      <Form
        submitLabel="Save event"
        onCancel={onClose}
        onSubmit={async (data) => {
          const body = eventBody({
            title: value(data, 'title'),
            details: value(data, 'details'),
            allDay,
            date: value(data, 'date'),
            startAt: allDay ? '' : localInputToIso(value(data, 'startAt')),
            endAt: allDay ? '' : localInputToIso(value(data, 'endAt')),
          });
          if (event) await save(`schedule-events/${encodeURIComponent(event.id)}`, body, 'PATCH');
          else await save('schedule-events', body);
          onSaved(event ? 'Event saved.' : 'Event added to everyone’s schedule.');
        }}
      >
        <Field label="Name" required>
          <input
            name="title"
            required
            maxLength={200}
            defaultValue={event?.title}
            placeholder="For example: team meeting"
          />
        </Field>
        <Field label="Details">
          <textarea name="details" rows={3} maxLength={5000} defaultValue={event?.details ?? ''} />
        </Field>
        <label className="inline-checkbox">
          <input type="checkbox" checked={allDay} onChange={(change) => setAllDay(change.target.checked)} />
          All day
        </label>
        {allDay ? (
          <Field label="Date" required>
            <input type="date" name="date" required defaultValue={event ? companyDateKey(event.startAt) : today} />
          </Field>
        ) : (
          <div className="form-row">
            <Field label="Start" required>
              <input
                type="datetime-local"
                name="startAt"
                required
                defaultValue={event && !event.anytime ? companyDateTimeInput(event.startAt) : `${today}T09:00`}
              />
            </Field>
            <Field label="End" required>
              <input
                type="datetime-local"
                name="endAt"
                required
                defaultValue={event && !event.anytime ? companyDateTimeInput(event.endAt) : `${today}T10:00`}
              />
            </Field>
          </div>
        )}
      </Form>
    </Modal>
  );
}

/** An event's details, with Edit and Delete for its creator or anyone who edits everyone's schedule. */
export function EventDetailsDialog({
  event,
  user,
  onClose,
  onEdit,
  onChanged,
}: {
  event: TeamEvent;
  user: User;
  onClose: () => void;
  onEdit: () => void;
  onChanged: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [deleting, setDeleting] = useState(false);
  const when = `${date(event.startAt, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} · ${event.anytime ? 'All day' : `${time(event.startAt)} – ${time(event.endAt)}`}`;
  return (
    <Modal title={event.title} subtitle="Event for the whole team" onClose={onClose}>
      <dl className="brief-facts">
        <div>
          <dt>When</dt>
          <dd>{when}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>{eventPassed(event, new Date()) ? 'Done' : 'Upcoming'}</dd>
        </div>
        {event.details && (
          <div className="wide">
            <dt>Details</dt>
            <dd>{event.details}</dd>
          </div>
        )}
      </dl>
      {error && <ErrorMessage message={error} />}
      {mayChangeEvent(user, event) &&
        (deleting ? (
          <div className="info-note" role="group" aria-label="Delete event">
            <p>Delete this event from everyone’s schedule? This cannot be undone.</p>
            <div className="action-group">
              <Button variant="secondary" disabled={busy} onClick={() => setDeleting(false)}>
                Keep it
              </Button>
              <Button
                variant="danger"
                busy={busy}
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  try {
                    await save(`schedule-events/${encodeURIComponent(event.id)}`, {}, 'DELETE');
                    onChanged('Event deleted.');
                  } catch (failure) {
                    setError(failure instanceof Error ? failure.message : 'Something went wrong.');
                    setBusy(false);
                  }
                }}
              >
                Delete event
              </Button>
            </div>
          </div>
        ) : (
          <footer className="form-footer">
            <Button variant="ghost" onClick={() => setDeleting(true)}>
              <Trash2 size={14} />
              Delete
            </Button>
            <Button variant="secondary" onClick={onEdit}>
              <Pencil size={14} />
              Edit
            </Button>
          </footer>
        ))}
    </Modal>
  );
}

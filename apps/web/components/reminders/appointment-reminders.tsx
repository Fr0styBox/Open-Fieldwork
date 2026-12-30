'use client';
import { useState } from 'react';
import { BellRing, Send } from 'lucide-react';
import { date, save, time, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { can } from '@/lib/permissions';
import {
  historyStateLabel,
  plannedStateLabel,
  timingSummary,
  type AppointmentKind,
  type AppointmentReminderDetail,
  type AppointmentReminderSettings,
  type AppointmentRule,
} from '@/lib/appointment-reminders';
import { Button, ErrorMessage, Field, Form, Loading, Modal, SectionTitle, Select, optional } from '../ui';
import { mailQueued, mailWhere } from '@/lib/mail-delivery';

// Assessment and visit reminders: up to two scheduled email reminders per appointment kind,
// queued by the mail mode. Rescheduling cancels reminders tied to the old time.
function RuleFields({
  prefix,
  rule,
  disabled,
  onChange,
}: {
  prefix: string;
  rule: AppointmentRule;
  disabled: boolean;
  onChange: (rule: AppointmentRule) => void;
}) {
  const fixed = rule.at !== 'APPOINTMENT_TIME';
  // Controls inside a fieldset's legend are not disabled with the fieldset, so the toggle is disabled explicitly.
  return (
    <fieldset className="appointment-rule" disabled={disabled}>
      <legend>
        <label className="inline-checkbox">
          <input
            type="checkbox"
            checked={rule.enabled}
            disabled={disabled}
            onChange={(event) => onChange({ ...rule, enabled: event.target.checked })}
          />
          {prefix} reminder {rule.slot}
        </label>
        <small>{timingSummary(rule)}</small>
      </legend>
      <div className="form-row">
        <Field label="Days before">
          <input
            type="number"
            min={0}
            max={14}
            value={rule.daysBefore}
            onChange={(event) => onChange({ ...rule, daysBefore: Number(event.target.value) })}
          />
        </Field>
        <Field label="Send at">
          <Select
            value={fixed ? 'TIME' : 'APPOINTMENT_TIME'}
            onChange={(event) =>
              onChange({ ...rule, at: event.target.value === 'TIME' ? '08:00' : 'APPOINTMENT_TIME' })
            }
          >
            <option value="APPOINTMENT_TIME">The appointment time</option>
            <option value="TIME">A set time of day</option>
          </Select>
        </Field>
        {fixed && (
          <Field label="Time">
            <input type="time" value={rule.at} onChange={(event) => onChange({ ...rule, at: event.target.value })} />
          </Field>
        )}
      </div>
      <Field label="Subject">
        <input
          maxLength={200}
          value={rule.subject}
          onChange={(event) => onChange({ ...rule, subject: event.target.value })}
        />
      </Field>
      <Field label="Message">
        <textarea
          rows={4}
          maxLength={5000}
          value={rule.body}
          onChange={(event) => onChange({ ...rule, body: event.target.value })}
        />
      </Field>
    </fieldset>
  );
}

/** Company settings section: schedules and templates for visit and assessment reminders. */
export function AppointmentReminderSettingsPanel({
  refresh,
  notify,
}: {
  refresh: number;
  notify: (message: string) => void;
}) {
  const resource = useResource<AppointmentReminderSettings>('appointment-reminder-settings', refresh);
  const [draft, setDraft] = useState<AppointmentReminderSettings | null>(null);
  const settings = draft ?? resource.data;
  const canEdit = !!settings?.capabilities.canEdit;
  const update = (kind: 'visit' | 'assessment', index: number, rule: AppointmentRule) =>
    settings && setDraft({ ...settings, [kind]: settings[kind].map((item, i) => (i === index ? rule : item)) });
  return (
    <section className="card">
      <SectionTitle
        title="Assessment and visit reminders"
        description={`Email reminders before scheduled appointments, in ${settings?.timeZone ?? 'the company time zone'}. ${mailWhere()}`}
      />
      {resource.loading && !settings ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        settings &&
        (() => {
          const body = (
            <>
              <p className="reminder-help">
                Variables: {settings.tokens.map((token) => `{{${token}}}`).join(', ')}. Clients and contacts can be
                excluded with “Allow upcoming assessment and visit reminders” on their profile. A reschedule cancels
                reminders tied to the old time; a reminder that is already overdue when an appointment is booked is sent
                right away (only the latest one).
              </p>
              <div className="appointment-rule-grid">
                <div>
                  <h3>Visits</h3>
                  {settings.visit.map((rule, index) => (
                    <RuleFields
                      key={rule.slot}
                      prefix="Visit"
                      rule={rule}
                      disabled={!canEdit}
                      onChange={(next) => update('visit', index, next)}
                    />
                  ))}
                </div>
                <div>
                  <h3>Assessments</h3>
                  {settings.assessment.map((rule, index) => (
                    <RuleFields
                      key={rule.slot}
                      prefix="Assessment"
                      rule={rule}
                      disabled={!canEdit}
                      onChange={(next) => update('assessment', index, next)}
                    />
                  ))}
                </div>
              </div>
            </>
          );
          // Office users read the schedule; only administrators get a save action.
          return canEdit ? (
            <Form
              submitLabel="Save appointment reminders"
              onSubmit={async () => {
                await save(
                  'appointment-reminder-settings',
                  { version: settings.version, visit: settings.visit, assessment: settings.assessment },
                  'PATCH',
                );
                setDraft(null);
                notify('Appointment reminders saved.');
              }}
            >
              {body}
            </Form>
          ) : (
            <div className="form-fields">
              {body}
              <p className="reminder-help">Only administrators can change appointment reminders.</p>
            </div>
          );
        })()
      )}
    </section>
  );
}

function RemindersDialog({
  kind,
  id,
  onClose,
  notify,
}: {
  kind: AppointmentKind;
  id: string;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const path = `${kind === 'VISIT' ? 'visits' : 'assessments'}/${id}/reminders`;
  const resource = useResource<AppointmentReminderDetail>(path);
  const [sending, setSending] = useState(false);
  const detail = resource.data;
  return (
    <Modal
      title={kind === 'VISIT' ? 'Visit reminders' : 'Assessment reminders'}
      subtitle={
        detail
          ? `${date(detail.startAt, { weekday: 'long', month: 'short', day: 'numeric' })} ${detail.anytime ? '· anytime' : `at ${time(detail.startAt)}`} · ${detail.timeZone}`
          : undefined
      }
      onClose={onClose}
      wide
    >
      {resource.loading && !detail ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        detail && (
          <>
            {detail.clientConfirmedAt && (
              <div className="info-note appointment-confirmed">
                The client confirmed this appointment on {date(detail.clientConfirmedAt)}.
              </div>
            )}
            <h3 className="appointment-heading">Scheduled reminders</h3>
            <ul className="appointment-plan">
              {detail.planned.map((item) => (
                <li key={item.slot}>
                  <strong>Reminder {item.slot}</strong>
                  <span>{item.dueLocal ?? '—'}</span>
                  <small>{plannedStateLabel(item.state)}</small>
                </li>
              ))}
            </ul>
            <h3 className="appointment-heading">Recipients</h3>
            {detail.recipients.length ? (
              <ul className="appointment-recipients">
                {detail.recipients.map((email) => (
                  <li key={email}>{email}</li>
                ))}
              </ul>
            ) : (
              <p className="reminder-help">No client or contact address accepts appointment reminders.</p>
            )}
            <h3 className="appointment-heading">History</h3>
            {detail.history.length ? (
              <ul className="appointment-history">
                {detail.history.map((item) => (
                  <li key={item.id}>
                    <div>
                      <strong>
                        {item.manual ? 'Manual reminder' : `Reminder ${item.slot}`} · {item.subject}
                      </strong>
                      <small>
                        {date(item.createdAt)} {time(item.createdAt)} · for {date(item.appointmentStartAt)}{' '}
                        {time(item.appointmentStartAt)} · {item.recipients.length} recipient
                        {item.recipients.length === 1 ? '' : 's'}
                      </small>
                    </div>
                    <span>{historyStateLabel(item)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="reminder-help">No reminder has been queued for this appointment yet.</p>
            )}
            {detail.capabilities.canSendManual &&
              (sending ? (
                <Form
                  submitLabel="Send reminder"
                  onCancel={() => setSending(false)}
                  onSubmit={async (data) => {
                    await save(path, { subject: optional(data, 'subject'), body: optional(data, 'body') });
                    setSending(false);
                    resource.reload();
                    notify(`Reminder ${mailQueued()}.`);
                  }}
                >
                  <p className="confirm-copy">
                    Send a reminder now, in addition to any scheduled ones. Leave the fields empty to use the first
                    reminder template.
                  </p>
                  <Field label="Subject">
                    <input name="subject" maxLength={200} placeholder="Template subject" />
                  </Field>
                  <Field label="Message">
                    <textarea name="body" rows={4} maxLength={5000} placeholder="Template message" />
                  </Field>
                </Form>
              ) : (
                <div className="form-footer">
                  <Button variant="secondary" onClick={() => setSending(true)}>
                    <Send size={15} />
                    Send a reminder now
                  </Button>
                </div>
              ))}
          </>
        )
      )}
    </Modal>
  );
}

/** Office users open an appointment's reminder plan and history; administrators can send one manually. */
export function AppointmentRemindersButton({
  kind,
  id,
  user,
  notify,
}: {
  kind: AppointmentKind;
  id: string;
  user: User;
  notify: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // Reminder history is client communication; field users and office users without it see no button.
  if (!can(user, { switch: 'clientCommunications' })) return null;
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        <BellRing size={14} />
        Reminders
      </Button>
      {open && <RemindersDialog kind={kind} id={id} notify={notify} onClose={() => setOpen(false)} />}
    </>
  );
}

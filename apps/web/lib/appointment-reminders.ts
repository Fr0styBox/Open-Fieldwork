// Assessment and visit reminders. The API plans and sends reminders; these helpers only word their states.
import { mailQueued } from './mail-delivery';
export type AppointmentKind = 'VISIT' | 'ASSESSMENT';
export type AppointmentRule = {
  slot: 1 | 2;
  enabled: boolean;
  daysBefore: number;
  at: string;
  subject: string;
  body: string;
};
export type AppointmentReminderSettings = {
  version: number;
  timeZone: string;
  visit: AppointmentRule[];
  assessment: AppointmentRule[];
  tokens: string[];
  channel: string;
  capabilities: { canEdit: boolean };
};
export type AppointmentReminderHistory = {
  id: string;
  slot: number;
  manual: boolean;
  appointmentStartAt: string;
  dueAt: string | null;
  state: string;
  reason: string | null;
  recipients: string[];
  subject: string;
  createdAt: string;
  updatedAt: string;
};
export type AppointmentReminderDetail = {
  kind: AppointmentKind;
  id: string;
  status: string;
  startAt: string;
  anytime?: boolean;
  timeZone: string;
  recipients: string[];
  planned: { slot: number; enabled: boolean; dueAt: string | null; dueLocal: string | null; state: string }[];
  history: AppointmentReminderHistory[];
  clientConfirmedAt: string | null;
  capabilities: { canSendManual: boolean };
};

export function timingSummary(rule: Pick<AppointmentRule, 'daysBefore' | 'at'>) {
  const days =
    rule.daysBefore === 0 ? 'On the day' : rule.daysBefore === 1 ? '1 day before' : `${rule.daysBefore} days before`;
  return rule.at === 'APPOINTMENT_TIME' ? `${days}, at the appointment time` : `${days} at ${rule.at}`;
}

const planned: Record<string, string> = {
  UPCOMING: 'Scheduled',
  DISABLED: 'Off in settings',
  NOT_BEFORE_START: 'Not sent: due after the start',
  NOT_SCHEDULED: 'Not sent: appointment not upcoming',
  DELIVERED_LOCAL: 'Captured in the local test mailbox',
  DELIVERED: 'Sent',
  FAILED: 'Delivery failed',
  CANCELED: 'Cancelled',
  SKIPPED: 'Skipped',
};
// A queued reminder is worded by how email leaves this Open Fieldwork installation.
export const plannedStateLabel = (state: string) =>
  state === 'QUEUED' ? `${mailQueued()[0].toUpperCase()}${mailQueued().slice(1)}` : (planned[state] ?? state);

const reasons: Record<string, string> = {
  RESCHEDULED: 'the appointment was rescheduled',
  APPOINTMENT_CLOSED: 'the appointment is no longer scheduled',
  APPOINTMENT_STARTED: 'the appointment had started',
  NO_ELIGIBLE_RECIPIENTS: 'no address accepts appointment reminders',
  OLDER_MISSED_SLOT: 'a later reminder was due',
  NOT_QUEUED: 'it was no longer queued',
};
export function historyStateLabel(item: Pick<AppointmentReminderHistory, 'state' | 'reason'>) {
  const label = plannedStateLabel(item.state);
  const why = item.reason && reasons[item.reason];
  return why ? `${label} because ${why}` : item.reason && item.state === 'FAILED' ? `${label} (${item.reason})` : label;
}

/** Portal: an upcoming scheduled visit that the client has not confirmed yet can be confirmed. */
/** An anytime visit can be confirmed until its day ends; unscheduled visits never appear in the portal. */
export const canConfirmVisit = (
  visit: {
    status: string;
    startAt: string | null;
    endAt?: string | null;
    anytime?: boolean;
    clientConfirmedAt?: string | null;
  },
  now = Date.now(),
) =>
  visit.status === 'SCHEDULED' &&
  !visit.clientConfirmedAt &&
  !!visit.startAt &&
  new Date((visit.anytime ? visit.endAt : null) ?? visit.startAt).getTime() > now;

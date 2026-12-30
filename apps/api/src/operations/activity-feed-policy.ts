// Which audit entries the feed shows, under which notification type, how
// each reads, and who may see which types. Pure rules; activity-feed.ts reads the audit log and the records.
import { effectivePermissions, notesAtLeast, viewsArea, type NoteKind, type RecordArea } from '../common/permissions';

/** The notification types a person can hide. */
export const feedTypes = [
  'CLIENTS',
  'REQUESTS',
  'QUOTES',
  'JOBS',
  'VISITS',
  'INVOICES',
  'PAYMENTS',
  'NOTES',
  'JOB_COSTS',
  'TIMESHEETS',
] as const;
export type FeedType = (typeof feedTypes)[number];
/** The most recent 100 notifications when unfiltered; the type toggles narrow those. */
export const FEED_SIZE = 100;

type Meta = Record<string, unknown>;
/**
 * `summary` follows the person's name; `{item}` becomes the record ("quote #12"). `by`: who acts — a team member (the
 * default), the client (client hub and online forms) or nobody (Open Fieldwork itself, as for profit alerts).
 */
export type FeedRule = { type: FeedType; summary: string; by?: 'client' | 'system'; when?: (meta: Meta) => boolean };

/** The events Open Fieldwork records. Quote first views are not tracked. */
export const feedRules: Record<string, FeedRule> = {
  'client.created': { type: 'CLIENTS', summary: 'created {item}' },
  'client.archived': { type: 'CLIENTS', summary: 'archived {item}' },
  'client.reactivated': { type: 'CLIENTS', summary: 'unarchived {item}' },
  'client.deleted': { type: 'CLIENTS', summary: 'deleted {item}' },
  'client_import.completed': { type: 'CLIENTS', summary: 'imported clients from a CSV file' },
  // Opening WhatsApp is all Open Fieldwork knows; it never says a message was sent.
  'whatsapp.opened': { type: 'CLIENTS', summary: 'opened WhatsApp for {item}' },
  'request.created': { type: 'REQUESTS', summary: 'created {item}' },
  'request.portal_created': { type: 'REQUESTS', summary: 'submitted {item} in the client hub', by: 'client' },
  'request.submitted_online': { type: 'REQUESTS', summary: 'submitted {item} online', by: 'client' },
  'request.booked_online': { type: 'REQUESTS', summary: 'booked {item} online', by: 'client' },
  'request.converted': { type: 'REQUESTS', summary: 'converted {item}' },
  'quote.created': { type: 'QUOTES', summary: 'created {item}' },
  'quote.send': { type: 'QUOTES', summary: 'sent {item}' },
  'quote.request_reapproval': { type: 'QUOTES', summary: 'sent {item} for approval again' },
  'quote.approve': { type: 'QUOTES', summary: 'recorded approval of {item}' },
  'quote.portal_approved': { type: 'QUOTES', summary: 'approved {item}', by: 'client' },
  'quote.request_changes': { type: 'QUOTES', summary: 'recorded changes requested on {item}' },
  'quote.portal_changes_requested': { type: 'QUOTES', summary: 'asked for changes to {item}', by: 'client' },
  'quote.converted': { type: 'QUOTES', summary: 'converted {item} to a job' },
  'quote.archive': { type: 'QUOTES', summary: 'archived {item}' },
  'job.created': { type: 'JOBS', summary: 'created {item}' },
  'job.deleted': { type: 'JOBS', summary: 'deleted {item}' },
  // A visit edit records its status every time; only the change to completed carries `completed`.
  'visit.updated': { type: 'VISITS', summary: 'completed a visit on {item}', when: (meta) => meta.completed === true },
  'visit.portal_confirmed': { type: 'VISITS', summary: 'confirmed a visit on {item}', by: 'client' },
  // Completing with required checklist answers missing "creates an activity notification".
  'checklist.completion_override': {
    type: 'VISITS',
    summary: 'completed a visit with missing checklist answers on {item}',
  },
  'invoice.created': { type: 'INVOICES', summary: 'created {item}' },
  'invoice.issued': { type: 'INVOICES', summary: 'sent {item}' },
  'invoice.voided': { type: 'INVOICES', summary: 'voided {item}' },
  // Collection follow-up closed or reopened (the invoice and its balance are unchanged).
  'invoice.collection_follow_up_closed': { type: 'INVOICES', summary: 'closed collection follow-up on {item}' },
  'invoice.collection_follow_up_reopened': { type: 'INVOICES', summary: 'reopened collection follow-up on {item}' },
  // A draft that was never sent, deleted.
  'invoice.deleted': { type: 'INVOICES', summary: 'deleted draft {item}' },
  'deposit.recorded': { type: 'PAYMENTS', summary: 'collected a deposit' },
  'deposit.applied': { type: 'PAYMENTS', summary: 'applied a deposit to {item}' },
  'deposit.removed': { type: 'PAYMENTS', summary: 'removed a deposit from {item}' },
  'deposit.voided': { type: 'PAYMENTS', summary: 'voided a deposit' },
  // A deposit's details corrected, and part of its credit returned to the client.
  'deposit.edited': { type: 'PAYMENTS', summary: 'corrected a deposit' },
  'deposit.refunded': { type: 'PAYMENTS', summary: 'refunded deposit credit' },
  'payment.recorded': { type: 'PAYMENTS', summary: 'recorded a payment on {item}' },
  'client_payment.recorded': { type: 'PAYMENTS', summary: 'recorded a payment for several invoices' },
  'payment.refunded': { type: 'PAYMENTS', summary: 'refunded a payment on {item}' },
  'note.created': { type: 'NOTES', summary: 'added a note to {item}' },
  'note.deleted': { type: 'NOTES', summary: 'deleted a note on {item}' },
  'job.profit_alert': {
    type: 'JOB_COSTS',
    summary: '{item} dropped below your minimum profit threshold',
    by: 'system',
  },
  'time.started': { type: 'TIMESHEETS', summary: 'clocked in' },
  'time.stopped': { type: 'TIMESHEETS', summary: 'clocked out' },
};

/** The rule for an audit entry, or null when the feed leaves it out. */
export function feedRule(action: string, metadata: unknown): FeedRule | null {
  const rule = Object.prototype.hasOwnProperty.call(feedRules, action) ? feedRules[action] : undefined;
  if (!rule) return null;
  const meta = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Meta) : {};
  return !rule.when || rule.when(meta) ? rule : null;
}

/** The actions of the given types, for the audit query. */
export const actionsOf = (types: readonly FeedType[]) =>
  Object.keys(feedRules).filter((action) => types.includes(feedRules[action].type));

/** How an entry reads after the person's name, with variants the audit details choose. */
export function summaryOf(action: string, metadata: unknown, item: string | null) {
  const meta = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Meta) : {};
  let summary = feedRules[action]?.summary ?? action;
  if (action === 'invoice.issued' && meta.delivery === 'MARKED_SENT') summary = 'marked {item} as sent';
  if (action === 'deposit.recorded' && item) summary = 'collected a deposit on {item}';
  if ((action === 'time.started' || action === 'time.stopped') && item) summary = `${summary} on {item}`;
  if (action === 'request.converted' && (meta.target === 'quote' || meta.target === 'job'))
    summary = `converted {item} to a ${meta.target}`;
  if (action === 'checklist.completion_override' && meta.target === 'ASSESSMENT')
    summary = 'completed an assessment with missing checklist answers on {item}';
  const text = summary.replace('{item}', item ?? 'a record');
  return feedRules[action]?.by === 'system' ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

type Actor = { role: string; permissions?: unknown };
/**
 * Only people who may view clients (with clients on their menu) see the feed, and each type follows its own
 * permission: job and visit entries need jobs, payments and deposits need invoices, notes need "view all notes",
 * profit alerts need job costing and clock-ins need everyone's timesheets. Null: no feed (field staff keep mentions).
 */
export function feedAccess(actor: Actor): FeedType[] | null {
  if (actor.role !== 'ADMIN' && actor.role !== 'OFFICE') return null;
  const admin = actor.role === 'ADMIN',
    p = effectivePermissions(actor);
  if (!admin && (!viewsArea(actor, 'clients') || !p.menu.clients)) return null;
  const allowed: Record<FeedType, boolean> = {
    CLIENTS: true,
    REQUESTS: viewsArea(actor, 'requests'),
    QUOTES: viewsArea(actor, 'quotes'),
    JOBS: viewsArea(actor, 'jobs'),
    VISITS: viewsArea(actor, 'jobs'),
    INVOICES: viewsArea(actor, 'invoices'),
    PAYMENTS: viewsArea(actor, 'invoices'),
    NOTES: admin || notesAtLeast(p.notes, 'VIEW_ALL'),
    JOB_COSTS: admin || p.jobCosting,
    TIMESHEETS: admin || p.timesheets === 'ALL',
  };
  return feedTypes.filter((type) => allowed[type]);
}

const noteArea: Record<NoteKind, RecordArea> = {
  CLIENT: 'clients',
  REQUEST: 'requests',
  QUOTE: 'quotes',
  JOB: 'jobs',
  INVOICE: 'invoices',
};
/** Note activity also needs permission to view the item the note is on. */
export const seesNoteOn = (actor: Actor, kind: NoteKind) => actor.role === 'ADMIN' || viewsArea(actor, noteArea[kind]);

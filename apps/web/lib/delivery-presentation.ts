import type { DeliveryGroup, DeliveryOutcome, LabelFormat, PlannedDelivery } from './delivery-types';

export const deliveryGroupLabels: Record<DeliveryGroup, string> = {
  DRAFT: 'Draft',
  AWAITING_PAYMENT: 'Awaiting payment',
  PAST_DUE: 'Past due',
};
export const labelFormatLabels: Record<LabelFormat, string> = {
  AVERY_5160: 'Avery 5160 (Letter, 30 per sheet)',
  AVERY_7160: 'Avery 7160 (A4, 21 per sheet)',
  ENVELOPE_10: '#10 envelopes (one per client)',
};
const planned: Record<PlannedDelivery, string> = {
  ISSUE_AND_EMAIL: 'Issue and email',
  EMAIL: 'Email',
  PRINT: 'Print',
  SKIP: 'Skipped',
};
const outcomes: Record<DeliveryOutcome, string> = {
  ISSUED_AND_QUEUED: 'Issued and queued',
  QUEUED: 'Queued',
  PRINTED: 'Printed',
  SKIPPED: 'Skipped',
};
const reasons: Record<string, string> = {
  NO_EMAIL_RECIPIENTS: 'No billing email address for this invoice',
  TOO_MANY_RECIPIENTS: 'More than 100 billing recipients; update client contacts first',
  NOT_DELIVERABLE_STATUS: 'Paid, void or no balance due',
  DRAFT_NOT_PRINTABLE: 'Drafts are not printed; issue or email them first',
};

export const plannedDeliveryLabel = (value: PlannedDelivery) => planned[value];
export const deliveryOutcomeLabel = (value: DeliveryOutcome) => outcomes[value];
export const deliveryReason = (code: string | null) => (code ? reasons[code] || 'Not delivered' : '');

/** Select or clear a whole group without exceeding the per-run limit; reports when the limit cut the selection. */
export function toggleDeliveryGroup(selected: string[], groupIds: string[], checked: boolean, limit = 100) {
  if (!checked) return { selected: selected.filter((id) => !groupIds.includes(id)), capped: false };
  const next = [...selected];
  for (const id of groupIds) if (!next.includes(id) && next.length < limit) next.push(id);
  return { selected: next, capped: groupIds.some((id) => !next.includes(id)) };
}

export function deliveryActionLabel(method: 'EMAIL' | 'PRINT', count: number) {
  if (method === 'PRINT')
    return count === 1 ? 'Create print files for 1 invoice' : `Create print files for ${count} invoices`;
  return count === 1 ? 'Send 1 invoice email' : `Send ${count} invoice emails`;
}

/** Plain review summary for an email run; only non-zero counts are mentioned and first emails are not called re-sends. */
/** `files`: files from the invoice's notes going with a single invoice's email. */
export function emailReviewSummary(
  summary: { issueAndEmail: number; email: number; remindersStarted: number; skip: number },
  attachPdf: boolean,
  files = 0,
) {
  const count = (value: number, singular: string, plural: string) => `${value} ${value === 1 ? singular : plural}`;
  const parts: string[] = [],
    again = summary.email - summary.remindersStarted;
  if (summary.issueAndEmail)
    parts.push(`${count(summary.issueAndEmail, 'draft', 'drafts')} will be issued and emailed`);
  if (summary.remindersStarted)
    parts.push(
      `${count(summary.remindersStarted, 'invoice never emailed before', 'invoices never emailed before')} will be emailed and start ${summary.remindersStarted === 1 ? 'its' : 'their'} payment reminders`,
    );
  if (again)
    parts.push(
      `${count(again, 'invoice', 'invoices')} will be emailed again without restarting ${again === 1 ? 'its' : 'their'} payment reminders`,
    );
  const text = parts.length ? `${parts.join('; ')}.` : 'Nothing will be emailed.';
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} ${files ? `${attachPdf ? 'The email attaches its invoice PDF and' : 'The email attaches'} ${count(files, 'file', 'files')} from the invoice's notes${attachPdf ? '' : ', without the PDF'}.` : attachPdf ? 'Each email attaches its invoice PDF.' : 'PDFs are not attached.'}${summary.skip ? ` ${count(summary.skip, 'invoice', 'invoices')} will be skipped.` : ''}`;
}

/** Result headline for an email run; drafts are mentioned only when some were issued. */
export function emailResultSummary(summary: { issuedAndQueued: number; queued: number; skipped: number }) {
  const emails = summary.issuedAndQueued + summary.queued;
  const parts = [`${emails} ${emails === 1 ? 'email' : 'emails'} queued`];
  if (summary.issuedAndQueued)
    parts.push(`${summary.issuedAndQueued} ${summary.issuedAndQueued === 1 ? 'draft' : 'drafts'} issued first`);
  if (summary.skipped) parts.push(`${summary.skipped} skipped`);
  return `${parts.join('; ')}.`;
}

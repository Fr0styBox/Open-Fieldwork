import type { BatchSelection, ClientInvoiceJob } from './batch-invoicing-types';
import type { InvoicingJob, InvoicingReminder } from './invoicing-types';
import { invoicingRefs } from './invoicing-presentation';

/** Map explicitly reviewed due reminders to API selections without inventing coverage. */
export function dueBatchSelections(reminders: InvoicingReminder[], jobs: InvoicingJob[]): BatchSelection[] {
  if (!reminders.length) throw new Error('Select at least one due reminder.');
  if (reminders.length > 100) throw new Error('Select up to 100 reminders per batch.');
  if (reminders.some((row) => row.state !== 'OPEN' || !['DUE', 'OVERDUE'].includes(row.dueClass || '')))
    throw new Error(
      'Batch review requires open reminders due today or earlier. Open a future reminder individually to prepare its invoice.',
    );
  const jobIds = [...new Set(reminders.map((row) => row.jobId))].sort();
  if (jobIds.length > 25) throw new Error('Select up to 25 jobs per batch.');
  return jobIds.map((jobId) => {
    const job = jobs.find((row) => row.id === jobId);
    if (!job) throw new Error('A selected job is unavailable. Refresh the queue and select it again.');
    const rows = reminders.filter((row) => row.jobId === jobId);
    if (!job.recurring) return { jobId, kind: 'ONE_OFF', reminders: invoicingRefs(rows) };
    if (job.billingBasis === 'PER_VISIT') return { jobId, kind: 'PER_VISIT', reminders: invoicingRefs(rows) };
    if (job.billingBasis !== 'FIXED_PERIOD')
      throw new Error(`Set up recurring billing for job #${job.number} before batch review.`);
    const periods: Extract<BatchSelection, { kind: 'FIXED_PERIOD' }>['periods'] = [];
    for (const row of rows) {
      if (row.coverage !== 'PERIOD' || !row.periodStart || !row.periodEnd)
        throw new Error(`Job #${job.number} needs a reminder with explicit fixed-period coverage.`);
      const existing = periods.find(
        (period) => period.periodStart === row.periodStart && period.periodEnd === row.periodEnd,
      );
      if (existing) existing.reminders = invoicingRefs([...(existing.reminders || []), row]);
      else periods.push({ periodStart: row.periodStart, periodEnd: row.periodEnd, reminders: invoicingRefs([row]) });
    }
    return { jobId, kind: 'FIXED_PERIOD', periods: periods.sort((a, b) => a.periodStart.localeCompare(b.periodStart)) };
  });
}

/** Changed scope must not silently reuse a previous checklist omission acknowledgment. */
export function resetBatchAcknowledgments(selections: BatchSelection[]): BatchSelection[] {
  return selections.map((selection) =>
    selection.kind === 'PER_VISIT' && selection.completeVisits
      ? { ...selection, completeVisits: selection.completeVisits.map((visit) => ({ ...visit, completeAnyway: false })) }
      : selection,
  );
}

export function invoiceAmountsEditable(record: {
  status: string;
  pricingMode?: string;
  billingBasis?: string | null;
  capabilities?: { canEditAmounts: boolean };
}) {
  if (record.status !== 'DRAFT' || record.pricingMode === 'SOURCE_SUM') return false;
  return record.capabilities?.canEditAmounts ?? !record.billingBasis;
}

/** Batch counts read naturally for one item: "1 visit", "2 visits". */
export function countLabel(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Client-profile chooser rows; the server decides eligibility and builds each selection. */
export function clientInvoiceSelections(
  jobs: ClientInvoiceJob[],
  selectedIds: string[],
  maxJobs = 25,
): BatchSelection[] {
  if (!selectedIds.length) throw new Error('Select at least one job to invoice.');
  if (selectedIds.length > maxJobs) throw new Error(`Select up to ${maxJobs} jobs per invoice review.`);
  return selectedIds.map((id) => {
    const job = jobs.find((row) => row.id === id);
    if (!job?.selection)
      throw new Error(
        job
          ? `Job #${job.number} cannot be invoiced here: ${job.unavailableReason || 'unavailable'}.`
          : 'A selected job is no longer listed. Reload the job list.',
      );
    return job.selection;
  });
}

/** A job whose installment invoice is past due reads 'Late payment'. */
export function clientInvoiceLabels(
  job: Pick<ClientInvoiceJob, 'category' | 'lateVisitCount'> & { latePaymentInvoices?: number[] },
) {
  const late = job.category === 'LATE_PAYMENT' || !!job.latePaymentInvoices?.length;
  return [
    ...(job.category === 'REQUIRES_INVOICING'
      ? ['Requires invoicing']
      : job.category === 'ACTION_REQUIRED'
        ? ['Action required']
        : []),
    ...(late ? ['Late payment'] : []),
    ...(job.lateVisitCount ? ['Late'] : []),
  ];
}

/** What the review will bill, stated as facts; exact amounts come from the server preview. */
export function clientInvoiceWork(
  job: Pick<
    ClientInvoiceJob,
    'recurring' | 'billingBasis' | 'completedUnbilledVisitCount' | 'lateVisitCount' | 'selection'
  >,
) {
  if (!job.recurring) return 'Whole job';
  if (job.billingBasis === 'FIXED_PERIOD')
    return job.selection?.kind === 'FIXED_PERIOD'
      ? countLabel(job.selection.periods.length, 'due billing period')
      : 'Fixed-price billing';
  if (job.billingBasis !== 'PER_VISIT') return 'Recurring billing not set up';
  return [
    countLabel(job.completedUnbilledVisitCount, 'completed visit'),
    ...(job.lateVisitCount ? [`${countLabel(job.lateVisitCount, 'late visit')} not completed`] : []),
  ].join(' · ');
}

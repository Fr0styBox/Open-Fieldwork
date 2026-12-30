import { Prisma } from '@prisma/client';
import { Tx } from '../invoicing/invoicing-hooks';
import { SourceAddress } from './billing-ledger';
import { localDate } from '../time/time-policy';

/**
 * Client-profile invoicing eligibility. There are three groups: Requires Invoicing (an overdue reminder), Action
 * Required (still active, no upcoming visits) without a reminder, and jobs with a Late payment-schedule installment.
 * Selections mirror the batch contract so preview/create stay server-owned. A job whose installment invoice is issued
 * and past its company-local due date is listed as LATE_PAYMENT, display only: installments stay billed from the
 * job's schedule, so nothing is combined or billed twice.
 */
export type ClientInvoiceCategory = 'REQUIRES_INVOICING' | 'ACTION_REQUIRED' | 'LATE_PAYMENT';
type Ref = { id: string; version: number };
export type DueReminder = Ref & { dueDate: string; coverage: string; periodStart: Date | null; periodEnd: Date | null };
export type ClientJobSelection =
  | { jobId: string; kind: 'ONE_OFF'; reminders?: Ref[] }
  | { jobId: string; kind: 'PER_VISIT'; reminders?: Ref[] }
  | { jobId: string; kind: 'FIXED_PERIOD'; periods: { periodStart: string; periodEnd: string; reminders: Ref[] }[] };
export type ClientJobFacts = {
  id: string;
  status: string;
  recurring: boolean;
  billingBasis: string;
  invoiced: boolean;
  /** Billed by a payment schedule. */ scheduled?: boolean;
  /** Numbers of its installment invoices issued and past due. */ latePaymentInvoices?: number[];
  openReminderCount: number;
  dueReminders: DueReminder[];
  upcomingVisitCount: number;
  lateVisitCount: number;
  completedUnbilledVisitCount: number;
};
export type ClientJobClass = {
  category: ClientInvoiceCategory | null;
  selection: ClientJobSelection | null;
  unavailableReason: string | null;
};
export const clientInvoiceLimits = { candidates: 500, items: 100, remindersPerJob: 100, periodsPerJob: 25 } as const;

const refsOf = (rows: DueReminder[]) => rows.map(({ id, version }) => ({ id, version }));
export function classifyClientInvoiceJob(job: ClientJobFacts): ClientJobClass {
  const hidden: ClientJobClass = { category: null, selection: null, unavailableReason: null };
  if (job.status !== 'ACTIVE' && job.status !== 'COMPLETED') return hidden;
  const late = job.scheduled && !job.recurring ? (job.latePaymentInvoices ?? []) : [];
  const category: ClientInvoiceCategory | null = job.dueReminders.length
    ? 'REQUIRES_INVOICING'
    : job.status === 'ACTIVE' && !job.openReminderCount && !job.upcomingVisitCount
      ? 'ACTION_REQUIRED'
      : late.length
        ? 'LATE_PAYMENT'
        : null;
  if (!category) return hidden;
  const unavailable = (reason: string): ClientJobClass => ({ category, selection: null, unavailableReason: reason });
  if (job.dueReminders.length > clientInvoiceLimits.remindersPerJob)
    return unavailable('More than 100 reminders are due; invoice this job from the invoicing queue');
  const refs = refsOf(job.dueReminders);
  if (!job.recurring) {
    if (job.scheduled)
      return unavailable(
        late.length
          ? `Installment invoice ${late.map((n) => `#${n}`).join(', ')} is past due. Collect it, or create the next installment from the job; installments are not combined`
          : 'This job is billed by its payment schedule; create its next installment from the job',
      );
    if (job.invoiced)
      return category === 'REQUIRES_INVOICING'
        ? unavailable('This one-off job is already invoiced; resolve its reminder from the invoicing queue')
        : hidden;
    if (job.dueReminders.some((r) => r.coverage !== 'JOB'))
      return unavailable('A due reminder covers individual visits; open this job to invoice it');
    return {
      category,
      selection: { jobId: job.id, kind: 'ONE_OFF', ...(refs.length ? { reminders: refs } : {}) },
      unavailableReason: null,
    };
  }
  if (job.billingBasis === 'PER_VISIT') {
    if (category === 'ACTION_REQUIRED' && !job.completedUnbilledVisitCount && !job.lateVisitCount) return hidden;
    return {
      category,
      selection: { jobId: job.id, kind: 'PER_VISIT', ...(refs.length ? { reminders: refs } : {}) },
      unavailableReason: null,
    };
  }
  if (job.billingBasis === 'FIXED_PERIOD') {
    if (category === 'ACTION_REQUIRED')
      return unavailable("Choose fixed billing periods from this job's invoicing plan");
    if (job.dueReminders.some((r) => r.coverage !== 'PERIOD' || !r.periodStart || !r.periodEnd))
      return unavailable('A due reminder has no fixed billing period; open this job to invoice it');
    const periods = new Map<string, { periodStart: string; periodEnd: string; reminders: Ref[] }>();
    for (const row of job.dueReminders) {
      const periodStart = row.periodStart!.toISOString(),
        periodEnd = row.periodEnd!.toISOString(),
        key = `${periodStart}/${periodEnd}`;
      const period = periods.get(key) ?? { periodStart, periodEnd, reminders: [] };
      period.reminders.push({ id: row.id, version: row.version });
      periods.set(key, period);
    }
    if (periods.size > clientInvoiceLimits.periodsPerJob)
      return unavailable('More than 25 billing periods are due; invoice this job from the invoicing queue');
    return {
      category,
      selection: {
        jobId: job.id,
        kind: 'FIXED_PERIOD',
        periods: [...periods.values()].sort((a, b) => a.periodStart.localeCompare(b.periodStart)),
      },
      unavailableReason: null,
    };
  }
  return unavailable('Set up recurring billing for this job before invoicing it');
}

export type ClientInvoiceJob = ClientJobClass & {
  id: string;
  number: number;
  title: string;
  status: string;
  propertyId: string | null;
  serviceAddress: SourceAddress | null;
  billingBasis: string;
  recurring: boolean;
  totalCents: number | null;
  dueReminders: DueReminder[];
  lateVisitCount: number;
  completedUnbilledVisitCount: number;
  lastVisitAt: Date | null;
  /** Installment invoices issued and past due (display only). */ latePaymentInvoices: number[];
};
/** Classify a client's candidate jobs in one consistent read. `jobIds` narrows the read for create-time revalidation. */
export async function clientInvoiceJobs(
  tx: Tx,
  companyId: string,
  clientId: string,
  today: string,
  now: Date,
  jobIds?: string[],
) {
  const jobs = await tx.job.findMany({
    where: { companyId, clientId, status: { in: ['ACTIVE', 'COMPLETED'] }, ...(jobIds ? { id: { in: jobIds } } : {}) },
    orderBy: [{ number: 'desc' }, { id: 'asc' }],
    take: clientInvoiceLimits.candidates + 1,
    select: {
      id: true,
      number: true,
      title: true,
      status: true,
      propertyId: true,
      billingBasis: true,
      recurringRule: true,
      totalCents: true,
      property: { select: { name: true, address: true, city: true, postalCode: true } },
      invoicingReminders: {
        where: { state: 'OPEN', dueDate: { lte: today } },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        take: clientInvoiceLimits.remindersPerJob + 1,
        select: { id: true, version: true, dueDate: true, coverage: true, periodStart: true, periodEnd: true },
      },
      _count: {
        select: {
          invoicingReminders: { where: { state: 'OPEN' } },
          invoices: { where: { status: { not: 'VOID' } } },
          invoiceJobs: { where: { invoice: { status: { not: 'VOID' } } } },
          installments: true,
        },
      },
    },
  });
  const truncated = jobs.length > clientInvoiceLimits.candidates,
    rows = jobs.slice(0, clientInvoiceLimits.candidates),
    ids = rows.map((j) => j.id);
  const counts = async (where: Prisma.VisitWhereInput) =>
    new Map(
      (
        await tx.visit.groupBy({
          by: ['jobId'],
          where: { companyId, jobId: { in: ids }, ...where },
          _count: { _all: true },
        })
      ).map((r) => [r.jobId, r._count._all]),
    );
  const unfinished: Prisma.VisitWhereInput = { status: { in: ['SCHEDULED', 'IN_PROGRESS'] } };
  const upcoming = await counts({ ...unfinished, endAt: { gt: now } }),
    late = await counts({ ...unfinished, endAt: { lte: now }, invoiceVisit: { is: null } });
  const completed = await counts({ status: 'COMPLETED', invoiceVisit: { is: null } });
  // Installment invoices issued, unpaid and past their company-local due date.
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
  const overdue = await tx.invoice.findMany({
    where: {
      companyId,
      jobId: { in: ids },
      pricingMode: 'PROGRESS',
      status: { in: ['ISSUED', 'PARTIALLY_PAID'] },
      dueAt: { lt: now },
    },
    select: { jobId: true, number: true, dueAt: true, totalCents: true, paidCents: true },
    orderBy: { number: 'asc' },
  });
  const latePayments = new Map<string, number[]>();
  for (const invoice of overdue)
    if (
      invoice.jobId &&
      invoice.dueAt &&
      invoice.totalCents > invoice.paidCents &&
      localDate(invoice.dueAt, company.timeZone) < today
    )
      latePayments.set(invoice.jobId, [...(latePayments.get(invoice.jobId) ?? []), invoice.number]);
  const last = new Map(
    (
      await tx.visit.groupBy({
        by: ['jobId'],
        where: { companyId, jobId: { in: ids }, status: { not: 'CANCELLED' }, startAt: { lte: now } },
        _max: { startAt: true },
      })
    ).map((r) => [r.jobId, r._max.startAt]),
  );
  const items: ClientInvoiceJob[] = rows
    .map((job) => {
      const facts: ClientJobFacts = {
        id: job.id,
        status: job.status,
        recurring: !!job.recurringRule,
        billingBasis: job.billingBasis,
        invoiced: job._count.invoices + job._count.invoiceJobs > 0,
        scheduled: job._count.installments > 0,
        latePaymentInvoices: latePayments.get(job.id) ?? [],
        openReminderCount: job._count.invoicingReminders,
        dueReminders: job.invoicingReminders,
        upcomingVisitCount: upcoming.get(job.id) ?? 0,
        lateVisitCount: late.get(job.id) ?? 0,
        completedUnbilledVisitCount: completed.get(job.id) ?? 0,
      };
      return {
        ...classifyClientInvoiceJob(facts),
        latePaymentInvoices: facts.latePaymentInvoices ?? [],
        id: job.id,
        number: job.number,
        title: job.title,
        status: job.status,
        propertyId: job.propertyId,
        serviceAddress: job.property
          ? {
              name: job.property.name,
              address: job.property.address,
              city: job.property.city,
              postalCode: job.property.postalCode,
            }
          : null,
        billingBasis: job.billingBasis,
        recurring: facts.recurring,
        totalCents: facts.recurring ? null : job.totalCents,
        dueReminders: job.invoicingReminders.slice(0, clientInvoiceLimits.remindersPerJob),
        lateVisitCount: facts.lateVisitCount,
        completedUnbilledVisitCount: facts.completedUnbilledVisitCount,
        lastVisitAt: last.get(job.id) ?? null,
      };
    })
    .filter((row) => row.category);
  return { items, truncated };
}

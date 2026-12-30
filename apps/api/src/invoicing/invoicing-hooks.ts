import { Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { record } from '../common/prisma';
import { addDays, localDate } from '../time/time-policy';
import { coverageWindow, generateInvoicingWindows, monthEnd } from './invoicing-policy';
import { jobInvoiceWhere } from '../finance/billing-ledger';
import { dated } from '../scheduling/visit-schedule';
export type Tx = Prisma.TransactionClient;
export const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
export async function defaultAssignee(tx: Tx, companyId: string) {
  const settings = await tx.invoicingSettings.findUnique({ where: { companyId } });
  return settings?.defaultAssigneeId &&
    (await tx.user.findFirst({
      where: { id: settings.defaultAssigneeId, companyId, active: true, role: { in: ['ADMIN', 'OFFICE'] } },
      select: { id: true },
    }))
    ? settings.defaultAssigneeId
    : null;
}
export async function createInvoicingReminder(
  tx: Tx,
  actor: Actor,
  data: Omit<Prisma.InvoicingReminderUncheckedCreateInput, 'companyId' | 'createdById'>,
) {
  const existing = await tx.invoicingReminder.findUnique({
    where: { companyId_jobId_sourceKey: { companyId: actor.companyId, jobId: data.jobId, sourceKey: data.sourceKey } },
  });
  if (existing) return existing;
  const result = await tx.invoicingReminder.create({
    data: {
      ...data,
      companyId: actor.companyId,
      createdById: actor.id,
      assigneeId: data.assigneeId === undefined ? await defaultAssignee(tx, actor.companyId) : data.assigneeId,
    },
  });
  await record(tx, actor, 'invoicing.reminder_created', 'invoicingReminder', result.id, { after: json(result) });
  return result;
}
/**
 * Many reminders at once (calendar plans create up to 366): the same rules as createInvoicingReminder (an existing
 * company/job/sourceKey is kept, the default assignee applies when none is given, each new reminder is audited), with
 * one lookup, one insert and one audit insert instead of several round trips per reminder, so a full-year plan stays
 * well inside the serial transaction limit.
 */
/** The actor may be the hourly extension of a plan with no end date: no person, only its company. */
export async function createInvoicingReminders(
  tx: Tx,
  actor: Pick<Actor, 'companyId'> & { id: string | null },
  rows: Omit<Prisma.InvoicingReminderUncheckedCreateInput, 'companyId' | 'createdById'>[],
) {
  if (!rows.length) return;
  const keyOf = (row: { jobId: string; sourceKey: string }) => `${row.jobId}\u0000${row.sourceKey}`;
  const jobIds = [...new Set(rows.map((row) => row.jobId))];
  const existing = await tx.invoicingReminder.findMany({
    where: { companyId: actor.companyId, jobId: { in: jobIds }, sourceKey: { in: rows.map((row) => row.sourceKey) } },
    select: { jobId: true, sourceKey: true },
  });
  const seen = new Set(existing.map(keyOf));
  const fresh = rows.filter((row) => {
    const key = keyOf(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!fresh.length) return;
  const assignee = fresh.some((row) => row.assigneeId === undefined)
    ? await defaultAssignee(tx, actor.companyId)
    : null;
  await tx.invoicingReminder.createMany({
    data: fresh.map((row) => ({
      ...row,
      companyId: actor.companyId,
      createdById: actor.id,
      assigneeId: row.assigneeId === undefined ? assignee : row.assigneeId,
    })),
  });
  const created = await tx.invoicingReminder.findMany({
    where: { companyId: actor.companyId, jobId: { in: jobIds }, sourceKey: { in: fresh.map((row) => row.sourceKey) } },
  });
  const wanted = new Set(fresh.map(keyOf));
  await tx.auditLog.createMany({
    data: created
      .filter((row) => wanted.has(keyOf(row)))
      .map((result) => ({
        companyId: actor.companyId,
        actorId: actor.id,
        action: 'invoicing.reminder_created',
        entityType: 'invoicingReminder',
        entityId: result.id,
        metadata: { after: json(result) },
      })),
  });
}
/** The actor may be automatic: only its company is read. */
export async function defaultJobInvoicing(tx: Tx, actor: Pick<Actor, 'companyId'>, jobId: string) {
  const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: { timeZone: true } });
  await tx.jobInvoicingPlan.upsert({
    where: { jobId },
    update: {},
    create: { companyId: actor.companyId, jobId, mode: 'ON_CLOSE', origin: 'DEFAULT', timeZone: company.timeZone },
  });
}
export async function defaultRecurringInvoicing(
  tx: Tx,
  actor: Actor,
  jobId: string,
  firstVisit: Date,
  lastVisit: Date,
) {
  const previous = await tx.jobInvoicingPlan.findUnique({ where: { jobId } });
  if (previous?.origin === 'EXPLICIT') return;
  const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: { timeZone: true } });
  const startDate = localDate(firstVisit, company.timeZone),
    endDate = monthEnd(localDate(lastVisit, company.timeZone));
  const plan = await tx.jobInvoicingPlan.upsert({
    where: { jobId },
    create: {
      companyId: actor.companyId,
      jobId,
      mode: 'MONTH_END',
      origin: 'DEFAULT',
      startDate,
      endDate,
      timeZone: company.timeZone,
    },
    update: {
      mode: 'MONTH_END',
      origin: 'DEFAULT',
      startDate,
      endDate,
      timeZone: company.timeZone,
      version: { increment: 1 },
    },
  });
  await createInvoicingReminders(
    tx,
    actor,
    generateInvoicingWindows(
      { mode: 'MONTH_END', startDate, endDate },
      company.timeZone,
      localDate(new Date(), company.timeZone),
    ).map(({ past: _, ...data }) => ({
      ...data,
      jobId,
      planId: plan.id,
      planVersion: plan.version,
      source: 'CALENDAR',
      sourceKey: `plan:${plan.id}:${plan.version}:${data.dueDate}`,
      coverage: 'PERIOD',
      coverageTimeZone: company.timeZone,
    })),
  );
}
/**
 * The month-end plan made for a recurring job (origin DEFAULT) follows a changed series' last visit, as
 * defaultRecurringInvoicing set it from the first one. An explicit plan stays as chosen; a shorter series cancels its
 * open, unedited month-end reminders after the new last month ("SERIES_CHANGED"), and a longer one adds the months
 * after the old end. Past months are never added back. Returns the change, or null when none.
 */
export async function followSeriesInvoicing(tx: Tx, actor: Actor, jobId: string, now = new Date()) {
  const plan = await tx.jobInvoicingPlan.findUnique({ where: { jobId } });
  if (!plan || plan.origin !== 'DEFAULT' || plan.mode !== 'MONTH_END' || !plan.startDate || !plan.endDate) return null;
  const last = await tx.visit.findFirst({
    where: { companyId: actor.companyId, jobId, startAt: { not: null }, status: { not: 'CANCELLED' } },
    orderBy: { startAt: 'desc' },
    select: { startAt: true },
  });
  if (!last?.startAt) return null;
  const endDate = monthEnd(localDate(last.startAt, plan.timeZone));
  if (endDate === plan.endDate) return null;
  const today = localDate(now, plan.timeZone);
  let canceled = 0,
    created = 0,
    version = plan.version;
  if (endDate < plan.endDate) {
    const stale = await tx.invoicingReminder.findMany({
      where: {
        companyId: actor.companyId,
        jobId,
        planId: plan.id,
        source: 'CALENDAR',
        state: 'OPEN',
        manuallyEdited: false,
        dueDate: { gt: endDate },
      },
    });
    for (const old of stale) {
      const changed = await tx.invoicingReminder.update({
        where: { id: old.id },
        data: {
          state: 'CANCELED',
          resolutionReason: 'SERIES_CHANGED',
          resolvedAt: now,
          resolvedById: actor.id,
          version: { increment: 1 },
        },
      });
      await record(tx, actor, 'invoicing.reminder_canceled', 'invoicingReminder', old.id, {
        before: json(old),
        after: json(changed),
        reason: 'SERIES_CHANGED',
      });
    }
    canceled = stale.length;
  } else {
    const windows = generateInvoicingWindows(
      { mode: 'MONTH_END', startDate: plan.startDate, endDate },
      plan.timeZone,
      today,
      addDays(plan.endDate, 1),
    ).filter((window) => window.dueDate > plan.endDate! && !window.past);
    // A month cancelled by an earlier, shorter series keeps its key; a new plan version gives the month back a reminder.
    const keys = (v: number) => windows.map((window) => `plan:${plan.id}:${v}:${window.dueDate}`);
    if (
      await tx.invoicingReminder.count({
        where: { companyId: actor.companyId, jobId, sourceKey: { in: keys(version) } },
      })
    )
      version += 1;
    await createInvoicingReminders(
      tx,
      actor,
      windows.map(({ past: _, ...window }) => ({
        ...window,
        jobId,
        planId: plan.id,
        planVersion: version,
        source: 'CALENDAR',
        sourceKey: `plan:${plan.id}:${version}:${window.dueDate}`,
        coverage: 'PERIOD',
        coverageTimeZone: plan.timeZone,
      })),
    );
    created = windows.length;
  }
  const after = await tx.jobInvoicingPlan.update({ where: { jobId }, data: { endDate, version } });
  await record(tx, actor, 'invoicing.plan_updated', 'job', jobId, {
    before: json(plan),
    after: json(after),
    reason: 'SERIES_CHANGED',
  });
  return { endDate: { from: plan.endDate, to: endDate }, canceled, created };
}
export async function visitCompletedInvoicing(tx: Tx, actor: Actor, visitId: string, now: Date) {
  const visit = await tx.visit.findFirst({
    where: { id: visitId, companyId: actor.companyId },
    include: { job: { include: { invoicingPlan: true } }, invoiceVisit: true },
  });
  if (
    !visit ||
    visit.startAt === null ||
    visit.status !== 'COMPLETED' ||
    visit.invoiceVisit ||
    visit.job.billingBasis !== 'PER_VISIT'
  )
    return;
  const plan = visit.job.invoicingPlan;
  const late = await tx.invoicingReminder.findFirst({
    where: {
      companyId: actor.companyId,
      jobId: visit.jobId,
      state: 'INVOICED',
      coverage: 'PERIOD',
      periodStart: { lte: visit.startAt },
      periodEnd: { gt: visit.startAt },
    },
  });
  if (plan?.mode !== 'AFTER_VISIT' && !late) return;
  const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: { timeZone: true } });
  await createInvoicingReminder(tx, actor, {
    jobId: visit.jobId,
    planId: plan?.id,
    planVersion: plan?.version,
    source: late ? 'LATE_VISIT' : 'AFTER_VISIT',
    sourceKey: `visit:${visitId}`,
    dueDate: localDate(now, company.timeZone),
    coverage: 'VISIT',
    visitId,
    note: late ? 'Completed after this service window was invoiced; this visit remains unbilled.' : null,
  });
}
export async function jobClosedInvoicing(tx: Tx, actor: Actor, jobId: string, now: Date) {
  const job = await tx.job.findFirst({
    where: { id: jobId, companyId: actor.companyId },
    include: {
      invoicingPlan: true,
      invoices: { select: { id: true } },
      visits: { orderBy: { startAt: 'asc' }, include: { invoiceVisit: true } },
    },
  });
  // A closed job with installments left to invoice still gets its close reminder.
  if (
    !job ||
    job.invoicingPlan?.mode !== 'ON_CLOSE' ||
    (!job.recurringRule &&
      (await tx.invoice.count({ where: jobInvoiceWhere(actor.companyId, jobId) })) &&
      !(await tx.jobInstallment.count({ where: { jobId: jobId, charges: { none: { releasedAt: null } } } }))) ||
    (job.billingBasis === 'PER_VISIT' &&
      !job.visits.filter(dated).some((visit) => visit.status === 'COMPLETED' && !visit.invoiceVisit))
  )
    return;
  // Close reminders: each close of a reopened job is reminded, keyed by the
  // close it came from, unless an earlier close reminder is still open (that one still prompts invoicing the work).
  const earlier = await tx.invoicingReminder.findMany({
    where: { companyId: actor.companyId, jobId, source: 'ON_CLOSE' },
    select: { state: true },
  });
  if (earlier.some((reminder) => reminder.state === 'OPEN')) return;
  const sourceKey = earlier.length ? `job-close:${now.toISOString()}` : 'job-close';
  const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: { timeZone: true } });
  const dueDate = localDate(now, company.timeZone),
    plan = job.invoicingPlan;
  let period = {};
  if (job.billingBasis === 'FIXED_PERIOD') {
    const first = job.visits.find(dated);
    const start = plan.startDate ?? (first ? localDate(first.startAt, company.timeZone) : dueDate);
    try {
      period = {
        coverage: 'PERIOD',
        ...coverageWindow(start, addDays(dueDate, 1), company.timeZone),
        coverageTimeZone: company.timeZone,
      };
    } catch {
      period = {};
    } // Keep a visible blocked prompt; do not prevent operational closure.
  }
  await createInvoicingReminder(tx, actor, {
    jobId,
    planId: plan.id,
    planVersion: plan.version,
    source: 'ON_CLOSE',
    sourceKey,
    dueDate,
    coverage: 'JOB',
    ...period,
  });
}
export async function invoicingSummary(tx: Tx, companyId: string, jobId?: string, now = new Date()) {
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
  const today = localDate(now, company.timeZone);
  const where = { companyId, ...(jobId ? { jobId } : {}), state: 'OPEN' };
  const [all, dueCount, distinct] = await Promise.all([
    tx.invoicingReminder.aggregate({ where, _count: true, _min: { dueDate: true } }),
    tx.invoicingReminder.count({ where: { ...where, dueDate: { lte: today } } }),
    tx.$queryRaw<
      { count: bigint }[]
    >`SELECT count(DISTINCT "jobId") AS count FROM "InvoicingReminder" WHERE "companyId"=${companyId} AND state='OPEN' AND "dueDate"<=${today} ${jobId ? Prisma.sql`AND "jobId"=${jobId}` : Prisma.empty}`,
  ]);
  return {
    requiresInvoicing: dueCount > 0,
    openCount: all._count,
    dueCount,
    nextDueDate: all._min.dueDate,
    requiresInvoicingJobs: Number(distinct[0].count),
  };
}

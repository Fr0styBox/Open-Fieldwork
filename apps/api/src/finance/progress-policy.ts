import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { id } from '../common/validation';

type Tx = Prisma.TransactionClient;

/**
 * A one-off job can be billed in installments. A payment schedule
 * is all percentages of the job total (adding up to 100%) or all fixed amounts (adding up to the job total when saved),
 * 2–20 installments with descriptions. Installments are invoiced in order; each becomes one progress invoice whose lines
 * keep the job's item totals with a "due this invoice" share. Open Fieldwork rules:
 * - Amounts: an installment's total is its percentage of the job total (half up) or its fixed amount; the last
 *   installment bills whatever remains, so the installments always add up to the job total exactly.
 * - Subtotal, discount and tax are split in proportion to the installment's share of what remains, and the last
 *   installment takes the exact remainder of each, so the progress invoices add up to the job's subtotal, discount and
 *   tax, cent for cent. Each line's share is allocated the same way (cumulative rounding, never above the item total).
 * - An invoiced installment is locked. The job's items can still change while installments remain; the job total may
 *   not fall below what is already billed, and the remaining installments absorb the change.
 * - Deposits recorded on the job's quote apply to the first installment invoice, then to later ones.
 */
export const installmentKinds = ['PERCENT', 'FIXED'] as const;
export type InstallmentKind = (typeof installmentKinds)[number];
export const maxInstallments = 20;

export const scheduleInput = z
  .object({
    kind: z.enum(installmentKinds),
    installments: z
      .array(
        z
          .object({
            id: id.optional(),
            description: z.string().trim().min(1).max(200),
            value: z.number().int().positive(),
          })
          .strict(),
      )
      .min(2)
      .max(maxInstallments),
  })
  .strict();
export type ScheduleInput = z.infer<typeof scheduleInput>;

export type JobTotals = { subtotalCents: number; discountCents: number; taxCents: number; totalCents: number };
export type Share = JobTotals;
export const roundShare = (amount: number, numerator: number, denominator: number) =>
  denominator === 0
    ? 0
    : Number((BigInt(amount) * BigInt(numerator) * 2n + BigInt(denominator)) / (BigInt(denominator) * 2n));

/** Problems with a schedule for a job of this total (empty when it can be saved). */
export function scheduleProblems(
  input: Pick<ScheduleInput, 'kind' | 'installments'>,
  jobTotalCents: number,
  noun: 'job' | 'quote' = 'job',
): string[] {
  const problems: string[] = [];
  const sum = input.installments.reduce((total, row) => total + row.value, 0);
  if (input.kind === 'PERCENT') {
    if (input.installments.some((row) => row.value >= 10000)) problems.push('Each installment is less than 100%.');
    if (sum !== 10000)
      problems.push(`The percentages add up to ${(sum / 100).toFixed(2).replace(/\.00$/, '')}%, not 100%.`);
  } else {
    if (input.installments.some((row) => row.value > 2000000000)) problems.push('An installment is too large.');
    if (sum !== jobTotalCents)
      problems.push(
        `The installments add up to ${(sum / 100).toFixed(2)}, not the ${noun} total of ${(jobTotalCents / 100).toFixed(2)}.`,
      );
  }
  if (jobTotalCents < input.installments.length)
    problems.push(`The ${noun} total is too small to split into this many installments.`);
  return problems;
}

/** An installment's planned total before it is invoiced (the last one's is the remainder, given separately). */
export const plannedTotal = (kind: string, value: number, jobTotalCents: number) =>
  kind === 'PERCENT' ? roundShare(jobTotalCents, value, 10000) : value;

/**
 * The amounts the next progress invoice bills: `total` of what `remaining` the job still has to bill, split so that
 * subtotal − discount + tax = total and nothing exceeds what remains. Returns null when it cannot be split exactly.
 */
export function installmentShare(remaining: JobTotals, total: number, last: boolean): Share | null {
  if (last) return remaining.totalCents > 0 ? { ...remaining } : null;
  if (total <= 0 || total >= remaining.totalCents) return null;
  const discountCents = Math.min(
    remaining.discountCents,
    roundShare(remaining.discountCents, total, remaining.totalCents),
  );
  const taxCents = Math.min(remaining.taxCents, roundShare(remaining.taxCents, total, remaining.totalCents));
  const subtotalCents = total + discountCents - taxCents;
  if (
    subtotalCents < discountCents ||
    subtotalCents > remaining.subtotalCents ||
    remaining.subtotalCents - subtotalCents < remaining.discountCents - discountCents
  )
    return null;
  return { subtotalCents, discountCents, taxCents, totalCents: total };
}

/** Each line's "due this invoice" share of `subtotalCents`, by cumulative rounding; the shares add up exactly. */
export function lineDues(lines: { totalCents: number }[], subtotalCents: number): number[] {
  const whole = lines.reduce((sum, line) => sum + line.totalCents, 0);
  if (whole === 0) return lines.map(() => 0);
  let cumulative = 0,
    before = 0;
  return lines.map((line) => {
    cumulative += line.totalCents;
    const after = Math.round((subtotalCents * cumulative) / whole);
    const due = after - before;
    before = after;
    return due;
  });
}

export type ScheduleJob = Prisma.JobGetPayload<{
  include: {
    lineItems: { orderBy: { position: 'asc' } };
    installments: {
      orderBy: { position: 'asc' };
      include: {
        charges: {
          include: {
            invoice: {
              select: {
                id: true;
                number: true;
                status: true;
                totalCents: true;
                paidCents: true;
                dueAt: true;
                issuedAt: true;
              };
            };
          };
        };
      };
    };
  };
}>;
export const scheduleInclude = {
  lineItems: { orderBy: { position: 'asc' as const } },
  installments: {
    orderBy: { position: 'asc' as const },
    include: {
      charges: {
        include: {
          invoice: {
            select: {
              id: true,
              number: true,
              status: true,
              totalCents: true,
              paidCents: true,
              dueAt: true,
              issuedAt: true,
            },
          },
        },
      },
    },
  },
};

export async function loadJob(tx: Tx, companyId: string, jobId: string) {
  const job = await tx.job.findFirst({ where: { id: jobId, companyId }, include: scheduleInclude });
  if (!job) throw new NotFoundException('Job not found');
  return job;
}
export const activeCharge = (installment: ScheduleJob['installments'][number]) =>
  installment.charges.find((charge) => charge.releasedAt === null) ?? null;

/** The schedule as the job page shows it: planned amounts, invoices, progress and what can be done next. */
export function scheduleView(job: ScheduleJob) {
  const rows = job.installments;
  const billed = rows.map(activeCharge);
  const invoicedCents = billed.reduce((sum, charge) => sum + (charge?.totalCents ?? 0), 0);
  const nextIndex = billed.findIndex((charge) => !charge);
  const finalIndex = billed.map((charge) => !charge).lastIndexOf(true);
  const remaining = job.totalCents - invoicedCents;
  const plannedOthers = rows.reduce(
    (sum, row, index) =>
      sum + (!billed[index] && index !== finalIndex ? plannedTotal(row.kind, row.value, job.totalCents) : 0),
    0,
  );
  const installments = rows.map((row, index) => {
    const charge = billed[index],
      last = index === finalIndex;
    const planned = charge
      ? charge.totalCents
      : last
        ? remaining - plannedOthers
        : plannedTotal(row.kind, row.value, job.totalCents);
    const invoice = charge?.invoice ?? null;
    const state = !invoice
      ? index === nextIndex
        ? 'NEXT'
        : 'UPCOMING'
      : invoice.status === 'DRAFT'
        ? 'DRAFT'
        : invoice.status === 'PAID'
          ? 'PAID'
          : invoice.status === 'BAD_DEBT'
            ? 'CLOSED'
            : 'AWAITING_PAYMENT';
    return {
      id: row.id,
      position: row.position,
      description: row.description,
      kind: row.kind,
      value: row.value,
      plannedCents: planned,
      state,
      last,
      fixed: row.charges.length > 0,
      invoice: invoice ? { ...invoice, balanceCents: invoice.totalCents - invoice.paidCents } : null,
    };
  });
  const problems: string[] = [];
  if (rows.length && remaining < 0) problems.push('The job total is below what its progress invoices already bill.');
  if (rows.length && nextIndex >= 0 && installments.slice(nextIndex).some((row) => row.plannedCents <= 0))
    problems.push('The remaining installments do not fit the job total; adjust the schedule.');
  const sumOf = (
    filter: (row: (typeof installments)[number]) => boolean,
    pick: (row: (typeof installments)[number]) => number,
  ) => installments.filter(filter).reduce((sum, row) => sum + pick(row), 0);
  return {
    jobId: job.id,
    scheduled: rows.length > 0,
    kind: rows[0]?.kind ?? null,
    jobTotalCents: job.totalCents,
    invoicedCents,
    remainingCents: remaining,
    progress: {
      paidCents: sumOf(
        (row) => !!row.invoice,
        (row) => Math.min(row.invoice!.paidCents, row.invoice!.totalCents),
      ),
      awaitingCents: sumOf(
        (row) => row.state === 'AWAITING_PAYMENT',
        (row) => row.invoice!.balanceCents,
      ),
      draftCents: sumOf(
        (row) => row.state === 'DRAFT',
        (row) => row.invoice!.totalCents,
      ),
      remainingCents: Math.max(0, remaining),
    },
    installments,
    nextInstallmentId: nextIndex >= 0 ? rows[nextIndex].id : null,
    problems,
  };
}

/** Facts other billing code needs: whether a job is scheduled and whether installments remain to be invoiced. */
export async function scheduleFacts(tx: Tx, jobId: string) {
  const rows = await tx.jobInstallment.findMany({
    where: { jobId },
    select: { id: true, charges: { where: { releasedAt: null }, select: { totalCents: true } } },
  });
  return {
    scheduled: rows.length > 0,
    count: rows.length,
    remaining: rows.filter((row) => !row.charges.length).length,
    invoicedCents: rows.reduce(
      (sum, row) => sum + row.charges.reduce((total, charge) => total + charge.totalCents, 0),
      0,
    ),
  };
}

/** What a client sees of an installment: drafts are not sent yet, so they read as upcoming. */
export const clientInstallmentStatus = (state: string) =>
  state === 'PAID'
    ? 'PAID'
    : state === 'AWAITING_PAYMENT'
      ? 'AWAITING_PAYMENT'
      : state === 'CLOSED'
        ? 'CLOSED'
        : 'UPCOMING';
export type ProgressSummary = {
  position: number;
  count: number;
  description: string;
  jobNumber: number;
  jobTotalCents: number;
  schedule: {
    position: number;
    description: string;
    percentBps: number | null;
    totalCents: number;
    status: 'PAID' | 'AWAITING_PAYMENT' | 'UPCOMING' | 'CLOSED';
    current: boolean;
  }[];
};
/** A progress invoice shows its place in the job's payment schedule (status, % of the job, description, total). */
export async function progressSummaries(tx: Tx, companyId: string, invoiceIds: string[]) {
  const result = new Map<string, ProgressSummary>();
  if (!invoiceIds.length) return result;
  const charges = await tx.invoiceCharge.findMany({
    where: { companyId, invoiceId: { in: invoiceIds }, kind: 'INSTALLMENT' },
    select: { invoiceId: true, installmentId: true, jobId: true },
  });
  if (!charges.length) return result;
  const jobs = new Map(
    (
      await tx.job.findMany({
        where: { companyId, id: { in: [...new Set(charges.map((charge) => charge.jobId))] } },
        include: scheduleInclude,
      })
    ).map((job) => [job.id, job]),
  );
  for (const charge of charges) {
    const job = jobs.get(charge.jobId);
    if (!job) continue;
    const view = scheduleView(job);
    const index = view.installments.findIndex((row) => row.id === charge.installmentId);
    if (index < 0) continue;
    result.set(charge.invoiceId, {
      position: index + 1,
      count: view.installments.length,
      description: view.installments[index].description,
      jobNumber: job.number,
      jobTotalCents: job.totalCents,
      schedule: view.installments.map((row) => ({
        position: row.position,
        description: row.description,
        percentBps: row.kind === 'PERCENT' ? row.value : null,
        totalCents: row.plannedCents,
        status: clientInstallmentStatus(row.state),
        current: row.invoice?.id === charge.invoiceId,
      })),
    });
  }
  return result;
}

/**
 * Installment amounts for a total before anything is invoiced (a quote's schedule, or one copied to a new job): each
 * percentage rounded half up, fixed values as set, and the last installment the rest of the total.
 */
export function scheduleAmounts(rows: { kind: string; value: number }[], totalCents: number): number[] {
  const amounts = rows.map((row) => plannedTotal(row.kind, row.value, totalCents));
  if (amounts.length)
    amounts[amounts.length - 1] = totalCents - amounts.slice(0, -1).reduce((sum, amount) => sum + amount, 0);
  return amounts;
}
/** True when every installment, the last included, still bills something of this total. */
export const scheduleFits = (rows: { kind: string; value: number; position: number }[], totalCents: number) =>
  scheduleAmounts(
    [...rows].sort((a, b) => a.position - b.position),
    totalCents,
  ).every((amount) => amount > 0);

export type QuoteScheduleSource = {
  totalCents: number;
  scheduleDeposit: boolean;
  installments: { position: number; description: string; kind: string; value: number }[];
};
/** A quote's payment schedule as staff, the client hub and the PDF show it. */
export function quoteScheduleView(quote: QuoteScheduleSource) {
  const rows = [...quote.installments].sort((a, b) => a.position - b.position);
  const amounts = scheduleAmounts(rows, quote.totalCents);
  return {
    scheduled: rows.length > 0,
    kind: rows[0]?.kind ?? null,
    firstIsDeposit: quote.scheduleDeposit && rows.length > 0,
    quoteTotalCents: quote.totalCents,
    installments: rows.map((row, index) => ({
      position: row.position,
      description: row.description,
      kind: row.kind,
      value: row.value,
      amountCents: amounts[index],
      deposit: quote.scheduleDeposit && index === 0,
      last: index === rows.length - 1,
    })),
    problems: amounts.some((amount) => amount <= 0)
      ? ['The installments add up to more than the quote total; adjust the payment schedule.']
      : [],
  };
}
export type QuoteScheduleView = ReturnType<typeof quoteScheduleView>;
